#!/usr/bin/env python3
"""Turn one Hour's JSON into content-hashed audio files and a playback manifest."""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

from normalize import content_hash, normalize_pt_liturgy
from synthesizer import VOICES, cache_voice, render as render_speech, resolve_voice

REPO_ROOT = Path(__file__).resolve().parents[2]
AUDIO_DIR = REPO_ROOT / "public" / "audio" / "pt-pt"
LONG_PAUSE_TYPES = {"psalm", "reading", "canticle"}


def validate(data, default_voice: str) -> None:
    def require(ok: bool, message: str) -> None:
        if not ok:
            raise ValueError(message)

    require(isinstance(data, dict), "input must be a JSON object")
    require(
        isinstance(data.get("date"), str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", data["date"]) is not None,
        '"date" must be YYYY-MM-DD',
    )
    require(isinstance(data.get("hour"), str) and data["hour"] != "", '"hour" must be a non-empty string')
    require(isinstance(data.get("sections"), list) and data["sections"] != [], '"sections" must be a non-empty list')
    seen = set()
    for i, section in enumerate(data["sections"]):
        require(isinstance(section, dict), f"sections[{i}] must be an object")
        for key in ("id", "type", "raw_text"):
            require(isinstance(section.get(key), str) and section[key] != "", f'sections[{i}].{key} must be a non-empty string')
        pause = section.get("pause_after_ms", 0)
        require(type(pause) is int and 0 <= pause <= 10000, f"sections[{i}].pause_after_ms must be 0 to 10000")
        require(section.get("voice", default_voice) in VOICES, f"sections[{i}].voice must be one of {sorted(VOICES)}")
        require(section["id"] not in seen, f'duplicate section id "{section["id"]}"')
        seen.add(section["id"])


def generate(data, render, audio_dir: Path = AUDIO_DIR, default_voice: str = "cantor", dry_run: bool = False):
    """Return (manifest, number of sections synthesized). `render(text, voice, targets)` makes the audio."""
    validate(data, default_voice)
    tracks, synthesized = [], 0
    for section in data["sections"]:
        text = normalize_pt_liturgy(section["raw_text"])
        if not text:
            continue
        voice = section.get("voice", default_voice)
        spoken_by = resolve_voice(voice)
        digest = content_hash(cache_voice(spoken_by), text)
        targets = [audio_dir / f"{digest}.opus", audio_dir / f"{digest}.mp3"]
        if not dry_run and not all(t.is_file() for t in targets):
            audio_dir.mkdir(parents=True, exist_ok=True)
            render(text, spoken_by, targets)
            synthesized += 1
        tracks.append({
            "section_id": section["id"],
            "type": section["type"],
            "voice": voice,
            "hash": digest,
            "audio_opus": f"/audio/pt-pt/{digest}.opus",
            "audio_mp3": f"/audio/pt-pt/{digest}.mp3",
            "pause_after_ms": section.get("pause_after_ms", 1500 if section["type"] in LONG_PAUSE_TYPES else 800),
        })
    return {"date": data["date"], "hour": data["hour"], "tracks": tracks}, synthesized


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", type=Path, help="manifest path (required unless --dry-run)")
    parser.add_argument("--voice", choices=sorted(VOICES), default="cantor", help="voice for sections that name none")
    parser.add_argument("--dry-run", action="store_true", help="validate and print the manifest; writes nothing")
    args = parser.parse_args(argv)
    if not args.dry_run and args.output is None:
        parser.error("--output is required unless --dry-run")

    try:
        data = json.loads(args.input.read_text(encoding="utf-8"))
        manifest, synthesized = generate(
            data, render_speech, default_voice=args.voice, dry_run=args.dry_run
        )
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    rendered = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    if args.dry_run:
        print(rendered, end="")
    else:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
        print(f"{synthesized} synthesized, {len(manifest['tracks']) - synthesized} cached -> {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
