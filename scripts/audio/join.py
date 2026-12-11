#!/usr/bin/env python3
"""Join the sections of a manifest into one MP3, with the pause after each.

The speech is copied frame for frame, never decoded or encoded again. The pauses are silent MP3s
made here, to the same sampling rate, channels and bit rate as the speech.
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from generate_audio import REPO_ROOT


def stream_of(path: Path) -> tuple[str, str, str]:
    """(sample rate, channel count, bit rate) of an MP3."""
    answer = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels,bit_rate",
         "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True).stdout
    rate, channels, bit_rate = answer.strip().split(",")
    return rate, channels, bit_rate


def seconds(path: Path) -> float:
    """Length by its frames: the header's estimate drifts too far over hundreds of pieces."""
    answer = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "packet=duration_time", "-of", "csv=p=0",
         str(path)], check=True, capture_output=True, text=True).stdout
    return sum(float(line.rstrip(",")) for line in answer.split())


def listed(path: Path) -> str:
    """One line of ffmpeg's concat list: quoted, with any apostrophe in the path escaped."""
    return "file '" + str(path).replace("'", "'\\''") + "'"


def join(manifest: dict, output: Path, public: Path = REPO_ROOT / "public", timed: bool = False) -> list[float]:
    """Write the recording. With `timed`, return the second at which each track starts in it."""
    pieces = [public / track["audio_mp3"].lstrip("/") for track in manifest["tracks"]]
    rate, channels, bit_rate = stream_of(pieces[0])
    layout = "mono" if channels == "1" else "stereo"
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        silences: dict[int, Path] = {}
        lines = []
        starts, at, lengths = [], 0.0, {}

        def add(path: Path) -> None:
            nonlocal at
            lines.append(listed(path))
            if not timed:
                return
            if path not in lengths:
                lengths[path] = seconds(path)
            at += lengths[path]

        for piece, track in zip(pieces, manifest["tracks"]):
            starts.append(at)
            add(piece.resolve())
            pause = track["pause_after_ms"]
            if pause <= 0:
                continue  # no gap to make, and ffmpeg cannot write a silence of no length
            if pause not in silences:
                # Absolute, like the pieces: the list file is read from its own folder, not ours.
                silences[pause] = (Path(tmp) / f"silence-{pause}.mp3").resolve()
                subprocess.run(
                    ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"anullsrc=r={rate}:cl={layout}",
                     "-t", str(pause / 1000), "-c:a", "libmp3lame", "-b:a", bit_rate, str(silences[pause])], check=True)
            add(silences[pause])
        listing, part = Path(tmp) / "list.txt", Path(tmp) / "joined.mp3"
        listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing),
                        "-c", "copy", str(part)], check=True)
        os.replace(part, output)
    return starts if timed else []


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        join(json.loads(args.manifest.read_text(encoding="utf-8")), args.output)
    except (OSError, ValueError, KeyError, IndexError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
