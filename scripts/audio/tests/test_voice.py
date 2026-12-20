import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import beads  # noqa: E402
import voice  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")


def terco(name, *steps):
    return {"id": f"terco-{name}", "fingerprint": "f", "steps": [{"id": f"s{n}", "texts": list(t)} for n, t in enumerate(steps)]}


RECORDINGS = [terco("a", ["Um."], ["Dois."]), terco("b", ["Um."], ["Três."]), {"id": "coroa", "steps": [{"id": "x", "texts": ["Outro."]}]}]


def spoken(path, silence=1):
    """A tone with silence on both sides, standing in for a take."""
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=300:r=48000:d=1", "-af",
                    f"adelay={silence * 1000},apad=pad_dur={silence}", str(path)], check=True)


def test_the_list_has_the_terco_clips_once_shared_prayers_first():
    assert [text for _, text in voice.clips(RECORDINGS)] == ["Um.", "Dois.", "Três."]


@needs_ffmpeg
def test_takes_are_trimmed_and_the_terco_needs_all_of_its_own(tmp_path):
    takes, public = tmp_path / "takes", tmp_path / "public"
    takes.mkdir()
    assert voice.manifest(RECORDINGS[0], RECORDINGS, public, 900, 1000) is None
    spoken(takes / "1.wav")
    spoken(takes / "2 dois.wav")
    made, missing = voice.import_folder(RECORDINGS, takes, public)
    assert missing == [3] and voice.seconds(made[0]) == pytest.approx(1.4, abs=0.2)
    assert [t["pause_after_ms"] for t in voice.manifest(RECORDINGS[0], RECORDINGS, public, 900, 1000)["tracks"]] == [1000, 1000]
    with pytest.raises(ValueError, match="3"):
        voice.manifest(RECORDINGS[1], RECORDINGS, public, 900, 1000)


@needs_ffmpeg
def test_beads_records_the_terco_from_your_clips_without_the_generated_voice(monkeypatch, tmp_path):
    takes, public = tmp_path / "takes", tmp_path / "public"
    takes.mkdir()
    spoken(takes / "1.wav")
    spoken(takes / "2.wav")
    voice.import_folder(RECORDINGS, takes, public)
    monkeypatch.setattr(beads, "recordings", lambda: RECORDINGS)
    monkeypatch.setattr(beads, "render", lambda *a: pytest.fail("nothing to synthesize"))
    beads.record(RECORDINGS[0], tmp_path)
    assert (public / "audio" / "beads" / "terco-a.json").is_file()


def test_a_number_outside_the_list_is_refused(tmp_path):
    (tmp_path / "9.m4a").touch()
    with pytest.raises(ValueError, match="no such number"):
        voice.import_folder(RECORDINGS, tmp_path, tmp_path / "public")


@needs_ffmpeg
def test_the_takes_of_a_repeated_prayer_are_said_in_turn(tmp_path):
    takes, public = tmp_path / "takes", tmp_path / "public"
    takes.mkdir()
    recordings = [terco("a", ["Um."], ["Um."], ["Um."])]
    spoken(takes / "1.wav")
    spoken(takes / "1-2 again.wav")
    made, missing = voice.import_folder(recordings, takes, public)
    first, second = voice.clip_name("Um."), voice.clip_name("Um.") + "-2"
    assert sorted(p.stem for p in made) == [first, second] and missing == []
    assert [t["hash"] for t in voice.manifest(recordings[0], recordings, public, 900, 1000)["tracks"]] == [first, second, first]


def test_the_list_asks_for_more_takes_of_what_is_said_often(tmp_path):
    voice.write_list([terco("a", *[["Um."]] * 20, ["Dois."])], tmp_path / "lista.md")
    text = (tmp_path / "lista.md").read_text(encoding="utf-8")
    assert "grava 5 versões" in text and text.count("versões)") == 1


def test_what_is_heard_is_matched_in_any_order_and_across_long_pauses():
    wanted = ["Graças a Deus.", "Pai nosso, que estais nos céus, santificado seja o vosso nome."]
    heard = ["pai nosso que estais nos ceus", "santificado seja o vosso nome", "hum, outra vez", "Graças a Deus!"]
    assert voice.match(heard, wanted) == [(0, 1, 2), (2, 2, None), (3, 3, 1)]


@needs_ffmpeg
def test_one_recording_is_cut_into_numbered_takes(monkeypatch, tmp_path):
    spoken(tmp_path / "um.wav", silence=2)
    (tmp_path / "list.txt").write_text("file um.wav\n" * 3)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "concat", "-i", str(tmp_path / "list.txt"),
                    str(tmp_path / "all.wav")], check=True)
    monkeypatch.setattr(voice, "transcribe", lambda wavs: ["Dois.", "Um.", "Dois."])
    often = [terco("a", ["Um."], *[["Dois."]] * 5)]
    takes, unknown = voice.split(often, tmp_path / "all.wav", tmp_path / "takes")
    assert unknown == [] and takes == {2: 2, 1: 1}
    assert sorted(p.name for p in (tmp_path / "takes").glob("*.wav")) == ["1.wav", "2-2.wav", "2.wav"]


def test_a_long_prayer_does_not_swallow_its_neighbours():
    long = "Avé Maria, cheia de graça, o Senhor é convosco, bendita sois vós entre as mulheres. " * 2
    heard = ["outra coisa qualquer", "Fruto: Fé.", long]
    assert voice.match(heard, [long, "Fruto: Fé."]) == [(0, 0, None), (1, 1, 2), (2, 2, 1)]


@needs_ffmpeg
def test_the_quiet_end_of_a_phrase_is_kept(tmp_path):
    # A second of voice, then half a second fading 35 dB under it.
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=300:r=48000:d=1.5", "-af",
                    "volume='if(lt(t,1),1,0.018)':eval=frame,adelay=1000,apad=pad_dur=1", str(tmp_path / "take.wav")], check=True)
    voice.convert(tmp_path / "take.wav", tmp_path / "clip.mp3")
    assert voice.seconds(tmp_path / "clip.mp3") == pytest.approx(1.9, abs=0.2)


@needs_ffmpeg
@pytest.mark.parametrize("heard, takes", [
    (["Um.", "Dois.", "Um."], {1: 1, 2: 1}),  # said once a Terço: the last time counts
    (["Dois.", "Engano.", "Dois."], {2: 1}),  # a slip is dropped from a repeated prayer
    (["Dois.", "Qualquer coisa a meio", "Engano."], {2: 1}),  # the slip was not recognised: nothing else goes
])
def test_a_slip_is_not_kept(monkeypatch, tmp_path, heard, takes):
    spoken(tmp_path / "um.wav", silence=2)
    (tmp_path / "list.txt").write_text("file um.wav\n" * 3)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "concat", "-i", str(tmp_path / "list.txt"),
                    str(tmp_path / "all.wav")], check=True)
    monkeypatch.setattr(voice, "transcribe", lambda wavs: heard)
    often = [terco("a", ["Um."], *[["Dois."]] * 5)]
    assert voice.split(often, tmp_path / "all.wav", tmp_path / "takes")[0] == takes


@needs_ffmpeg
def test_importing_a_prayer_replaces_its_earlier_takes(tmp_path):
    first, again, public = tmp_path / "first", tmp_path / "again", tmp_path / "public"
    first.mkdir(), again.mkdir()
    spoken(first / "1.wav"), spoken(first / "1-2.wav"), spoken(first / "2.wav"), spoken(again / "1.wav")
    voice.import_folder(RECORDINGS, first, public)
    voice.import_folder(RECORDINGS, again, public)
    um, dois = voice.clip_name("Um."), voice.clip_name("Dois.")
    assert sorted(p.stem for p in (public / "audio" / "voice").glob("*.mp3")) == sorted([um, dois])
    # a replaced take that comes back from the bucket is not said
    shutil.copy(public / "audio" / "voice" / f"{um}.mp3", public / "audio" / "voice" / f"{um}-2.mp3")
    tracks = voice.manifest(terco("a", ["Um."], ["Um."]), RECORDINGS, public, 900, 1000)["tracks"]
    assert [t["hash"] for t in tracks] == [um, um]


@needs_ffmpeg
def test_importing_from_another_folder_keeps_what_was_listed_and_counts_what_is_there(tmp_path):
    takes, public = tmp_path / "takes", tmp_path / "public"
    takes.mkdir()
    spoken(takes / "2.wav")
    out = public / "audio" / "voice"
    out.mkdir(parents=True)
    um = voice.clip_name("Um.")
    (out / "takes.json").write_text(json.dumps({um: [um]}))  # fetched from the bucket; the clip is not here
    _, missing = voice.import_folder(RECORDINGS, takes, public)
    assert missing == [3]
    assert json.loads((out / "takes.json").read_text()) == {um: [um], voice.clip_name("Dois."): [voice.clip_name("Dois.")]}


def test_take_zero_is_refused(tmp_path):
    (tmp_path / "1-0.wav").touch()
    with pytest.raises(ValueError, match="numbered from 1"):
        voice.import_folder(RECORDINGS, tmp_path, tmp_path / "public")
