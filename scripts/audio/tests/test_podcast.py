import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import from_liturgy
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


def test_the_episode_is_named_for_the_day_the_hour_belongs_to():
    def part(title, heading):
        return {"title": title, "verses": [{"order": 1, "text": f"<h6>{heading}</h6>"}]}

    liturgy = {"memories": [{"parts": [
        part("Laudes", "Sábado, 2.º dia dentro da Oitava do Natal – Semana IV do Saltério – Santo Estêvão (Festa)"),
        part("Sexta", "Sexta-feira, 2.º dia dentro da Oitava do Natal"),
        part("Vésperas I", "Domingo da Semana I do Advento (Ano B) – Semana I do Saltério – Vol. I da LH")]}]}
    saturday = "Sábado, 2.º dia dentro da Oitava do Natal – Santo Estêvão (Festa)"
    assert publish.day_name(liturgy, "2026-12-26", "sexta") == saturday
    for hour in ("vesperas", "completas"):
        assert publish.day_name(liturgy, "2026-12-26", hour) == "Domingo da Semana I do Advento (Ano B)"
    sunday = {"memories": [{"parts": [part("Laudes", "Domingo I do Advento — Semana I do Saltério")]}]}
    assert publish.day_name(sunday, "2026-11-29", "laudes") == "Domingo I do Advento"
    volume = {"memories": [{"parts": [{"title": "Laudes", "verses": [{"order": 1, "text":
        "<h6>Vol. III da Liturgia das Horas</h6><h6>Segunda-feira da Semana XII do Tempo Comum – Semana IV Saltério</h6>"}]}]}]}
    assert publish.day_name(volume, "2026-06-22", "laudes") == "Segunda-feira da Semana XII do Tempo Comum"
    both = {"memories": [{"parts": [part("Vésperas", "Sábado"), part("Vésperas I", "Domingo V"), part("Compl. dep. Vésp. I", "")]}]}
    assert publish.day_name(both, "2026-02-07", "vesperas") == "Sábado"
    for hour in ("vesperas-i", "completas"):
        assert publish.day_name(both, "2026-02-07", hour) == "Domingo V"
    blank = {"memories": [{"parts": [part("Laudes", "&nbsp;")]}]}
    assert publish.day_name(blank, "2026-12-23", "laudes") == "Quarta-feira, 23 de dezembro de 2026"
    assert publish.day_name({"memories": [{"parts": []}]}, "2026-12-23", "noa") == "Quarta-feira, 23 de dezembro de 2026"


def test_the_episode_says_which_vespers_and_compline():
    def named(*parts, hour):
        return publish.hour_name({"memories": [{"parts": [{"title": t} for t in parts]}]}, hour)

    assert named("Vésperas", hour="vesperas") == "Vésperas"
    assert named("Vésperas I", hour="vesperas") == "Vésperas I"
    assert named("Vésperas II", hour="vesperas") == "Vésperas II"
    assert named("Completas", hour="completas") == "Completas"
    assert named("Compl. dep. Vésp. I", hour="completas") == "Completas depois de Vésperas I"
    assert named("Compl. dep. Vésp. II", hour="completas") == "Completas depois de Vésperas II"


def test_both_vespers_are_offered_where_the_day_has_two(tmp_path, monkeypatch):
    def day(*titles):
        return {"memories": [{"parts": [{"title": t, "verses": []} for t in titles]}]}

    assert from_liturgy.recordings(day("Vésperas I"), "2026-12-19", "vesperas-i") == []
    assert publish.two_vespers(day("Vésperas", "Vésperas I")) and not publish.two_vespers(day("Vésperas I"))
    made = []
    monkeypatch.setattr(publish, "fetch", lambda _: day("Vésperas", "Vésperas I"))
    monkeypatch.setattr(publish, "current_feed", lambda *_: None)
    monkeypatch.setattr(publish, "episode", lambda liturgy, d, hour, *_: made.append(hour) or (_ for _ in ()).throw(ValueError()))
    publish.run(["2026-02-07"], ["vesperas", "completas"], master.load_config(), tmp_path, False)
    assert made == ["vesperas", "vesperas-i", "completas"]
    for asked in (["vesperas-i"], ["vesperas", "vesperas-i"]):
        made.clear()
        publish.run(["2026-02-07"], asked, master.load_config(), tmp_path, False)
        assert made == asked
    monkeypatch.setattr(publish, "fetch", lambda _: {"memories": []})
    assert len(publish.run(["2026-02-07"], ["vesperas", "completas"], master.load_config(), tmp_path, False)) == 2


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
            sound(tmp_path / f"assets/{name}-laudes.mp3", "sine=f=200:d=20")
        sound(tmp_path / "assets/bell-laudes.mp3", "sine=f=900:d=2")
        sound(tmp_path / "assets/ambience.flac", "sine=f=150:d=2")
        for name in ("cover", *(f"cover-{hour}" for hour in publish.NAMES)):
            sound(tmp_path / f"assets/{name}.jpg", "color=c=red:s=1400x1400", "-frames:v", "1")
    day = {"masses": [{"date": "2026-12-15", "title": "Terça-feira (15 de dezembro)"}],
           "memories": [{"parts": [{"title": t, "verses": []} for t in ("Invitatório", "Laudes")]}]}
    monkeypatch.setattr(publish, "fetch", lambda _: day)
    monkeypatch.setattr(master, "season", lambda *_: None)  # 15 December is in Advent, which would leave the organ out
    monkeypatch.setattr(publish, "download", lambda url: pytest.fail("nothing should be downloaded"))
    (public / "audio/podcast").mkdir()
    before = master.load_config()
    before["show"]["covers"] = {}
    (public / "audio/podcast/feed.xml").write_bytes(publish.feed([item("2026-12-14")], before))
    config = master.load_config(tmp_path / "config.yaml")
    assert publish.run(["2026-12-15"], ["laudes"], config, public, upload=False) == []
    assert ('is not there' in capsys.readouterr().err) != with_sounds

    items = publish.published_items((public / "audio/podcast/feed.xml").read_bytes())
    assert [i.findtext("guid") for i in items] == ["oremus:2026-12-15:laudes", "oremus:2026-12-14:laudes"]
    description = items[0].findtext("description")
    assert "<p>Terça-feira</p><p>Nesta Hora:</p><ul><li>Benedictus (Lc 1, 68-79)</li></ul>" in description
    assert description.endswith('<a href="https://oremus.pt/#/liturgia-horas?hora=laudes">https://oremus.pt/#/liturgia-horas?hora=laudes</a></p>'
                                "<p>Voz gerada por inteligência artificial.</p>")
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
    # Each episode names its Hour's, those already in the feed included.
    images = [i.find(f"{{{publish.ITUNES}}}image") for i in items]
    assert [i is not None and i.get("href").endswith("/audio/podcast/cover-laudes.jpg") for i in images] == [with_sounds] * 2
    assert (public / "audio/podcast/cover-laudes.jpg").is_file() == with_sounds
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
    master.design(tmp_path / "speech.mp3", tmp_path / "mix.wav", [], config)
    voice, echo = (float(master.measure(tmp_path / "mix.wav", config["master"], f"atrim={a}:{b}")["input_i"])
                   for a, b in ((0.1, 0.7), (1.1, 1.7)))
    assert voice - echo == pytest.approx(20, abs=1)


def test_the_ambience_fills_the_pauses(tmp_path):
    sound(tmp_path / "speech.mp3", "aevalsrc='0.3*sin(2*PI*440*t)*lt(t,2)':d=12:s=44100", "-ac", "1", "-b:a", "64k")
    sound(tmp_path / "room.wav", "sine=f=440:d=1")  # shorter than needed, so it has to repeat
    config = {**master.load_config(), "folder": tmp_path, "intro": {}, "outro": {}, "chapel": {},
              "ambience": {"sound": "room.wav", "level_db": -32}}
    master.design(tmp_path / "speech.mp3", tmp_path / "mix.wav", [], config)
    voice, pause = (float(master.measure(tmp_path / "mix.wav", config["master"], f"atrim={a}:{b}")["input_i"])
                          for a, b in ((0.5, 1.8), (3, 5)))
    assert voice - pause == pytest.approx(32, abs=1.5)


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
        ("2027-03-28", "laudes"), ("2026-11-02", "sexta")]] == [
        None, "advent", "advent", None, "lent", "lent", "triduum", "triduum", None, "dead"]


def test_each_liturgical_year_is_a_season_of_the_podcast():
    config = master.load_config()

    def seasons(day, hour):
        first = publish.feed([item(day, hour)], config)
        assert publish.feed(publish.published_items(first), config) == first  # once, however often the feed is made
        return [s.text for s in publish.published_items(first)[0].findall(f"{{{publish.ITUNES}}}season")]

    assert [seasons(d, h) for d, h in [
        ("2026-11-28", "laudes"), ("2026-11-28", "vesperas"), ("2026-11-29", "laudes"), ("2026-12-31", "completas"),
        ("2027-11-27", "sexta"), ("2027-11-27", "completas"), ("2027-11-28", "leitura")]] == [
        [], ["1"], ["1"], ["1"], ["1"], ["2"], ["2"]]


def test_each_hour_has_its_bell_and_only_laudes_and_vesperas_the_organ():
    config = master.load_config()
    ordinary = master.for_hour(config, "2027-01-20", "laudes")
    assert ordinary["bell"]["sound"].endswith("bell-laudes.mp3") and ordinary["intro"]["bed"].endswith("intro-laudes.mp3")
    assert master.for_hour(config, "2027-01-20", "sexta")["intro"]["bed"] is None
    assert master.for_hour(config, "2026-12-21", "laudes")["intro"]["bed"] is None  # Advent
    assert master.for_hour(config, "2027-03-26", "laudes")["bell"]["sound"] is None  # Good Friday
    dead = master.for_hour(config, "2026-11-02", "laudes")
    assert dead["bell"]["sound"].endswith("bell-toll.mp3") and dead["bell"]["once"] and dead["outro"]["bed"] is None


def test_each_hour_is_published_at_its_time():
    config = master.load_config()
    show = config["show"]
    assert set(show["times"]) == set(publish.NAMES)
    assert [publish.format_datetime(publish.published_at(d, h, show)) for d, h in [
        ("2026-12-15", "completas"), ("2026-07-15", "completas"), ("2026-12-15", "leitura"), ("2026-12-15", "laudes")]] == [
        "Tue, 15 Dec 2026 21:00:04 +0000", "Wed, 15 Jul 2026 21:00:04 +0100",
        "Tue, 15 Dec 2026 06:01:00 +0000", "Tue, 15 Dec 2026 06:00:01 +0000"]  # Laudes published before Leitura
    # An episode published at midnight before the times changed is dated again.
    old = publish.published_items(publish.feed([item("2026-12-15", "completas")], config))[0]
    assert old.findtext("pubDate") == "Tue, 15 Dec 2026 21:00:04 +0000"


def test_the_first_vespers_sounds_and_is_dated_like_vespers():
    config = master.load_config()
    first, own = (master.for_hour(config, "2027-02-01", hour) for hour in ("vesperas-i", "vesperas"))
    assert (first["bell"], first["intro"], first["outro"]) == (own["bell"], own["intro"], own["outro"])
    [kept] = publish.published_items(publish.feed([item("2027-02-01", "vesperas-i")], config))
    assert kept.findtext("pubDate").startswith("Mon, 01 Feb 2027 18:00")


def test_the_first_vespers_link_opens_the_first_vespers(monkeypatch):
    monkeypatch.setattr(publish, "citations", lambda *_: [])
    day = {"masses": [{"date": "2027-02-01", "title": "x"}], "memories": [{"parts": []}]}
    assert "?hora=vesperas-i\n" in publish.notes(day, "2027-02-01", "vesperas-i", "https://oremus.pt")


def test_the_first_vespers_becomes_an_episode_of_its_own(tmp_path, monkeypatch):
    def mastered(day, hour, config, public):
        audio = tmp_path / f"{day}-{hour}.mp3"
        audio.write_bytes(b"mp3")
        return audio, [{"title": "Hino", "start": 0, "end": 1}]

    monkeypatch.setattr(publish, "master_hour", mastered)
    monkeypatch.setattr(publish, "tag", lambda source, output, *_: output.write_bytes(source.read_bytes()))
    parts = [{"title": title, "verses": [{"order": 1, "text": f"<h6>{heading}</h6>"}]}
             for title, heading in (("Vésperas", "Sábado"), ("Vésperas I", "Domingo V"))]
    monkeypatch.setattr(publish, "citations", lambda *_: [])
    day = {"masses": [{"date": "2026-02-07", "title": "x"}], "memories": [{"parts": parts}]}
    built = publish.episode(day, "2026-02-07", "vesperas-i", master.load_config(), tmp_path)
    assert built.findtext("title") == "Vésperas I – Domingo V"
    assert built.findtext("guid") == "oremus:2026-02-07:vesperas-i"
    assert "?hora=vesperas-i\n" in built.findtext("description")


def test_the_feed_keeps_only_the_hora_intermedia_of_the_little_hours():
    def old(hour, name):
        item = ET.Element("item")
        for tag, text in (("guid", f"oremus:2026-12-15:{hour}"), ("pubDate", ""), ("title", f"{name} – Dia"),
                          ("description", f"{name} – terça\nSexta-feira")):
            ET.SubElement(item, tag).text = text
        return item

    items = [old("tercia", "Tércia"), old("sexta", "Sexta"), old("noa", "Noa")]
    kept = publish.published_items(publish.feed(items, master.load_config()))
    assert [(i.findtext("title"), i.findtext("description")) for i in kept] == [
        ("Hora Intermédia – Dia", "<p>Hora Intermédia – terça</p><p>Sexta-feira</p>")]


def test_descriptions_are_html_once_however_often_the_feed_is_made():
    old = item("2026-12-15")
    ET.SubElement(old, "description").text = "Laudes & <a>\n\nNesta Hora:\nSalmo 1"
    config = master.load_config()
    first = publish.feed([old], config)
    assert publish.published_items(first)[0].findtext("description") == (
        "<p>Laudes &amp; &lt;a&gt;</p><p>Nesta Hora:</p><ul><li>Salmo 1</li></ul>")
    assert publish.feed(publish.published_items(first), config) == first


@pytest.mark.parametrize("before, after", [("", ""), ("", "."), ("(", ")."), ("[", "]."), ("“", "”…"), ("&quot;", "&quot;."), ("«", "»,"), ("&lt;", "&gt;")])
def test_a_link_leaves_out_what_surrounds_it(before, after):
    url = "https://oremus.pt/#/x?a=1&amp;b=2"
    assert publish.as_html(publish.html.unescape(f"Abra {before}{url}{after}")) == f'<p>Abra {before}<a href="{url}">{url}</a>{after}</p>'
