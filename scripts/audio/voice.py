#!/usr/bin/env python3
"""Your own voice for the Terço, in place of the generated one. Read the list aloud into one recording,
pausing about 3 seconds after each prayer; split (whisper.cpp) cuts it and finds which prayer each piece is.

    python3 scripts/audio/voice.py list                             # writes public/audio/voice/lista.md
    python3 scripts/audio/voice.py split ~/Downloads/terco.m4a      # writes public/audio/voice/takes/
    python3 scripts/audio/voice.py import public/audio/voice/takes  # or files you named 1.m4a, ..., 5-2.m4a
    python3 scripts/audio/voice.py import public/audio/voice/takes --upload

A repeated prayer recorded more than once (5.m4a, 5-2.m4a, 5-3.m4a) has its takes said in turn. What you
import for a number replaces all its earlier takes. In one long recording, say "engano" after a slip to drop
the take before it; a prayer said once a Terço keeps only the last time you said it.
Once any clip is in the bucket, beads.py records the Terço with your voice, and refuses to if one is missing.
The Coroas keep the generated voice.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path

from normalize import normalize_pt_liturgy

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = Path(__file__).with_name("beads.json")
# Cut the silence before and after, then even out the loudness between takes. A voice fades far below its
# own level at the end of a phrase, so the end is judged more gently and keeps more.
# shortcut: fixed levels, for a recording whose silences are nearly empty (as Voice Memos leaves them).
LEAD = "silenceremove=start_periods=1:start_threshold=-55dB:start_silence=0.1"
TAIL = "silenceremove=start_periods=1:start_threshold=-65dB:start_silence=0.3"
FILTERS = f"{LEAD},areverse,{TAIL},areverse,loudnorm=I=-18:TP=-2"


def clip_name(text: str) -> str:
    """A clip is named for its words alone, so it survives a change of voice settings."""
    return hashlib.sha256(normalize_pt_liturgy(text).encode("utf-8")).hexdigest()[:16]


def clips(recordings: list[dict]) -> list[tuple[str, str]]:
    """(name, words) of every clip the Terço needs: the prayers all four sets share first, then each set's own.

    shortcut: numbered by position, so if a prayer's words change, make the list again before importing.
    """
    sets = [{clip_name(t): t for step in r["steps"] for t in step["texts"]}
            for r in recordings if r["id"].startswith("terco-")]
    shared = [name for name in sets[0] if all(name in other for other in sets)]
    ordered = {name: sets[0][name] for name in shared}
    for texts in sets:
        ordered.update(texts)
    return list(ordered.items())


def times_said(recordings: list[dict]) -> dict[str, int]:
    """How often one Terço says each clip: the most any of the four sets does."""
    most: dict[str, int] = {}
    for recording in recordings:
        if recording["id"].startswith("terco-"):
            said = Counter(clip_name(t) for step in recording["steps"] for t in step["texts"])
            most = {name: max(most.get(name, 0), said.get(name, 0)) for name in most.keys() | said.keys()}
    return most


# Suggested takes for a prayer said this often or more, highest first.
TAKES = ((20, 5), (5, 3))


def shown(text: str) -> str:
    """The words to say aloud: beads.json respells some of them for the generated voice."""
    return normalize_pt_liturgy(text).replace("mulhérs", "mulheres")


def write_list(recordings: list[dict], path: Path) -> int:
    wanted, said = clips(recordings), times_said(recordings)
    lines = ["# Gravar o Terço", "",
             "Uma só gravação: lê cada oração e faz uma pausa de 3 segundos antes da seguinte. Os números não se dizem.",
             "Se te enganares, faz a pausa, diz «engano», faz a pausa e repete. As orações repetidas, diz várias vezes: as versões são ditas à vez.", ""]
    for n, (name, text) in enumerate(wanted, 1):
        takes = next((takes for least, takes in TAKES if said[name] >= least), 1)
        hint = f" *(dito {said[name]} vezes: grava {takes} versões)*" if takes > 1 else ""
        lines.append(f"**{n}.** {shown(text)}{hint}\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="utf-8")
    return len(wanted)


def seconds(path: Path) -> float:
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                                check=True, capture_output=True, text=True).stdout)


def convert(source: Path, target: Path) -> None:
    part = target.with_name(f"{target.stem}.part.mp3")
    try:
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(source), "-vn", "-af", FILTERS,
                        "-ar", "44100", "-ac", "1", "-b:a", "64k", str(part)], check=True)
        if seconds(part) < 0.5:
            raise ValueError(f"{source.name}: nothing but silence")
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


def stored(name: str) -> str:
    return f"{os.environ.get('R2_BUCKET') or 'oremus-audio'}/audio/voice/{name}"


def fetch_index(folder: Path) -> None:
    """Start from the bucket's list of current takes, so that an upload does not forget what this folder lacks."""
    folder.mkdir(parents=True, exist_ok=True)
    got = subprocess.run(["npx", "--yes", "wrangler@4.154.0", "r2", "object", "get", stored("takes.json"),
                          "--file", str(folder / "takes.json"), "--remote"], capture_output=True, text=True)
    if got.returncode and "key does not exist" not in got.stdout + got.stderr:
        raise OSError(f"could not read the bucket's takes.json, nothing uploaded: {got.stderr.strip()[-300:]}")


def upload(path: Path) -> None:
    """Through your wrangler login, as this machine has no R2 keys."""
    kind = "application/json" if path.suffix == ".json" else "audio/mpeg"
    subprocess.run(["npx", "--yes", "wrangler@4.154.0", "r2", "object", "put", stored(path.name),
                    "--file", str(path), "--content-type", kind, "--remote"], check=True, stdout=subprocess.DEVNULL)


# shortcut: a fixed silence threshold; raise it if a noisy room leaves the prayers in one piece.
PAUSES = "silencedetect=noise=-40dB:d=1.5"
# How alike what was heard and a clip's words must be. Below it the piece is reported, not used.
ALIKE = 0.75
# Said on its own after a slip: the take before it is dropped.
SLIP = "engano"
# The most pieces one prayer may fall into, when its own pauses are long.
JOINED = 6


def pieces(source: Path) -> list[tuple[float, float]]:
    """(start, end) of everything between the pauses."""
    log = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(source), "-vn", "-af", PAUSES, "-f", "null", "-"],
                         check=True, capture_output=True, text=True).stderr
    edges = [0.0] + [float(t) for t in re.findall(r"silence_(?:start|end): (-?[\d.]+)", log)] + [seconds(source)]
    return [(max(start - 0.2, 0), end + 0.4) for start, end in zip(edges[::2], edges[1::2]) if end - start > 0.3]


def cut(source: Path, start: float, end: float, target: Path, rate: int = 48000) -> None:
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(source), "-ss", str(start), "-to", str(end),
                    "-vn", "-ar", str(rate), "-ac", "1", str(target)], check=True)


def transcribe(wavs: list[Path]) -> list[str]:
    model = os.environ.get("WHISPER_MODEL") or str(Path.home() / ".cache/whisper/ggml-large-v3-turbo-q5_0.bin")
    subprocess.run(["whisper-cli", "-m", model, "-l", "pt", "-otxt", "-np", *map(str, wavs)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return [wav.with_name(f"{wav.name}.txt").read_text(encoding="utf-8").strip() for wav in wavs]


def letters(text: str) -> str:
    plain = unicodedata.normalize("NFD", text.casefold())
    return " ".join(re.findall(r"[a-z0-9]+", "".join(c for c in plain if not unicodedata.combining(c))))


def match(heard: list[str], wanted: list[str]) -> list[tuple[int, int, int | None]]:
    """(first piece, last piece, number in the list) for what was heard; the number is None where nothing fits."""
    targets = [letters(text) for text in wanted]
    # The best cut of the whole recording, not the first good one: a long prayer with a neighbour or two
    # stuck to it still looks alike, but scores less than each on its own.
    best: list[tuple[float, list]] = [(0.0, [])] * (len(heard) + 1)
    for i in reversed(range(len(heard))):
        value, cuts = best[i + 1]
        choice = (value, [(i, i, None), *cuts])
        for j in range(i, min(i + JOINED, len(heard))):
            said = letters(" ".join(heard[i:j + 1]))
            for n, target in enumerate(targets, 1):
                score = SequenceMatcher(None, said, target, autojunk=False).ratio()
                gain = (score - ALIKE) * (len(said) + len(target))
                if score >= ALIKE and gain + best[j + 1][0] > choice[0]:
                    choice = (gain + best[j + 1][0], [(i, j, n), *best[j + 1][1]])
        best[i] = choice
    return best[0][1]


def split(recordings: list[dict], source: Path, out: Path) -> tuple[Counter, list[str]]:
    """Cut one recording into numbered files. Returns the takes of each number and what was not recognised."""
    names, said = [name for name, _ in clips(recordings)], times_said(recordings)
    wanted = [shown(text) for _, text in clips(recordings)]
    spans = pieces(source)
    kept: dict[int, list[tuple[float, float]]] = {}
    last_number = None
    unknown = []
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.wav"):
        old.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        wavs = [Path(tmp) / f"{i}.wav" for i in range(len(spans))]
        for wav, (start, end) in zip(wavs, spans):
            cut(source, start, end, wav, 16000)
        heard = transcribe(wavs)
    for first, last, number in match(heard, wanted):
        start, end = spans[first][0], spans[last][1]
        if number is None:
            if letters(heard[first]) == SLIP and last_number:
                kept[last_number].pop()
                last_number = None
            else:
                unknown.append(f"{int(start // 60)}:{int(start % 60):02} {heard[first]}")
                last_number = None  # a slip too broken to recognise: the take before it is good
            continue
        if said[names[number - 1]] < TAKES[-1][0]:
            kept[number] = []  # said once: a second time is a correction
        kept.setdefault(number, []).append((start, end))
        last_number = number
    for number, spoken in kept.items():
        for take, (start, end) in enumerate(spoken, 1):
            cut(source, start, end, out / f"{number}{f'-{take}' if take > 1 else ''}.wav")
    return Counter({number: len(spoken) for number, spoken in kept.items() if spoken}), unknown


def takes_of(folder: Path, names: set[str]) -> dict[str, list[str]]:
    """clip -> the names of its files here, the first take first."""
    takes: dict[str, list[str]] = {}
    for path in sorted(folder.glob("*.mp3"), key=lambda p: (len(p.stem), p.stem)):
        if path.stem.split("-")[0] in names:
            takes.setdefault(path.stem.split("-")[0], []).append(path.stem)
    return takes


def import_folder(recordings: list[dict], folder: Path, public: Path) -> tuple[list[Path], list[int]]:
    """Convert every numbered file. Returns the clips made and the numbers still to record."""
    wanted = clips(recordings)
    found: dict[tuple[int, int], Path] = {}
    for source in sorted(folder.iterdir()):
        number = re.match(r"(\d+)(?:-(\d+))?\b", source.name)
        if not number:
            continue
        n, take = int(number[1]), int(number[2] or 1)
        if take < 1:
            raise ValueError(f"{source.name}: takes are numbered from 1")
        if not 1 <= n <= len(wanted):
            raise ValueError(f"{source.name}: no such number in the list")
        if (n, take) in found:
            raise ValueError(f"{source.name}: two files are take {take} of number {n}")
        found[n, take] = source
    out = public / "audio" / "voice"
    out.mkdir(parents=True, exist_ok=True)
    made = []
    for (n, take), source in sorted(found.items()):
        target = out / f"{wanted[n - 1][0]}{f'-{take}' if take > 1 else ''}.mp3"
        convert(source, target)
        made.append(target)
    # Only what was just imported is said for these clips: an earlier take of the same prayer goes.
    imported = {wanted[n - 1][0] for n, _ in found}
    for path in out.glob("*.mp3"):
        if path.stem.split("-")[0] in imported and path not in made:
            path.unlink()
    # Only the imported clips' entries change: this folder may hold fewer clips than the bucket does.
    index = out / "takes.json"
    listed = json.loads(index.read_text(encoding="utf-8")) if index.is_file() else {}
    listed.update(takes_of(out, imported))
    index.write_text(json.dumps(listed, indent=1) + "\n", encoding="utf-8")
    recorded = listed.keys() | takes_of(out, {name for name, _ in wanted}).keys()
    return made, [n for n, (name, _) in enumerate(wanted, 1) if name not in recorded]


def manifest(recording: dict, recordings: list[dict], public: Path, within_ms: int, after_ms: int) -> dict | None:
    """What join() needs to make this Terço from your clips, or None while you have recorded none."""
    folder = public / "audio" / "voice"
    wanted = [name for name, _ in clips(recordings)]
    takes = takes_of(folder, set(wanted))
    # takes.json says which files are current: one replaced since may still be in the bucket.
    index = folder / "takes.json"
    if index.is_file():
        for name, listed in json.loads(index.read_text(encoding="utf-8")).items():
            current = [stem for stem in listed if stem in takes.get(name, ())]
            if current:
                takes[name] = current
    if not takes:
        return None
    said = [(f"{step['id']}:{n}", clip_name(text), within_ms if n + 1 < len(step["texts"]) else after_ms)
            for step in recording["steps"] for n, text in enumerate(step["texts"])]
    missing = sorted({wanted.index(name) + 1 for _, name, _ in said if name not in takes})
    if missing:
        raise ValueError(f"{recording['id']}: record these numbers of the list first: {', '.join(map(str, missing))}")
    turn: Counter = Counter()
    tracks = []
    for section, name, pause in said:
        stem = takes[name][turn[name] % len(takes[name])]
        turn[name] += 1
        tracks.append({"section_id": section, "hash": stem, "audio_mp3": f"/audio/voice/{stem}.mp3", "pause_after_ms": pause})
    return {"date": "2000-01-01", "hour": recording["id"], "tracks": tracks}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list", help="write the numbered list of clips")
    cutting = commands.add_parser("split", help="cut one long recording into numbered files")
    cutting.add_argument("recording", type=Path)
    taking = commands.add_parser("import", help="convert your recordings")
    taking.add_argument("folder", type=Path)
    taking.add_argument("--upload", action="store_true", help="also put them in the bucket")
    args = parser.parse_args(argv)
    public = ROOT / "public"
    try:
        recordings = json.loads(SCRIPTS.read_text(encoding="utf-8"))
        if args.command == "list":
            path = public / "audio" / "voice" / "lista.md"
            print(f"{write_list(recordings, path)} clips -> {path}")
            return 0
        if args.command == "split":
            out = public / "audio" / "voice" / "takes"
            takes, unknown = split(recordings, args.recording, out)
            for line in unknown:
                print(f"not recognised, left out: {line}")
            total = len(clips(recordings))
            print(f"{sum(takes.values())} takes of {len(takes)} prayers -> {out}")
            print("versions: " + (", ".join(f"{n} has {k}" for n, k in sorted(takes.items()) if k > 1) or "one each"))
            print("not heard: " + (", ".join(str(n) for n in range(1, total + 1) if n not in takes) or "none"))
            return 0
        if args.upload:
            fetch_index(public / "audio" / "voice")
        made, missing = import_folder(recordings, args.folder, public)
        if args.upload:
            for path in [*made, public / "audio" / "voice" / "takes.json"]:  # the list last: it names them
                upload(path)
        print(f"{len(made)} clips {'uploaded' if args.upload else 'converted'}; still to record: "
              f"{', '.join(map(str, missing)) or 'none'}")
        return 0
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
