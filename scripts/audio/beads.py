#!/usr/bin/env python3
"""Record the Terço (one recording per set of mysteries) and every Coroa, with the time each bead starts.

    uv run --no-project --env-file scripts/audio/fish.env.local python scripts/audio/beads.py --only terco-gozosos

The texts are beads.json, written from the app's own (src/lib/spokenBeads.ts) and checked against them by its test.
Writes public/audio/beads/<id>-<hash of the audio>.mp3, and <id>.json naming it with the time of each bead. Audio that already exists is not requested again.
With R2_BUCKET set (see r2.py), it is fetched from and saved to the bucket.
The Terço is made from your own recordings once there are any (voice.py).
"""

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

import r2
import voice
from daily import ERRORS, synthesize
from from_liturgy import STANZA_PAUSE_MS, number, write_json
from generate_audio import REPO_ROOT
from join import join
from synthesizer import render


SCRIPTS = Path(__file__).with_name("beads.json")
# Between beads said one after another; the Hours' pause between parts (2.5 s) is too long for them.
BEAD_PAUSE_MS = 1000


def recordings() -> list[dict]:
    return json.loads(SCRIPTS.read_text(encoding="utf-8"))


def sections(recording: dict) -> dict:
    """Laid out and paced as the Hours are: each bead is one part, its paragraphs the stanzas of a reading."""
    # The date is only checked for its shape.
    made = []
    for step in recording["steps"]:
        pieces = number([("reading", text) for text in step["texts"]])
        pieces[-1]["pause_after_ms"] = BEAD_PAUSE_MS
        made += [{**piece, "id": f"{step['id']}:{n}"} for n, piece in enumerate(pieces)]
    return {"date": "2000-01-01", "hour": recording["id"], "sections": made}


def cues(manifest: dict, starts: list[float], fingerprint: str) -> dict:
    """The time each bead starts (that of its first piece), and the fingerprint of the texts they were read from."""
    first: dict[str, float] = {}
    for track, start in zip(manifest["tracks"], starts):
        first.setdefault(track["section_id"].rsplit(":", 1)[0], round(start, 3))
    return {"fingerprint": fingerprint, "steps": [{"id": step, "start": start} for step, start in first.items()]}


def record(recording: dict, root: Path = REPO_ROOT) -> None:
    name, public = recording["id"], root / "public"
    listing = public / "manifests" / f"beads-{name}.json"
    mine = None
    if name.startswith("terco-"):
        if r2.enabled():
            r2.pull_voice(public)
        mine = voice.manifest(recording, recordings(), public, STANZA_PAUSE_MS, BEAD_PAUSE_MS)
    if mine:
        manifest, synthesized = mine, 0
        write_json(listing, manifest)
        if r2.enabled():
            r2.push_file(listing, public)
    else:
        data = sections(recording)
        # Saved before synthesizing: it keeps r2.prune from taking the pieces of a run that failed half-way for orphans.
        write_json(listing, synthesize(data, render, root, dry_run=True)[0])
        if r2.enabled():
            r2.push_file(listing, public)
        manifest, synthesized = synthesize(data, render, root)
    folder = public / "audio" / "beads"
    joined = folder / f"{name}.mp3"
    starts = join(manifest, joined, public, timed=True)
    times = cues(manifest, starts, recording["fingerprint"])
    if [s["id"] for s in times["steps"]] != [s["id"] for s in recording["steps"]]:
        raise ValueError(f"{name}: a bead has nothing to say, so the app would not show the player")
    # A name of its own for each recording, so the timing file can never be paired with other audio.
    # shortcut: replaced recordings stay in the bucket (some 10 MB each), delete them by hand if they pile up.
    audio = folder / f"{name}-{hashlib.sha256(joined.read_bytes()).hexdigest()[:12]}.mp3"
    os.replace(joined, audio)
    timing = folder / f"{name}.json"
    write_json(timing, {"audio": audio.name, **times})
    if r2.enabled():
        for path in (audio, timing):  # the audio first: the timing file is what points the app at it
            r2.push_file(path, public)
    print(f"{name}: {synthesized} synthesized, {len(manifest['tracks']) - synthesized} reused", flush=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", nargs="+", metavar="ID", help="e.g. terco-gozosos sete-dores (default: all)")
    parser.add_argument("--dry-run", action="store_true", help="show sizes; sends nothing to fish.audio")
    args = parser.parse_args(argv)
    try:
        chosen = recordings()
        unknown = set(args.only or []) - {r["id"] for r in chosen}
        if unknown:
            raise ValueError(f"no such recording: {', '.join(sorted(unknown))}")
    except ERRORS as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    failed = False
    for recording in chosen:
        if args.only and recording["id"] not in args.only:
            continue
        try:
            if args.dry_run:
                texts = {s["raw_text"] for s in sections(recording)["sections"]}
                print(f"{recording['id']}: {len(recording['steps'])} beads, {sum(len(t.encode()) for t in texts)} bytes of different text")
            else:
                record(recording)
        except ERRORS as error:  # one failure does not stop the others
            print(f"error: {recording['id']}: {error}", file=sys.stderr)
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
