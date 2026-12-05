#!/usr/bin/env python3
"""Join the sections of a manifest into one MP3, keeping the pause after each."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from generate_audio import REPO_ROOT


def join(manifest: dict, output: Path, public: Path = REPO_ROOT / "public") -> None:
    inputs, filters = [], []
    for i, track in enumerate(manifest["tracks"]):
        inputs += ["-i", str(public / track["audio_mp3"].lstrip("/"))]
        filters.append(f"[{i}:a]apad=pad_dur={track['pause_after_ms'] / 1000}[a{i}]")
    count = len(filters)
    filters.append("".join(f"[a{i}]" for i in range(count)) + f"concat=n={count}:v=0:a=1[out]")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        wav, part = Path(tmp) / "joined.wav", Path(tmp) / "joined.mp3"
        quiet = ["ffmpeg", "-y", "-loglevel", "error"]
        # Through a WAV: encoding MP3 straight from the filter graph fails on some inputs.
        subprocess.run([*quiet, *inputs, "-filter_complex", ";".join(filters), "-map", "[out]", str(wav)], check=True)
        subprocess.run([*quiet, "-i", str(wav), "-c:a", "libmp3lame", "-q:a", "4", str(part)], check=True)
        os.replace(part, output)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        join(json.loads(args.manifest.read_text(encoding="utf-8")), args.output)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
