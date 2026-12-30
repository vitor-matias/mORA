#!/usr/bin/env python3
"""Prepare and synthesize the Hours and the Mass readings, for today or a run of days.

Each is also joined into public/audio/hours/<date>-<hour>.mp3.
With a bucket close to full, its oldest days are then deleted (see r2.py).

    uv run --no-project --env-file scripts/audio/fish.env.local python scripts/audio/daily.py --days 3

Rerunning is safe: audio that already exists in public/audio is not requested again.
With R2_BUCKET set (see r2.py), existing audio is fetched from the bucket first and new audio saved to it.
"""

import argparse
import re
import subprocess
import sys
import unicodedata
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import r2
from from_liturgy import HOURS, fetch, recordings, write_json
from generate_audio import REPO_ROOT, generate
from join import join, seconds
from synthesizer import render

ERRORS = (OSError, ValueError, KeyError, IndexError, TypeError, subprocess.CalledProcessError)


def synthesize(data: dict, render, root: Path, dry_run: bool = False):
    """Make the pieces of one recording, taking from the bucket what it has and saving what is new."""
    pieces = root / "public" / "audio" / "pt-pt"
    if r2.enabled() and not dry_run:
        planned, _ = generate(data, render, pieces, dry_run=True)
        r2.pull([track["hash"] for track in planned["tracks"]], root / "public")

    def render_and_save(text, voice, targets):
        render(text, voice, targets)
        # At once: a job cancelled at its time limit gets no chance to upload later.
        if r2.enabled():
            for target in targets:
                r2.push_file(target, root / "public")

    try:
        return generate(data, render_and_save, pieces, dry_run=dry_run)
    finally:
        # Catches a piece whose own upload failed; what was synthesized has been paid for.
        if r2.enabled() and not dry_run:
            r2.push_pieces(root / "public")


def fingerprint(text: str) -> dict:
    """What the page needs to find a piece in its own text (src/lib/readAlong.ts): its number of letters and a sum
    of them. Never the words: the texts are copyrighted and the bucket is public."""
    plain = unicodedata.normalize("NFD", re.sub(r"\[[^\]]*\]|\([^)]*\)", "", text)).lower()
    letters = [c for c in plain if unicodedata.category(c)[0] in "LN"]
    total = 0
    for letter in letters:
        total = (total * 31 + ord(letter)) & 0xFFFFFFFF
    return {"letters": len(letters), "sum": total}


def timed(manifest: dict, data: dict, starts: list[float], length: float) -> dict:
    """The manifest with the second at which each piece starts and stops being said, for the text to follow."""
    texts = {section["id"]: section["raw_text"] for section in data["sections"]}
    tracks = [{**track, "start": round(start, 2), "end": round(following - track["pause_after_ms"] / 1000, 2),
               **fingerprint(texts[track["section_id"]])}
              for track, start, following in zip(manifest["tracks"], starts, [*starts[1:], length])]
    return {**manifest, "seconds": round(length, 2), "tracks": tracks}


def run(day: str, hours, dry_run: bool, root: Path = REPO_ROOT) -> list[str]:
    """Return one line per failed Hour; a failure does not stop the others."""
    try:
        liturgy = fetch(day)
    except ERRORS as error:
        return [f"{day}: could not fetch ({error})"]
    failures = []
    for hour in hours:
        try:
            for data in recordings(liturgy, day, hour):
                name = f"{day}-{data['hour']}"
                write_json(root / "data" / "liturgy" / f"{name}.json", data)
                manifest, synthesized = synthesize(data, render, root, dry_run)
                if dry_run:
                    unique = {s["raw_text"] for s in data["sections"]}
                    print(f"{day} {data['hour']}: {len(data['sections'])} sections, {len(unique)} different, "
                          f"{sum(len(t.encode()) for t in unique)} bytes")
                else:
                    recording = root / "public" / "audio" / "hours" / f"{name}.mp3"
                    starts = join(manifest, recording, root / "public", timed=True)
                    write_json(root / "public" / "manifests" / f"{name}.json", timed(manifest, data, starts, seconds(recording)))
                    if r2.enabled():
                        r2.push_hour(root / "public", name)
                    print(f"{day} {data['hour']}: {synthesized} synthesized, "
                          f"{len(manifest['tracks']) - synthesized} reused", flush=True)
        except ERRORS as error:
            failures.append(f"{day} {hour}: {error}")
    return failures


def clean_up(today: date) -> list[str]:
    try:
        deleted, left = r2.prune(today)
    except ERRORS as error:
        return [f"clean-up: {error}"]
    print(f"clean-up: {deleted} objects deleted, {left / 10**9:.2f} GB in the bucket")
    if left > r2.SIZE_LIMIT:
        return [f"clean-up: the bucket holds {left / 10**9:.1f} GB, close to the free 10 GB, with nothing old left to delete"]
    return []


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--date", type=date.fromisoformat, help="first day, YYYY-MM-DD (default: today in Lisbon)")
    parser.add_argument("--days", type=int, default=1, choices=range(1, 32), metavar="1-31")
    parser.add_argument("--hours", nargs="+", choices=list(HOURS), default=list(HOURS))
    parser.add_argument("--dry-run", action="store_true", help="prepare the text and show sizes; sends nothing to fish.audio")
    args = parser.parse_args(argv)
    today = datetime.now(ZoneInfo("Europe/Lisbon")).date()
    first = args.date or today
    failures = []
    for offset in range(args.days):
        failures += run((first + timedelta(days=offset)).isoformat(), args.hours, args.dry_run)
    # From Saturday afternoon the Mass page shows Sunday, so its readings are needed a day early;
    # and the Night Mass of Christmas is celebrated on the evening of the 24th.
    after = first + timedelta(days=args.days)
    if "missa" in args.hours and (after.weekday() == 6 or (after.month, after.day) == (12, 25)):
        failures += run(after.isoformat(), ["missa"], args.dry_run)
    if r2.enabled() and not args.dry_run:
        failures += clean_up(today)
    for failure in failures:
        print(f"error: {failure}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
