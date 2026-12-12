import json
import re
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import beads  # noqa: E402
from beads import BEAD_PAUSE_MS, cues, sections  # noqa: E402
from from_liturgy import STANZA_PAUSE_MS  # noqa: E402
from join import join  # noqa: E402

RECORDING = {"id": "x", "steps": [
    {"id": "a", "texts": ["Um.", "Dois."]},
    {"id": "b", "texts": ["Três."]},
]}


def test_a_short_pause_after_each_bead_and_the_hours_pause_inside_it():
    made = sections(RECORDING)["sections"]
    assert [s["pause_after_ms"] for s in made] == [STANZA_PAUSE_MS, BEAD_PAUSE_MS, BEAD_PAUSE_MS]


def test_a_bead_starts_with_its_first_piece():
    manifest = {"tracks": [{"section_id": s["id"]} for s in sections(RECORDING)["sections"]]}
    assert cues(manifest, [0.0, 1.5, 2.25], "f1") == {"fingerprint": "f1", "steps": [{"id": "a", "start": 0.0}, {"id": "b", "start": 2.25}]}


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_join_says_where_each_piece_starts(tmp_path):
    import subprocess

    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "sine=r=44100", "-t", "1",
                    "-b:a", "64k", str(tmp_path / "one.mp3")], check=True)
    track = {"audio_mp3": "/one.mp3", "pause_after_ms": 500}
    starts = join({"tracks": [track, track, track]}, tmp_path / "out.mp3", tmp_path, timed=True)
    assert starts == pytest.approx([0, 1.5, 3.0], abs=0.2)


def tone(path):
    import subprocess

    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=r=44100", "-t", "0.3",
                    "-b:a", "64k", str(path)], check=True)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_a_bead_with_nothing_to_say_is_refused(monkeypatch, tmp_path):
    monkeypatch.setattr(beads, "render", lambda text, voice, targets: tone(targets[0]))
    silent = {"id": "x", "fingerprint": "f", "steps": [{"id": "a", "texts": ["Um."]}, {"id": "b", "texts": ["(só rubrica)"]}]}
    with pytest.raises(ValueError, match="nothing to say"):
        beads.record(silent, tmp_path)
    assert not (tmp_path / "public" / "audio" / "beads" / "x.json").exists()


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_the_timing_file_names_its_own_audio(monkeypatch, tmp_path):
    monkeypatch.setattr(beads, "render", lambda text, voice, targets: tone(targets[0]))
    folder = tmp_path / "public" / "audio" / "beads"
    named = []
    for texts in (["Um."], ["Um.", "Dois."]):
        beads.record({"id": "x", "fingerprint": "f", "steps": [{"id": "a", "texts": texts}]}, tmp_path)
        named.append(json.loads((folder / "x.json").read_text())["audio"])
    assert re.fullmatch(r"x-[0-9a-f]{12}\.mp3", named[0]) and named[0] != named[1]
    assert all((folder / name).is_file() for name in named)  # a reader of the older timings still has its audio
