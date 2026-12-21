import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import master  # noqa: E402
import publish  # noqa: E402
import r2  # noqa: E402

RED = '<span style="color: #ff0000;">{}</span>'.format


def tracks(*groups):
    """Tracks as a manifest has them, from (type, how many pieces)."""
    return [{"section_id": f"{n:02d}_{kind}" + (f"_{i}" if count > 1 else ""), "type": kind, "hash": "a" * 16,
             "audio_mp3": f"/audio/pt-pt/{'a' * 16}.mp3", "pause_after_ms": 2500}
            for n, (kind, count) in enumerate(groups, 1) for i in range(1, count + 1)]


PSALM = [("antiphon", 1), ("psalm", 2), ("doxology", 2), ("antiphon", 1)]
LAUDES = tracks(("invitatory", 1), ("antiphon", 1), ("psalm", 2), ("doxology", 1), ("antiphon", 1), ("hymn", 1), *PSALM, *PSALM,
                ("reading", 1), ("responsory", 1), ("antiphon", 1), ("canticle", 1), ("doxology", 1), ("antiphon", 1), ("preces", 1),
                ("our_father", 1), ("oremos", 1), ("prayer", 1), ("amen", 1), ("dismissal", 1))


def titles(found):
    return [title for title, _ in found]


def test_chapters_follow_the_parts_of_the_hour():
    found = master.sections(LAUDES, "laudes")
    assert titles(found) == ["Invitatório", "Hino", "Salmodia", "Leitura breve", "Responsório", "Cântico evangélico",
                             "Preces", "Oração dominical", "Oração conclusiva", "Conclusão"]
    # The canticle starts at its own antiphon.
    assert LAUDES[dict(found)["Cântico evangélico"]]["section_id"] == "17_antiphon"


def test_a_short_reading_recorded_as_psalm_is_still_a_chapter():
    vespers = tracks(("invocation", 1), ("hymn", 1), *PSALM, ("psalm", 3), ("antiphon", 1), ("canticle", 1), ("antiphon", 1))
    for track in vespers[-4:]:
        track["hash"] = "b" * 16  # the canticle has an antiphon of its own
    assert titles(master.sections(vespers, "vesperas"))[2:] == ["Salmodia", "Leitura breve", "Cântico evangélico"]
    # In the Office of Readings what comes there is a versicle.
    office = tracks(("hymn", 1), *PSALM, ("psalm", 2), ("reading", 2), ("lesson", 2))
    assert titles(master.sections(office, "leitura")) == ["Hino", "Salmodia", "Primeira leitura", "Segunda leitura"]


def test_pauses_are_the_configured_ones_and_make_room_for_the_bell():
    parts = master.sections(LAUDES, "laudes")
    paced = master.paced(LAUDES, parts, {"between_psalms": 0.8, "between_sections": 1.5}, ["Leitura breve"], 2)
    after = {t["section_id"]: t["pause_after_ms"] for t in paced}
    assert after["10_antiphon"] == 800  # one psalm to the next
    assert after["14_antiphon"] == 3500  # section gap and bell
    assert after["06_hymn"] == 1500
    assert after["08_psalm_1"] == 2500  # inside a psalm nothing changes
    assert LAUDES[-1]["pause_after_ms"] == 2500  # the manifest itself is left alone
    readings = master.paced(LAUDES, parts, {"before_readings": 2, "after_readings": 3.5}, ["Leitura breve"], 2)
    after = {t["section_id"]: t["pause_after_ms"] for t in readings}
    assert (after["14_antiphon"], after["15_reading"], after["16_responsory"]) == (4000, 3500, 2500)
    kept = master.paced(LAUDES, parts, {"between_psalms": None}, [], 0)
    assert [t["pause_after_ms"] for t in kept[:-1]] == [2500] * (len(LAUDES) - 1)


def test_citations_leave_out_alternatives_and_texts():
    html = (f"<p>{RED('Salmo 94 (95)')}<br />{RED('Título')}</p><p>Vinde.</p><p>{RED('OU – II')}</p><p>{RED('Salmo 23 (24)')}</p>"
            f"<h3>{RED('Salmodia')}</h3><p>{RED('Cântico Is 2, 1-4')}</p><p>{RED('Leitura breve Jr 23, 6')}</p><p>Texto 3.</p>"
            f"<h3>{RED('Primeira leitura')}</h3><p>Do Livro de Isaías {RED('30, 27-33')}</p><p>Texto.</p>")
    liturgy = {"memories": [{"parts": [{"title": "Sexta", "verses": [{"order": 1, "text": html}]}]}]}
    assert publish.citations(liturgy, "sexta") == ["Salmo 94 (95)", "Cântico Is 2, 1-4", "Leitura breve: Jr 23, 6",
                                                     "Primeira leitura: Do Livro de Isaías 30, 27-33"]


def item(day, hour="laudes", title="t"):
    found = ET.Element("item")
    for name, value in (("title", title), ("guid", f"oremus:{day}:{hour}"),
                        ("pubDate", publish.format_datetime(publish.datetime.combine(date.fromisoformat(day), publish.time(), publish.LISBON)))):
        ET.SubElement(found, name).text = value
    return found


def test_the_feed_replaces_an_episode_and_drops_the_old_ones():
    config = master.load_config()
    first = publish.feed([item("2026-11-01"), item("2026-12-14"), item("2026-12-15", title="velho")], config)
    again = publish.published_items(publish.feed([*publish.published_items(first), item("2026-12-15", title="novo")], config))
    assert [(i.findtext("guid"), i.findtext("title")) for i in again] == [
        ("oremus:2026-12-15:laudes", "novo"), ("oremus:2026-12-14:laudes", "t")]


def test_a_feed_that_cannot_be_read_is_not_taken_for_none(monkeypatch, tmp_path):
    def answer(code):
        def download(url):
            raise publish.urllib.error.HTTPError(url, code, "", None, None)
        return download

    monkeypatch.setattr(publish, "download", answer(404))
    assert publish.current_feed(master.load_config(), tmp_path / "feed.xml", True) is None
    monkeypatch.setattr(publish, "download", answer(503))
    with pytest.raises(OSError):
        publish.current_feed(master.load_config(), tmp_path / "feed.xml", True)


def test_episodes_are_pruned_with_their_day():
    for name in ("2026-12-15-laudes-0a1b2c3d.mp3", "2026-12-15-laudes-0a1b2c3d.json"):
        assert r2.DATED.fullmatch(f"audio/podcast/{name}")[1] == "2026-12-15"
    assert not r2.DATED.fullmatch("audio/podcast/feed.xml")


def sound(path, source, *options):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", source, *options, str(path)], check=True)


@pytest.mark.parametrize("with_sounds", [True, False])
def test_an_hour_becomes_an_episode(tmp_path, monkeypatch, capsys, with_sounds):
    public = tmp_path / "public"
    (public / "audio/pt-pt").mkdir(parents=True)
    (public / "manifests").mkdir()
    # Speech-like: bursts with sharp peaks, so that the limiter has work to do.
    sound(public / f"audio/pt-pt/{'a' * 16}.mp3", "aevalsrc='0.05*sin(2*PI*220*t)+0.6*sin(2*PI*330*t)*lt(mod(t,0.5),0.01)':d=3:s=44100",
          "-ac", "1", "-b:a", "64k")
    (public / "manifests/2026-12-15-laudes.json").write_text(json.dumps({"date": "2026-12-15", "hour": "laudes", "tracks": LAUDES}))
    (tmp_path / "config.yaml").write_text(master.CONFIG.read_text(encoding="utf-8"), encoding="utf-8")
    if with_sounds:
        (tmp_path / "assets").mkdir()
        sound(tmp_path / "assets/chapel_ir.flac", "anoisesrc=d=1:c=pink:seed=1,volume='exp(-4*t)':eval=frame")
        for name in ("intro", "outro"):
            sound(tmp_path / f"assets/{name}.mp3", "sine=f=200:d=20")
        sound(tmp_path / "assets/bell-laudes.mp3", "sine=f=900:d=2")
        for name in ("ambience", "note"):
            sound(tmp_path / f"assets/{name}.flac", "sine=f=150:d=2")
        sound(tmp_path / "assets/cover.jpg", "color=c=red:s=1400x1400", "-frames:v", "1")
    day = {"masses": [{"date": "2026-12-15", "title": "Terça-feira (15 de dezembro)"}],
           "memories": [{"parts": [{"title": t, "verses": []} for t in ("Invitatório", "Laudes")]}]}
    monkeypatch.setattr(publish, "fetch", lambda _: day)
    monkeypatch.setattr(master, "season", lambda *_: None)  # 15 December is in Advent, which would leave the organ out
    monkeypatch.setattr(publish, "download", lambda url: pytest.fail("nothing should be downloaded"))
    (public / "audio/podcast").mkdir()
    (public / "audio/podcast/feed.xml").write_bytes(publish.feed([item("2026-12-14")], master.load_config()))
    config = master.load_config(tmp_path / "config.yaml")
    assert publish.run(["2026-12-15"], ["laudes"], config, public, upload=False) == []
    assert ('is not there' in capsys.readouterr().err) != with_sounds

    items = publish.published_items((public / "audio/podcast/feed.xml").read_bytes())
    assert [i.findtext("guid") for i in items] == ["oremus:2026-12-15:laudes", "oremus:2026-12-14:laudes"]
    lines = items[0].findtext("description").split("\n")
    assert lines[1] == "Terça-feira" and lines[-2].endswith("https://oremus.pt/#/liturgia-horas?hora=laudes")
    assert lines[-1] == "Voz gerada por inteligência artificial."
    channel = ET.fromstring((public / "audio/podcast/feed.xml").read_bytes()).find("channel")
    assert channel.findtext(f"{{{publish.ITUNES}}}owner/{{{publish.ITUNES}}}email") == config["show"]["email"]
    enclosure = items[0].find("enclosure")
    audio = public / "audio/podcast" / enclosure.get("url").rsplit("/", 1)[1]
    assert enclosure.get("length") == str(audio.stat().st_size)
    info = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_chapters", "-show_streams", "-of", "json", str(audio)],
                                     check=True, capture_output=True, text=True).stdout)
    stream = info["streams"][0]
    assert (stream["sample_rate"], stream["channels"], stream["bit_rate"]) == ("44100", 2, "128000")
    assert (len(info["streams"]) == 2) == with_sounds  # the cover
    assert b"CTOC" in audio.read_bytes()[:500_000]
    chapters = json.loads(audio.with_suffix(".json").read_text(encoding="utf-8"))["chapters"]
    assert [c["title"] for c in chapters] == [c["tags"]["title"] for c in info["chapters"]] == titles(master.sections(LAUDES, "laudes"))
    found = master.measure(audio, config["master"])
    assert float(found["input_i"]) == pytest.approx(-16, abs=0.3)
    assert float(found["input_tp"]) <= -1


@pytest.mark.parametrize("loudness", [0.05, 1])
def test_the_reverb_is_the_proportion_asked_for_whatever_the_room_file(tmp_path, loudness):
    # The room is a single echo 1 s late, so voice and reverb can be told apart.
    sound(tmp_path / "ir.wav", f"aevalsrc='{loudness}*eq(n,44100)':s=44100:d=1.5", "-c:a", "pcm_f32le")
    sound(tmp_path / "speech.mp3", "aevalsrc='0.3*sin(2*PI*440*t)*lt(t,0.8)':d=2.5:s=44100", "-ac", "1", "-b:a", "64k")
    config = {**master.load_config(), "folder": tmp_path, "intro": {}, "outro": {},
              "chapel": {"impulse_response": "ir.wav", "dry": 10, "wet": 1}}
    master.design(tmp_path / "speech.mp3", tmp_path / "mix.wav", [], [], config)
    voice, echo = (float(master.measure(tmp_path / "mix.wav", config["master"], f"atrim={a}:{b}")["input_i"])
                   for a, b in ((0.1, 0.7), (1.1, 1.7)))
    assert voice - echo == pytest.approx(20, abs=1)


def test_the_note_covers_each_antiphon_and_carries_on_to_the_next():
    said = [{"type": kind, "pause_after_ms": 1500} for kind in ("antiphon", "antiphon", "psalm", "antiphon", "antiphon", "hymn")]
    assert master.antiphons(said, [0, 5, 10, 40, 45, 50], 60) == [(0, 8.5), (40, 48.5)]


def test_the_ambience_fills_the_pauses_and_the_note_only_its_span(tmp_path):
    sound(tmp_path / "speech.mp3", "aevalsrc='0.3*sin(2*PI*440*t)*lt(t,2)':d=12:s=44100", "-ac", "1", "-b:a", "64k")
    for name in ("room", "note"):
        sound(tmp_path / f"{name}.wav", "sine=f=440:d=1")  # shorter than needed, so it has to repeat
    config = {**master.load_config(), "folder": tmp_path, "intro": {}, "outro": {}, "chapel": {},
              "ambience": {"sound": "room.wav", "level_db": -32}, "antiphon_note": {"sound": "note.wav", "level_db": -20}}
    master.design(tmp_path / "speech.mp3", tmp_path / "mix.wav", [], [(7, 10)], config)
    voice, pause, note = (float(master.measure(tmp_path / "mix.wav", config["master"], f"atrim={a}:{b}")["input_i"])
                          for a, b in ((0.5, 1.8), (3, 5), (8, 9.5)))
    assert voice - pause == pytest.approx(32, abs=1.5)
    assert voice - note == pytest.approx(19, abs=2)  # the two together


def test_openings_are_told_from_closings_once_or_twice():
    once = tracks(*PSALM, *PSALM)
    assert [once[i]["section_id"] for i in sorted(master.openings(once))] == ["01_antiphon", "05_antiphon"]
    # Recordings made before 2026-12-21 say the opening one twice.
    twice = tracks(("antiphon", 2), *PSALM[1:], ("antiphon", 2), *PSALM[1:])
    assert [twice[i]["section_id"] for i in sorted(master.openings(twice))] == ["01_antiphon_1", "05_antiphon_1"]
    # The same words closing one psalm and opening the next make one group.
    same = tracks(("antiphon", 1), ("psalm", 1), ("antiphon", 2), ("psalm", 1), ("antiphon", 1))
    assert [same[i]["section_id"] for i in sorted(master.openings(same))] == ["01_antiphon", "03_antiphon_2"]
    # A closing one missing from the feed does not turn the rest round.
    missing = tracks(("antiphon", 1), ("psalm", 1), ("antiphon", 1), ("psalm", 1), ("antiphon", 1))
    missing[0]["hash"] = "b" * 16
    assert [missing[i]["section_id"] for i in sorted(master.openings(missing))] == ["01_antiphon", "03_antiphon"]
    missing[0]["hash"] = missing[2]["hash"]  # not even when the next psalm has the same antiphon
    assert [missing[i]["section_id"] for i in sorted(master.openings(missing))] == ["01_antiphon", "03_antiphon"]


def test_publishing_without_a_cover_and_past_a_failed_hour(tmp_path, monkeypatch):
    """The feed goes up last, without what the clean-up deleted or the Hour the source left out."""
    def entry(day, hour="laudes"):
        found = item(day, hour)
        ET.SubElement(found, "enclosure", url=f"https://audio.example/audio/podcast/{day}-{hour}.mp3")
        return found

    def episode(liturgy, day, hour, config, public):
        publish.citations(liturgy, hour)
        return entry(day, hour)

    sent = []
    monkeypatch.setattr(publish, "fetch", lambda _: {"memories": [{"parts": [{"title": "Sexta", "verses": []}]}]})
    monkeypatch.setattr(publish, "episode", episode)
    monkeypatch.setattr(publish, "current_feed", lambda *_: publish.feed([entry("2026-12-13"), entry("2026-12-14")], config))
    monkeypatch.setattr(r2, "names", lambda _: {"2026-12-14-laudes.mp3", "2026-12-14-laudes.json", "2026-12-13-laudes.mp3"})
    monkeypatch.setattr(r2, "push_file", lambda path, *_: sent.append(path.name))
    config = {**master.load_config(), "folder": tmp_path}  # so there is no cover
    failures = publish.run(["2026-12-15"], ["laudes", "sexta"], config, tmp_path, upload=True)
    assert len(failures) == 1 and "Invitatório" in failures[0]
    assert sent == ["2026-12-15-sexta.mp3", "2026-12-15-sexta.json", "feed.xml"]
    kept = publish.published_items((tmp_path / "audio/podcast/feed.xml").read_bytes())
    assert [i.findtext("guid") for i in kept] == ["oremus:2026-12-15:sexta", "oremus:2026-12-14:laudes"]

    # Deleted episodes leave the feed even on a day when nothing new is made.
    sent.clear()
    assert len(publish.run(["2026-12-15"], ["laudes"], config, tmp_path, upload=True)) == 1
    assert sent == ["feed.xml"]
    kept = publish.published_items((tmp_path / "audio/podcast/feed.xml").read_bytes())
    assert [i.findtext("guid") for i in kept] == ["oremus:2026-12-14:laudes"]

    # A feed whose settings changed goes up even when every Hour fails (here, without an owner); an unchanged one does not.
    for before, pushed in ((publish.feed([entry("2026-12-14")], {**config, "show": {**config["show"], "email": None}}), ["feed.xml"]),
                           (publish.feed([entry("2026-12-14")], config), [])):
        monkeypatch.setattr(publish, "current_feed", lambda *_, before=before: before)
        sent.clear()
        assert len(publish.run(["2026-12-15"], ["laudes"], config, tmp_path, upload=True)) == 1
        assert sent == pushed


def test_the_seasons_that_change_the_sounds():
    assert master.easter(2027) == master.date(2027, 3, 28)
    assert [master.season(d, h) for d, h in [
        ("2026-11-28", "laudes"), ("2026-11-28", "vesperas"), ("2026-12-24", "laudes"), ("2026-12-24", "vesperas"),
        ("2027-02-10", "laudes"), ("2027-03-25", "laudes"), ("2027-03-25", "vesperas"), ("2027-03-27", "completas"),
        ("2027-03-28", "laudes"), ("2026-11-02", "tercia")]] == [
        None, "advent", "advent", None, "lent", "lent", "triduum", "triduum", None, "dead"]


def test_each_hour_has_its_bell_and_only_laudes_and_vesperas_the_organ():
    config = master.load_config()
    ordinary = master.for_hour(config, "2027-01-20", "laudes")
    assert ordinary["bell"]["sound"].endswith("bell-laudes.mp3") and ordinary["intro"] == config["intro"]
    assert master.for_hour(config, "2027-01-20", "tercia")["intro"] == {}
    advent = master.for_hour(config, "2026-12-21", "laudes")
    assert advent["intro"] == advent["antiphon_note"] == {}  # the note under the antiphons is organ too
    assert ordinary["antiphon_note"] == config["antiphon_note"]
    assert master.for_hour(config, "2027-03-26", "laudes")["bell"]["sound"] is None  # Good Friday
    dead = master.for_hour(config, "2026-11-02", "laudes")
    assert dead["bell"]["sound"].endswith("bell-toll.mp3") and dead["bell"]["once"] and dead["outro"] == {}


def test_each_hour_is_published_at_its_time():
    config = master.load_config()
    show = config["show"]
    assert set(show["times"]) == set(publish.NAMES)
    assert [publish.format_datetime(publish.published_at(d, h, show)) for d, h in [
        ("2026-12-15", "completas"), ("2026-07-15", "completas"), ("2026-12-15", "leitura"), ("2026-12-15", "laudes")]] == [
        "Tue, 15 Dec 2026 21:00:06 +0000", "Wed, 15 Jul 2026 21:00:06 +0100",
        "Tue, 15 Dec 2026 06:01:00 +0000", "Tue, 15 Dec 2026 06:00:01 +0000"]  # Laudes published before Leitura
    # An episode published at midnight before the times changed is dated again.
    old = publish.published_items(publish.feed([item("2026-12-15", "completas")], config))[0]
    assert old.findtext("pubDate") == "Tue, 15 Dec 2026 21:00:06 +0000"
