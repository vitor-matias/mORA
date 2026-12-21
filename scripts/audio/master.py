#!/usr/bin/env python3
"""Make the podcast version of a recorded Hour: chapel acoustics, sound design and broadcast loudness.

    uv run --no-project --with-requirements scripts/audio/requirements.txt \
        python scripts/audio/master.py --date 2026-12-15 --hour laudes

It only uses speech that exists: the Hour's manifest and its pieces, taken from public/ or downloaded.
It never asks for new speech. Settings and the paths of the sounds are in config.yaml.
"""

import argparse
import itertools
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

import yaml

import r2
from generate_audio import REPO_ROOT
from join import join, seconds

CONFIG = Path(__file__).with_name("config.yaml")
ERRORS = (OSError, ValueError, KeyError, IndexError, TypeError, yaml.YAMLError, subprocess.CalledProcessError)
FORMAT = "aformat=sample_rates=44100:channel_layouts=stereo"
REVERB = "afir=dry=1:wet=1:irnorm=2"
TITLES = {
    "invitatory": "Invitatório", "invocation": "Invocação inicial", "hymn": "Hino", "psalm": "Salmodia",
    "reading": "Leitura breve", "lesson": "Segunda leitura", "responsory": "Responsório", "canticle": "Cântico evangélico",
    "preces": "Preces", "our_father": "Oração dominical", "oremos": "Oração conclusiva", "prayer": "Oração conclusiva",
    "dismissal": "Conclusão", "conclusion": "Conclusão",
}
READINGS = ("Leitura breve", "Primeira leitura", "Segunda leitura")
# How long the room rings after the last word when no music closes the Hour.
TAIL = 2.5
# The line the episode's notes give for each season that changes the sounds.
SEASON_NOTES = {
    "advent": "No Advento, o órgão cala-se.",
    "lent": "Na Quaresma, o órgão cala-se.",
    "triduum": "No Tríduo Pascal, calam-se o órgão e os sinos.",
    "dead": "Na Comemoração de todos os fiéis defuntos, sem órgão, e um só toque de sino, grave.",
}
EVENING = ("vesperas", "completas")


def easter(year: int) -> date:
    """Easter Sunday, by the anonymous Gregorian computus."""
    a, (b, c) = year % 19, divmod(year, 100)
    d, e = divmod(b, 4)
    g = (b - (b + 8) // 25 + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return date(year, month, day + 1)


def season(day: str, hour: str) -> str | None:
    """The season whose rules change an Hour's sounds: advent, lent, triduum, dead (All Souls' Day), or None."""
    d, evening = date.fromisoformat(day), hour in EVENING
    thursday = easter(d.year) - timedelta(3)
    advent = date(d.year, 12, 3) - timedelta((date(d.year, 12, 3).weekday() + 1) % 7)  # the Sunday on or before 3 December
    if (d.month, d.day) == (11, 2):
        return "dead"
    if thursday < d < easter(d.year) or d == thursday and evening:  # from the Mass of the Lord's Supper to the Vigil
        return "triduum"
    if easter(d.year) - timedelta(46) <= d <= thursday:
        return "lent"
    # Advent begins with the First Vespers of its first Sunday, and ends with the First Vespers of Christmas.
    if advent <= d < date(d.year, 12, 24) or d == advent - timedelta(1) and evening or (d.month, d.day) == (12, 24) and not evening:
        return "advent"
    return None


def for_hour(config: dict, day: str, hour: str) -> dict:
    """The settings, with the bell and organ of this Hour on this day."""
    now = season(day, hour)
    bell = {**config["bell"], "sound": (config["bell"].get("sound") or {}).get(hour)}
    if now == "triduum":
        bell["sound"] = None
    elif now == "dead":
        bell |= {"sound": bell.get("toll"), "once": True}
    organ = hour in config.get("organ_hours", []) and now is None
    return {**config, "bell": bell, **({} if organ else {"intro": {}, "outro": {}, "antiphon_note": {}})}


def load_config(path: Path = CONFIG) -> dict:
    return {**yaml.safe_load(path.read_text(encoding="utf-8")), "folder": path.resolve().parent}


def asset(config: dict, *keys: str) -> Path | None:
    """The file a setting names, or None, with a warning, if it is not there."""
    value = config
    for key in keys:
        value = (value or {}).get(key)
    if not value:
        return None
    path = config["folder"] / value
    if path.is_file():
        return path
    print(f"warning: {'.'.join(keys)}: {path} is not there; going on without it", file=sys.stderr)
    return None


def download(url: str) -> bytes:
    # Cloudflare refuses urllib's own name.
    request = urllib.request.Request(url, headers={"User-Agent": "oremus-podcast/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def fetch_hour(day: str, hour: str, base: str, public: Path) -> dict:
    """The manifest of an Hour, with every piece it names on disk."""
    path = public / "manifests" / f"{day}-{hour}.json"
    manifest = json.loads(path.read_bytes() if path.is_file() else download(f"{base}/manifests/{path.name}"))
    if (manifest["date"], manifest["hour"]) != (day, hour):
        raise ValueError(f"{path.name} is the manifest of {manifest['date']} {manifest['hour']}")

    def missing() -> list[str]:
        return sorted({t["hash"] for t in manifest["tracks"] if not (public / r2.PIECES / f"{t['hash']}.mp3").is_file()})

    if missing() and r2.enabled():
        r2.pull(missing(), public)

    def get(digest: str) -> None:
        target = public / r2.PIECES / f"{digest}.mp3"
        part = target.with_suffix(".part.mp3")
        part.write_bytes(download(f"{base}/{r2.PIECES}/{digest}.mp3"))
        os.replace(part, target)

    (public / r2.PIECES).mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(get, missing()))
    return manifest


def grouped(tracks: list[dict]) -> list[tuple[str, list[int]]]:
    """(type, indexes of its tracks) of each numbered group of a manifest."""
    return [(kind, [i for i, _ in run]) for (_, kind), run in itertools.groupby(
        enumerate(tracks), key=lambda item: (item[1]["section_id"].split("_")[0], item[1]["type"]))]


def openings(tracks: list[dict]) -> set[int]:
    """The tracks at which an antiphon opens a psalm: antiphons open and close in turn."""
    out: set[int] = set()
    groups = grouped(tracks)
    said = [(indexes, groups[g + 1][0] if g + 1 < len(groups) else "")
            for g, (kind, indexes) in enumerate(groups) if kind == "antiphon"]
    opened = None  # the words of the antiphon still to be closed
    for n, (indexes, following) in enumerate(said):
        words = tracks[indexes[0]]["hash"]
        # The feed can leave a closing one out: then a psalm comes next, and its antiphon is said again after it.
        unclosed = (opened and following in ("psalm", "canticle") and (words != opened or len(indexes) == 1)
                    and n + 1 < len(said) and tracks[said[n + 1][0][0]]["hash"] == words)
        if not opened or unclosed:
            out.add(indexes[0])  # older recordings say it twice here, in one group
            opened = words
        elif len(indexes) > 1:
            out.add(indexes[1])  # the same words close one psalm and open the next
        else:
            opened = None
    return out


def sections(tracks: list[dict], hour: str) -> list[tuple[str, int]]:
    """(title, index of its first track) of each part of the Hour, told from the types the manifest has."""
    groups, opens = grouped(tracks), openings(tracks)
    out: list[tuple[str, int]] = []
    for n, (kind, indexes) in enumerate(groups):
        before = groups[n - 1] if n else ("", [])
        if kind == "antiphon":
            # An opening antiphon goes with what it opens, and a closing one stays where it is.
            indexes = [i for i in indexes if i in opens]
            kind = groups[n + 1][0] if indexes and n + 1 < len(groups) else ""
        elif kind == "psalm" and hour != "leitura" and before[0] == "antiphon" and not opens.intersection(before[1]):
            # The feed often prints "Leitura breve" without a heading, so it is recorded as more psalm:
            # it is what follows a closing antiphon with no antiphon of its own.
            kind = "reading"
        title = TITLES.get(kind)
        if title == "Leitura breve" and hour == "leitura":
            title = "Primeira leitura"
        if title == "Salmodia" and out and out[-1][0] == "Invitatório":
            continue  # its own psalm
        if title and (not out or out[-1][0] != title):
            out.append((title, indexes[0]))
    if not out:
        raise ValueError("no known part in the manifest")
    return [(out[0][0], 0), *out[1:]]


def paced(tracks: list[dict], parts: list[tuple[str, int]], gaps: dict, bells: list[str], ahead: float) -> list[dict]:
    """The tracks with the podcast's pauses, and room for a bell before each part in `bells`."""
    tracks = [dict(track) for track in tracks]
    starts = {index: title for title, index in parts if index}
    part = parts[0][0]

    def set_pause(i: int, gap: float | None) -> None:
        if gap is not None:
            tracks[i]["pause_after_ms"] = round(gap * 1000)

    opens = openings(tracks)
    group = [track["section_id"].split("_")[0] for track in tracks]
    for i in range(1, len(tracks)):
        if i in starts:
            set_pause(i - 1, gaps.get("between_sections"))
            around = [gaps.get("before_readings") if starts[i] in READINGS else None,
                      gaps.get("after_readings") if part in READINGS else None]
            set_pause(i - 1, max((gap for gap in around if gap is not None), default=None))
            part = starts[i]
            if starts[i] in bells:
                tracks[i - 1]["pause_after_ms"] += round(ahead * 1000)
        elif i in opens or (group[i] != group[i - 1] and tracks[i]["type"] == "psalm" and tracks[i - 1]["type"] == "doxology"):
            set_pause(i - 1, gaps.get("between_psalms"))
    tracks[-1]["pause_after_ms"] = 0  # what follows the last word is the outro's business
    return tracks


def ffmpeg(*arguments: str) -> str:
    """Run ffmpeg and return what it logged."""
    done = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-nostats", "-y", *arguments], capture_output=True, text=True)
    if done.returncode:
        raise OSError(f"ffmpeg failed: {done.stderr[-1500:]}")
    return done.stderr


def loudnorm(target: dict, *more: str) -> str:
    return ":".join([f"loudnorm=I={target['loudness']}:TP={target['true_peak']}:LRA={target['range']}", *more, "print_format=json"])


def loudnorm_report(log: str) -> dict:
    return json.loads(log[log.rindex("{"):log.rindex("}") + 1])


def measure(path: Path, target: dict, *filters: str) -> dict:
    """loudnorm's first pass over a file, after any filters."""
    found = loudnorm_report(ffmpeg("-i", str(path), "-af", ",".join([FORMAT, *filters, loudnorm(target)]), "-f", "null", "-"))
    if "inf" in found["input_i"]:
        raise ValueError(f"{path.name} is silent")
    return found


def reverb_loudness(speech: Path, ir: Path, target: dict) -> float:
    graph = f"[0]{FORMAT},highpass=f=80[voice];[1]{FORMAT}[ir];[voice][ir]{REVERB},{loudnorm(target)}"
    found = loudnorm_report(ffmpeg("-i", str(speech), "-i", str(ir), "-filter_complex", graph, "-f", "null", "-"))
    if "inf" in found["input_i"]:
        raise ValueError(f"{ir.name} is silent")
    return float(found["input_i"])


def antiphons(tracks: list[dict], starts: list[float], length: float) -> list[tuple[float, float]]:
    """From when to when antiphons are said. One that follows another closely carries on from it."""
    out: list[tuple[float, float]] = []
    for track, start, after in zip(tracks, starts, [*starts[1:], length]):
        if track["type"] != "antiphon":
            continue
        end = after - track["pause_after_ms"] / 1000
        if out and start - out[-1][1] < 3:
            start = out.pop()[0]
        out.append((start, end))
    return out


def design(speech: Path, output: Path, bells: list[float], sung: list[tuple[float, float]], config: dict) -> float:
    """Put the voice in the chapel, with its music and bells, and a held note under the `sung` spans.

    Returns the second the voice starts at.
    """
    target, bed = config["master"], config["bed"]
    length = seconds(speech)
    voice = float(measure(speech, target)["input_i"])
    ir = asset(config, "chapel", "impulse_response")
    intro, outro = asset(config, "intro", "bed"), asset(config, "outro", "bed")
    bell = asset(config, "bell", "sound") if bells else None
    lead = config["intro"]["alone"] if intro else 0
    total = lead + length + (config["outro"]["alone"] if outro else TAIL)

    inputs, graph, mixed = ["-i", str(speech)], [], ["[voice]"]

    def add(path: Path, *options: str) -> str:
        inputs.extend([*options, "-i", str(path)])
        return f"[{inputs.count('-i') - 1}]"

    def level(path: Path, db: float) -> float:
        """The gain that puts a sound `db` next to the voice."""
        return voice + db - float(measure(path, target)["input_i"])

    # Padded first, so the reverb has room to die away.
    graph.append(f"[0]{FORMAT},highpass=f=80,adelay={round(lead * 1000)}:all=1,apad=whole_dur={total}[speech]")
    if ir:
        chapel = config["chapel"]
        # afir's own dry and wet are gains into and out of the convolution: its output is all reverb. So the voice
        # is split and mixed here. How loud a reverb comes out depends on the recording of the room, so it is brought
        # level with the voice first: dry:wet is then the true mix, whatever the file.
        reverb = voice - reverb_loudness(speech, ir, target)
        graph += ["[speech]asplit[dry][send]", f"{add(ir)}{FORMAT}[ir]", f"[send][ir]{REVERB},volume={reverb:.2f}dB[wet]",
                  f"[dry][wet]amix=inputs=2:weights={chapel['dry']} {chapel['wet']}:duration=first[voice]"]
    else:
        graph.append("[speech]anull[voice]")

    def play(path: Path, name: str, at: float, span: float, start_db: float, end_db: float, ramp_at: float) -> None:
        """A bed from `at` for `span` seconds, going from one level to the other at `ramp_at`, with a fade at each end."""
        gain, fade, ramp = level(path, 0), bed["fade"], bed["ramp"]
        span = min(span, seconds(path))
        graph.append(
            f"{add(path)}{FORMAT},atrim=duration={span},asetpts=PTS-STARTPTS,"
            f"volume='pow(10,({gain + start_db}+({end_db - start_db})*clip((t-{ramp_at})/{ramp},0,1))/20)':eval=frame,"
            f"afade=t=in:d={fade},afade=t=out:st={max(0, span - fade)}:d={fade},adelay={round(at * 1000)}:all=1[{name}]")
        mixed.append(f"[{name}]")

    if intro:
        play(intro, "intro", 0, lead + config["intro"]["under"], bed["level_db"], bed["duck_db"], lead - bed["ramp"])
    if outro:
        under = min(config["outro"]["under"], length)
        play(outro, "outro", lead + length - under, under + config["outro"]["alone"], bed["duck_db"], bed["level_db"], under)
    if bell:
        gain = level(bell, config["bell"]["level_db"])
        for n, at in enumerate(bells):
            graph.append(f"{add(bell)}{FORMAT},volume={gain}dB,adelay={round((lead + at) * 1000)}:all=1[bell{n}]")
            mixed.append(f"[bell{n}]")

    def hold(path: Path, name: str, at: float, span: float, db: float, fade: float) -> None:
        """A sound made to be repeated without a seam, from `at` for `span` seconds."""
        graph.append(f"{add(path, '-stream_loop', '-1')}{FORMAT},atrim=duration={span},asetpts=PTS-STARTPTS,volume={level(path, db)}dB,"
                     f"afade=t=in:d={fade},afade=t=out:st={max(0, span - fade)}:d={fade},adelay={round(at * 1000)}:all=1[{name}]")
        mixed.append(f"[{name}]")

    if room := asset(config, "ambience", "sound"):
        hold(room, "room", 0, total, config["ambience"]["level_db"], 2)
    if sung and (note := asset(config, "antiphon_note", "sound")):
        early, late = 1.2, 0.8  # it rises before the first word and goes after the last
        for n, (start, end) in enumerate(sung):
            at = max(0, lead + start - early)
            hold(note, f"note{n}", at, lead + end + late - at, config["antiphon_note"]["level_db"], 1.5)
    graph.append(f"{''.join(mixed)}amix=inputs={len(mixed)}:normalize=0:duration=first,atrim=duration={total}[out]")
    # Floating point: nothing clips before the master sets the level.
    ffmpeg(*inputs, "-filter_complex", ";".join(graph), "-map", "[out]", "-c:a", "pcm_f32le", str(output))
    return lead


def master(mix: Path, output: Path, target: dict) -> None:
    """Two-pass loudnorm with one gain for the whole Hour.

    `linear=true` is only obeyed if that gain keeps the peaks under the limit and the range is within LRA; otherwise
    loudnorm silently goes back to riding the level. So peaks that would not fit are limited first, and the range
    asked for is never less than the one there is.
    """
    peak, filters = target["true_peak"], []
    found = measure(mix, target)
    gain = target["loudness"] - float(found["input_i"])
    if float(found["input_tp"]) + gain > peak:
        # A decibel lower, as the limiter sees samples and not the peaks between them.
        ceiling = 10 ** ((peak - 1) / 20)
        for _ in range(8):
            filters = [f"volume={gain:.2f}dB", f"alimiter=limit={ceiling:.4f}:attack=5:release=50:level=false"]
            found = measure(mix, target, *filters)
            left = target["loudness"] - float(found["input_i"])  # what the limiter took away
            if abs(left) < 0.2 and float(found["input_tp"]) + left <= peak:
                break
            gain += left
    linear = {**target, "range": max(target["range"], float(found["input_lra"]))}
    second = loudnorm(linear, *(f"measured_{ours}={found[theirs]}" for ours, theirs in (
        ("I", "input_i"), ("TP", "input_tp"), ("LRA", "input_lra"), ("thresh", "input_thresh"))),
        f"offset={found['target_offset']}", "linear=true")
    part = output.with_suffix(".part.mp3")
    def encode(lost: float) -> None:
        # -ar: loudnorm works at 192 kHz and would leave it so.
        log = ffmpeg("-i", str(mix), "-af", ",".join([FORMAT, *filters, second, f"volume={lost:.2f}dB"]), "-ar", "44100",
                     "-ac", "2", "-c:a", "libmp3lame", "-b:a", target["bitrate"], str(part))
        if loudnorm_report(log)["normalization_type"] != "linear":
            raise ValueError("loudnorm would not use a single gain; lower master.loudness or raise master.true_peak")

    try:
        encode(0)
        # LAME turns the sound down a little at some bit rates (0.45 dB at 128k).
        lost = target["loudness"] - float(measure(part, target)["input_i"])
        if abs(lost) > 0.1:
            encode(lost)
        os.replace(part, output)
    finally:
        part.unlink(missing_ok=True)


def master_hour(day: str, hour: str, config: dict, public: Path) -> tuple[Path, list[dict]]:
    """Make audio/podcast/<day>-<hour>.mp3. Returns it, and its chapters as {"title", "start", "end"}."""
    config = for_hour(config, day, hour)
    manifest = fetch_hour(day, hour, config["audio_base"].rstrip("/"), public)
    parts = sections(manifest["tracks"], hour)
    bell = config["bell"] if asset(config, "bell", "sound") else {"before": [], "ahead": 0}
    rung = [title for title, i in parts if i and title in bell["before"]][:1 if bell.get("once") else None]
    tracks = paced(manifest["tracks"], parts, config.get("gaps") or {}, rung, bell["ahead"])
    output = public / "audio" / "podcast" / f"{day}-{hour}.mp3"
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        speech, mix = Path(tmp) / "speech.mp3", Path(tmp) / "mix.wav"
        starts = join({**manifest, "tracks": tracks}, speech, public, timed=True)
        # A part that a bell announces starts at the bell.
        begins = [(title, starts[i] - (bell["ahead"] if title in rung else 0)) for title, i in parts]
        lead = design(speech, mix, [at for title, at in begins if title in rung],
                      antiphons(tracks, starts, seconds(speech)), config)
        master(mix, output, config["master"])
    edges = [0.0, *(round(lead + at, 3) for _, at in begins[1:]), round(seconds(output), 3)]
    return output, [{"title": title, "start": a, "end": b} for (title, _), a, b in zip(begins, edges, edges[1:])]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--date", required=True, help="YYYY-MM-DD")
    parser.add_argument("--hour", required=True, help="laudes, vesperas, ...")
    parser.add_argument("--config", type=Path, default=CONFIG)
    args = parser.parse_args(argv)
    try:
        output, chapters = master_hour(args.date, args.hour, load_config(args.config), REPO_ROOT / "public")
    except ERRORS as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    for chapter in chapters:
        print(f"{int(chapter['start'] // 60):3d}:{chapter['start'] % 60:04.1f}  {chapter['title']}")
    print(output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
