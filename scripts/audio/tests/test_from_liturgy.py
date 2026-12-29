import io
import json
import subprocess
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import daily  # noqa: E402
import from_liturgy  # noqa: E402
import r2  # noqa: E402
from from_liturgy import DOXOLOGY, build, one_prayer, sections_from_html, verses  # noqa: E402

RED = '<span style="color: #ff0000;">{}</span>'.format

# Invented text in the feed's markup.
INVITATORY = (
    f"<h6>Dia</h6><p>{RED('V.')} Abri os lábios<br />{RED('R.')} E a boca louvará.</p>"
    f"<p>{RED('Ant. ')}Vinde.</p>"
    f"<p>{RED('<strong>Salmo 1</strong>')}<br />{RED('Título')}<br /><em>Epígrafe</em><br />(At 1, 1).</p>"
    "<p>um,<br />dois,<br />três.</p><p>quatro,<br />cinco,<br />seis.</p>"
    "<p>Glória ao Pai e ao Filho<br />e ao Espírito Santo,<br />como era no princípio.</p>"
    f"<p>&nbsp;</p><p>{RED('<b>OU – II</b>')}</p><p>outro,<br />salmo,<br />inteiro.</p>"
)
LAUDES = (
    f"<h3>{RED('Invocação inicial')}</h3><p>{RED('V.')} Vinde.</p>"
    f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Cedo.</p><p><strong>{RED('Salmo 2')}</strong></p><p>Linha *<br />outra.</p>"
    f"<h3>{RED('Preces')}</h3><p>Dizendo:<br /><em>Ouvi-nos.</em></p><p>Senhor,<br />{RED('—')} ajudai.</p>"
    f"<h3>{RED('Despedida')}</h3><p>{RED('Com sacerdote:')}<br />{RED('V.')} Ide.</p>"
    f"<p>{RED('Na recitação individual:')}<br />{RED('V.')} Abençoe.<br />{RED('R.')} Amen.</p>"
)


def day(date="2026-12-05"):
    parts = [{"title": t, "verses": [{"order": 1, "text": h}]} for t, h in (("Invitatório", INVITATORY), ("Laudes", LAUDES))]
    return {"masses": [{"date": date}], "memories": [{"parts": parts}]}


def test_invitatory_drops_titles_epigraphs_and_alternatives():
    assert sections_from_html(INVITATORY, "Invitatório") == [
        ("invitatory", "Abri os lábios.\nE a boca louvará."),
        ("antiphon", "Vinde."),
        ("psalm", "um,\ndois,\ntrês."),
        ("psalm", "quatro,\ncinco,\nseis."),
        ("doxology", "Glória ao Pai e ao Filho\ne ao Espírito Santo,\ncomo era no princípio."),
    ]


def test_laudes_skips_the_opening_and_keeps_the_individual_dismissal():
    sections = [s for s in build(day(), "2026-12-05")["sections"] if s["type"] != "doxology"]
    assert [s["id"] for s in sections[1:3]] == ["02_antiphon", "03_psalm_1"]
    start = next(i for i, s in enumerate(sections) if s["raw_text"] == "Cedo.")
    assert [(s["type"], s["raw_text"]) for s in sections[start:]] == [
        ("antiphon", "Cedo."),
        ("psalm", "Linha"),
        ("psalm", "outra."),
        ("preces", "Dizendo:\nOuvi-nos."),
        ("preces", "Senhor,\najudai."),
        ("preces", "Ouvi-nos."),
        ("dismissal", "Abençô-e.\nAmen."),
    ]


def test_a_pause_after_every_half_verse():
    html = f"<h3>{RED('Salmodia')}</h3><p>{RED('Salmo 1')}</p><p>Invoco, Senhor, *<br />quero.<br />Clamo: salvai-me, *<br />e cumprirei.</p>"
    parts = [{"title": t, "verses": [{"order": 1, "text": html}]} for t in ("Sexta",)]
    sections = build({"masses": [{"date": "2026-12-05"}], "memories": [{"parts": parts}]}, "2026-12-05", "sexta")["sections"]
    # the Gloria that now follows the psalm is not what this is about
    assert [(s["raw_text"], s.get("pause_after_ms")) for s in sections if s["type"] != "doxology"] == [
        ("Invoco, Senhor,", 400), ("quero.", 600), ("Clamo: salvai-me,", 400), ("e cumprirei.", 1500),
    ]


def test_wrong_day_is_refused():
    with pytest.raises(ValueError):
        build(day("2026-12-06"), "2026-12-05")


@pytest.mark.parametrize("stanza, expected", [
    ("a *\nb.\nc *\nd,", ["a *\nb.", "c *\nd,"]),
    ("a †\nb *\nc.\nd *\ne †\nf.", ["a †\nb *\nc.", "d *\ne †\nf."]),
    ("um,\ndois,\ntrês,\nquatro.\ncinco.", ["um,\ndois,", "três,\nquatro.\ncinco."]),
    # a half-verse wrapped over several lines stays whole
    ("A minha alma *\ne o meu espírito em Deus,\nmeu Salvador.\nPorque pôs os olhos\nna sua serva: *\nde hoje me\nchamarão.",
     ["A minha alma *\ne o meu espírito em Deus,\nmeu Salvador.", "Porque pôs os olhos\nna sua serva: *\nde hoje me\nchamarão."]),
    ("dos nossos pais, *\nrecordando a aliança\ne o juramento a Abraão,\nnosso pai, *\nesta graça:",
     ["dos nossos pais, *\nrecordando a aliança", "e o juramento a Abraão,\nnosso pai, *\nesta graça:"]),
])
def test_verses(stanza, expected):
    assert verses(stanza) == expected


SEXTA = (
    f"<h3>{RED('Hino')}</h3><p>{RED('I')}</p><p>primeiro.</p><p>{RED('II')}</p><p>outro hino.</p>"
    f"<h3>{RED('Salmodia')}</h3><p>{RED('Salmo 1')}</p><p>{RED('I')}</p><p>a de&shy;funtos *<br />b.</p><p>{RED('II')}</p><p>c *<br />d.</p>"
    f"<h3>{RED('Conclusão')}</h3><p>{RED('No fim:')}<br />{RED('V.')} Bendigamos<br />{RED('R.')} Graças.</p>"
)


def test_only_the_first_hymn_but_every_psalm_division():
    assert sections_from_html(SEXTA, "Sexta") == [
        ("hymn", "primeiro."), ("psalm", "a defuntos *\nb."), ("psalm", "c *\nd."), ("doxology", DOXOLOGY), ("conclusion", "Bendigamos.\nGraças."),
    ]


@pytest.mark.parametrize("title", ["Vésperas", "Vésperas I", "Vésperas II"])
def test_vespers_under_any_of_its_titles(title):
    data = day()
    data["memories"][0]["parts"] = [{"title": title, "verses": [{"order": 1, "text": SEXTA}]}]
    assert build(data, "2026-12-05", "vesperas")["hour"] == "vesperas"


def test_one_missing_hour_does_not_stop_the_others(monkeypatch, tmp_path):
    monkeypatch.setattr(daily, "fetch", lambda date: day(date))
    failures = daily.run("2026-12-05", ["sexta", "laudes"], dry_run=True, root=tmp_path)
    assert len(failures) == 1 and "Sexta" in failures[0]
    assert [p.name for p in (tmp_path / "data" / "liturgy").iterdir()] == ["2026-12-05-laudes.json"]
    assert not (tmp_path / "public").exists()


def test_psalm_marked_up_in_divs_and_capitalised_heading():
    html = (
        f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Cedo.</p><div>{RED('Salmo 3')}</div><div></div>"
        "<div>a *</div><div>b.</div><div></div><div>c *</div><div>d.</div><div></div>"
        f"<div>{RED('Ant.')} Cedo.</div>"
        f"<h3>{RED('Cântico Evangélico')}</h3><p>e *<br />f.</p>"
    )
    assert sections_from_html(html, "Vésperas") == [
        ("antiphon", "Cedo."), ("psalm", "a *\nb."), ("psalm", "c *\nd."),
        ("doxology", DOXOLOGY), ("antiphon", "Cedo."), ("canticle", "e *\nf."), ("doxology", DOXOLOGY),
    ]


def test_daily_run_writes_audio_and_manifest(monkeypatch, tmp_path):
    monkeypatch.setattr(daily, "fetch", lambda date: day(date))
    def tone(text, voice, targets):
        for target in targets:
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=0.2", str(target)], check=True)

    monkeypatch.setattr(daily, "render", tone)
    assert daily.run("2026-12-05", ["laudes"], dry_run=False, root=tmp_path) == []
    manifest = json.loads((tmp_path / "public" / "manifests" / "2026-12-05-laudes.json").read_text(encoding="utf-8"))
    assert all((tmp_path / "public" / t["audio_mp3"].lstrip("/")).is_file() for t in manifest["tracks"])
    joined = tmp_path / "public" / "audio" / "hours" / "2026-12-05-laudes.mp3"
    length = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(joined)],
                                  capture_output=True, text=True, check=True).stdout)
    expected = sum(0.2 + t["pause_after_ms"] / 1000 for t in manifest["tracks"])
    assert abs(length - expected) < 1 + 0.06 * len(manifest["tracks"])  # MP3 frames round each piece up
    # What the page follows: each piece ends where its pause begins, and none of the words are in the manifest.
    tracks = manifest["tracks"]
    assert abs(manifest["seconds"] - length) < 0.2 and tracks[0]["start"] == 0
    assert all(0.1 < t["end"] - t["start"] < 0.4 and t["letters"] > 0 for t in tracks)
    assert all(a["end"] < b["start"] for a, b in zip(tracks, tracks[1:]))
    assert "Senhor" not in json.dumps(manifest, ensure_ascii=False)


def test_fingerprint_is_the_one_the_app_computes():
    # src/lib/readAlong.test.ts expects the same of the same words.
    assert daily.fingerprint("Glória ao Pai (rubrica),\n1 só Deus!") == {"letters": 18, "sum": 23807586}


def test_epigraph_on_its_own_and_a_missing_closing_antiphon():
    html = (
        f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Um.</p><p>{RED('Salmo 1')}</p><p><em>Epígrafe</em><br />(S. Atanásio).</p><p><em>Outra</em> (Mt 1, 1).</p><p>a *<br />b.</p>"
        f"<p>{RED('Ant. 2')} Dois.</p><p>{RED('Salmo 2')}</p><p>c *<br />d.</p><p>{RED('Ant.')} Dois.</p>"
    )
    assert [t for _, t in sections_from_html(html, "Laudes")] == [
        "Um.", "a *\nb.", DOXOLOGY, "Dois.", "c *\nd.", DOXOLOGY, "Dois."]


def test_a_differing_bare_closing_antiphon_is_said_once():
    html = f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 2')} Um.</p><p>{RED('Salmo 1')}</p><p>a *<br />b.</p><p>{RED('Ant.')} Outro.</p>"
    assert [t for _, t in sections_from_html(html, "Laudes")] == ["Um.", "a *\nb.", DOXOLOGY, "Outro."]


@pytest.fixture
def bucket(monkeypatch):
    monkeypatch.setenv("R2_BUCKET", "audio")
    monkeypatch.setenv("R2_ACCOUNT_ID", "0" * 32)
    calls = []
    monkeypatch.setattr(r2, "_s3", lambda verb, source, destination, *options: calls.append((source, destination, options)))
    monkeypatch.setattr(daily, "fetch", lambda date: day(date))
    return calls


def test_bucket_is_read_before_and_written_even_after_a_failure(bucket, monkeypatch, tmp_path):
    def fails_second(text, voice, targets, done=[]):
        if done:
            raise OSError("429")
        done.append(text)
        for target in targets:
            target.write_bytes(b"x")

    monkeypatch.setattr(daily, "render", fails_second)
    failures = daily.run("2026-12-05", ["laudes"], dry_run=False, root=tmp_path)
    assert len(failures) == 1 and "429" in failures[0]
    sources = [source for source, _, _ in bucket]
    assert sources[0] == "s3://audio/audio/pt-pt"  # pulled first
    assert str(tmp_path / "public" / "audio" / "pt-pt") in sources[1:]  # then pushed
    assert any(source.endswith(".mp3") for source in sources)  # the piece that did succeed, at once
    assert not any("data" in source.split("/")[-2:] for source in sources)


def test_nothing_is_synthesized_if_the_bucket_cannot_be_read(bucket, monkeypatch, tmp_path):
    monkeypatch.setattr(r2, "_s3", lambda *a: (_ for _ in ()).throw(OSError("no bucket")))
    monkeypatch.setattr(daily, "render", lambda *a: pytest.fail("would pay twice"))
    assert len(daily.run("2026-12-05", ["laudes"], dry_run=False, root=tmp_path)) == 1


def test_dry_run_leaves_the_bucket_alone(bucket, tmp_path):
    assert daily.run("2026-12-05", ["laudes"], dry_run=True, root=tmp_path) == []
    assert bucket == []


def test_the_command_targets_r2_and_refuses_a_bad_account(monkeypatch, tmp_path):
    monkeypatch.setenv("R2_BUCKET", "audio")
    monkeypatch.setenv("R2_ACCOUNT_ID", "a" * 32)
    ran = []
    monkeypatch.setattr(r2.subprocess, "run", lambda command, **kw: ran.append(command) or subprocess.CompletedProcess(command, 0, ""))
    r2.pull(["abc", "abc"], tmp_path)
    assert ran[0][:4] == ["aws", "s3", "sync", "s3://audio/audio/pt-pt"]
    assert f"https://{'a' * 32}.r2.cloudflarestorage.com" in ran[0] and ran[0].count("abc.*") == 1
    monkeypatch.setenv("R2_ACCOUNT_ID", "evil.example/x")
    with pytest.raises(ValueError):
        r2.pull(["abc"], tmp_path)
    assert len(ran) == 1


def test_pauses_between_parts():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Um.</p><p>{RED('Salmo 1')}</p><p>a *<br />b.</p>"
            f"<p>Glória ao Pai e ao Filho *<br />como era no princípio.</p><p>{RED('Ant.')} Um.</p><h3>{RED('Preces')}</h3><p>Ouvi-nos.</p>"
            f"<h3>{RED('Oração dominical')}</h3><p>Pai nosso.</p><h3>{RED('Oração')}</h3><p>Fim.</p>")
    parts = [{"title": "Sexta", "verses": [{"order": 1, "text": html}]}]
    sections = build({"masses": [{"date": "2026-12-05"}], "memories": [{"parts": parts}]}, "2026-12-05", "sexta")["sections"]
    last = {s["id"][:2]: (s["type"], s["pause_after_ms"]) for s in sections}
    assert list(last.values()) == [("antiphon", 1500), ("psalm", 1500), ("doxology", 1800), ("antiphon", 2500),  # a second more after a psalm
                                   ("preces", 3500), ("our_father", 2500),  # and before the Our Father
                                   ("oremos", 1000), ("prayer", 700), ("amen", 2500)]


@pytest.mark.parametrize("blocks, pauses", [
    # The same words close one psalm and open the next: the second goes after the closing one, within the group.
    ([("antiphon", "X"), ("psalm", "a *\nb."), ("doxology", DOXOLOGY), ("antiphon", "X"), ("antiphon", "X"), ("psalm", "c *\nd.")],
     [1500, 1500, 1800, 2500, 1500, 2500]),
    # The closing antiphon is left out: the second goes after the doxology, not after the next opening antiphon.
    ([("antiphon", "X"), ("psalm", "a *\nb."), ("doxology", DOXOLOGY), ("antiphon", "Y"), ("psalm", "c *\nd.")],
     [1500, 1500, 2800, 1500, 2500]),
    # A closing antiphon in other words, with no psalm after it, still closes.
    ([("antiphon", "X"), ("psalm", "a *\nb."), ("doxology", DOXOLOGY), ("antiphon", "Z"), ("reading", "e.")],
     [1500, 1500, 1800, 2500, 2500]),
    # No doxology ("Não se diz Glória", or the Gloria in the last stanza): the closing antiphon follows the psalm.
    ([("antiphon", "X"), ("psalm", "a *\nb."), ("antiphon", "X"), ("antiphon", "Y"), ("psalm", "c *\nd.")],
     [1500, 2500, 2500, 1500, 2500]),
    # No doxology and no closing antiphon: the second goes after the psalm itself.
    ([("antiphon", "X"), ("psalm", "a *\nb."), ("antiphon", "Y"), ("psalm", "c *\nd.")],
     [1500, 3500, 1500, 2500]),
])
def test_the_second_after_a_psalm_goes_where_the_psalm_ends(blocks, pauses):
    sections = from_liturgy.number(blocks)
    # The pause after each block: the last piece of each group, and both antiphons of a merged one.
    ends = [s["pause_after_ms"] for s, after in zip(sections, [*sections[1:], None])
            if after is None or after["id"][:2] != s["id"][:2] or s["type"] == "antiphon"]
    assert ends == pauses


def test_each_piece_is_saved_at_once_and_only_the_finished_hour_after(bucket, monkeypatch, tmp_path):
    sent = []
    monkeypatch.setattr(r2, "_s3", lambda verb, source, destination, *options: sent.append((verb, destination, options)))

    def tone(text, voice, targets):
        # the earlier piece is already in the bucket before this one is made
        assert not made or sum(verb == "cp" for verb, _, _ in sent) == len(made)
        made.append(text)
        for target in targets:
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=0.1", str(target)], check=True)

    made: list = []
    monkeypatch.setattr(daily, "render", tone)
    assert daily.run("2026-12-05", ["laudes"], dry_run=False, root=tmp_path) == []
    assert [d for verb, d, _ in sent[-2:]] == [
        "s3://audio/audio/hours/2026-12-05-laudes.mp3", "s3://audio/manifests/2026-12-05-laudes.json"]
    uploads = [(verb, d, options) for verb, d, options in sent if d.startswith("s3://")]  # the rest are pulls
    assert all(("--size-only" in options) == (verb == "sync") for verb, _, options in uploads)
    assert all(d == "s3://audio/audio/pt-pt" for verb, d, _ in uploads if verb == "sync")


OLD, NEW = datetime(2026, 10, 1, tzinfo=timezone.utc), datetime(2026, 12, 4, tzinfo=timezone.utc)


def test_expired_keeps_recordings_until_the_bucket_is_nearly_full(monkeypatch):
    only_old, shared, unused, fresh = "a" * 16, "b" * 16, "c" * 16, "d" * 16
    objects = [(key, 10, modified) for key, modified in [
        ("audio/hours/2026-01-01-laudes.mp3", OLD), ("manifests/2026-01-01-laudes.json", OLD),
        ("audio/hours/2026-01-02-laudes.mp3", OLD), ("manifests/2026-01-02-laudes.json", OLD),
        ("audio/hours/2026-12-05-laudes.mp3", NEW),
        (f"audio/pt-pt/{only_old}.mp3", OLD), (f"audio/pt-pt/{shared}.mp3", OLD),
        (f"audio/pt-pt/{unused}.mp3", OLD), (f"audio/pt-pt/{fresh}.mp3", NEW),
        ("something-else/2020-01-01.mp3", OLD), ("audio/pt-pt/notes.txt", OLD),
    ]]
    manifests = {"manifests/2026-01-01-laudes.json": {only_old, shared}, "manifests/2026-01-02-laudes.json": {shared}}
    orphan = f"audio/pt-pt/{unused}.mp3"
    assert r2.expired(objects, manifests, date(2026, 12, 5)) == [orphan]
    monkeypatch.setattr(r2, "SIZE_LIMIT", 80)  # 110 held, 100 without the orphan
    assert r2.expired(objects, manifests, date(2026, 12, 5)) == [
        orphan, "audio/hours/2026-01-01-laudes.mp3", "manifests/2026-01-01-laudes.json", f"audio/pt-pt/{only_old}.mp3",
    ]
    monkeypatch.setattr(r2, "SIZE_LIMIT", 0)  # today's recording stays however full the bucket is
    assert "audio/hours/2026-12-05-laudes.mp3" not in r2.expired(objects, manifests, date(2026, 12, 5))
    assert all("pt-pt" not in key for key in r2.expired(objects, {}, date(2026, 12, 5)))


def test_expired_takes_the_versions_a_rosary_no_longer_plays():
    objects = [(key, 10, modified) for key, modified in [
        ("audio/beads/terco-gozosos-aaaaaaaaaaaa.mp3", OLD), ("audio/beads/terco-gozosos-bbbbbbbbbbbb.mp3", OLD),
        ("audio/beads/terco-gozosos-cccccccccccc.mp3", NEW), ("audio/beads/terco-gozosos.json", OLD),
        ("audio/beads/chagas-dddddddddddd.mp3", OLD),  # no timing file read for it: kept
    ]]
    playing = {"terco-gozosos": "terco-gozosos-bbbbbbbbbbbb.mp3"}
    # A version made in the last week stays, as a phone may still be fetching it.
    assert r2.expired(objects, {}, date(2026, 12, 5), playing) == ["audio/beads/terco-gozosos-aaaaaaaaaaaa.mp3"]
    assert r2.expired(objects, {}, date(2026, 12, 5)) == []


@pytest.mark.parametrize("manifest, deletes", [('{"tracks": [{"hash": "aaaaaaaaaaaaaaaa"}]}', 1), ("{broken", 0)])
def test_prune_deletes_nothing_when_a_manifest_is_unreadable(monkeypatch, manifest, deletes):
    monkeypatch.setenv("R2_BUCKET", "audio")
    deleted = []

    def aws(*arguments):
        if arguments[1] == "list-objects-v2":
            return json.dumps([["audio/pt-pt/" + "b" * 16 + ".mp3", 5, "2026-10-01T00:00:00.000Z"],
                               ["manifests/2026-12-05-laudes.json", 7, "2026-12-05T00:00:00+00:00"]])
        if arguments[1] == "sync" and arguments[2].endswith("/manifests"):
            (Path(arguments[3]) / "2026-12-05-laudes.json").write_text(manifest)
        if arguments[1] == "delete-objects":
            deleted.append(arguments)
        return ""

    monkeypatch.setattr(r2, "_aws", aws)
    if deletes:
        assert r2.prune(date(2026, 12, 5)) == (1, 7)
    else:
        with pytest.raises(ValueError):
            r2.prune(date(2026, 12, 5))
    assert len(deleted) == deletes


def test_a_missing_closing_antiphon_does_not_upset_the_gospel_canticle():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 3')} Três.</p><p>{RED('Salmo 1')}</p><p>a *<br />b.</p>"
            f"<h3>{RED('Cântico evangélico')}</h3><p>{RED('Ant.')} Bendito.</p><p>c *<br />d.</p><p>{RED('Ant.')} Bendito.</p>")
    assert [t for _, t in sections_from_html(html, "Laudes")] == [
        "Três.", "a *\nb.", DOXOLOGY, "Bendito.", "c *\nd.", DOXOLOGY, "Bendito."]


@pytest.mark.parametrize("body", [
    '{"errors": [{"message": "boom"}], "data": {"liturgyWithMemories": null}}', '{"data": null}', '{"data": {"liturgyWithMemories": null}}',
])
def test_a_feed_without_data_fails_that_day_only(monkeypatch, tmp_path, body):
    monkeypatch.setattr(from_liturgy.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(body.encode()))
    failures = daily.run("2026-12-05", ["laudes"], dry_run=True, root=tmp_path)
    assert len(failures) == 1 and "no liturgy" in failures[0]


def test_two_line_pointed_invitatory_verse_is_a_psalm():
    html = f"<p>{RED('V.')} Abri.<br />{RED('R.')} E louvará.</p><p>um *<br />dois.</p>"
    assert [k for k, _ in sections_from_html(html, "Invitatório")] == ["invitatory", "psalm", "doxology"]


def test_each_division_of_a_long_psalm_with_its_own_antiphon_gets_a_gloria():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Um.</p><p>{RED('Salmo 118')}</p><p>{RED('I')}</p><p>a *<br />b.</p>"
            f"<p>{RED('Ant.')} Um.</p><p>{RED('Ant. 2')} Dois.</p><p>{RED('II')}</p><p>c *<br />d.</p><p>{RED('Ant.')} Dois.</p>")
    assert [k for k, _ in sections_from_html(html, "Sexta")] == [
        "antiphon", "psalm", "doxology", "antiphon", "antiphon", "psalm", "doxology", "antiphon"]


def test_a_new_numbered_antiphon_with_the_same_text_opens_a_new_pair():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Um.</p><p>{RED('Salmo 1')}</p><p>a *<br />b.</p>"
            f"<p>{RED('Ant. 2')} Um.</p><p>{RED('Salmo 2')}</p><p>c *<br />d.</p><p>{RED('Ant.')} Um.</p>")
    assert [t for _, t in sections_from_html(html, "Laudes")] == [
        "Um.", "a *\nb.", DOXOLOGY, "Um.", "c *\nd.", DOXOLOGY, "Um."]


def test_joining_copies_the_speech_instead_of_encoding_it_again(monkeypatch, tmp_path):
    import join as joiner

    for name in ("a", "b"):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=0.3",
                        "-c:a", "libmp3lame", "-b:a", "128k", str(tmp_path / f"{name}.mp3")], check=True)
    manifest = {"tracks": [{"audio_mp3": f"/{n}.mp3", "pause_after_ms": 700} for n in ("a", "b")]}
    ran = []
    real = subprocess.run
    monkeypatch.setattr(joiner.subprocess, "run", lambda command, **kw: ran.append(command) or real(command, **kw))
    joiner.join(manifest, tmp_path / "out" / "joined.mp3", tmp_path)
    encoders = [c for c in ran if "libmp3lame" in c]
    assert len(encoders) == 1 and "anullsrc" in " ".join(encoders[0])  # only the one silence, used twice
    assert ran[-1][ran[-1].index("-c") + 1] == "copy"
    length = float(real(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                         str(tmp_path / "out" / "joined.mp3")], capture_output=True, text=True, check=True).stdout)
    assert 1.8 < length < 2.4


def test_join_works_from_a_relative_path_and_with_a_zero_pause(monkeypatch, tmp_path):
    import join as joiner

    for name in ("a", "b"):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=0.3",
                        "-c:a", "libmp3lame", "-b:a", "64k", str(tmp_path / f"{name}.mp3")], check=True)
    manifest = {"tracks": [{"audio_mp3": "/a.mp3", "pause_after_ms": 0}, {"audio_mp3": "/b.mp3", "pause_after_ms": 500}]}
    monkeypatch.chdir(tmp_path)  # so the output's folder, and the temporary one in it, are relative
    joiner.join(manifest, Path("out/joined.mp3"), tmp_path)
    length = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                   "out/joined.mp3"], capture_output=True, text=True, check=True).stdout)
    assert 1.0 < length < 1.4


def test_join_copes_with_an_apostrophe_in_the_path(tmp_path):
    import join as joiner

    folder = tmp_path / "O'Brien"
    folder.mkdir()
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=0.3",
                    "-c:a", "libmp3lame", "-b:a", "64k", str(folder / "a.mp3")], check=True)
    joiner.join({"tracks": [{"audio_mp3": "/a.mp3", "pause_after_ms": 500}]}, folder / "out" / "joined.mp3", folder)
    assert (folder / "out" / "joined.mp3").is_file()


def test_oremos_comes_once_before_the_closing_prayer_only():
    html = (f"<h3>{RED('Oração dominical')}</h3><p>Pai nosso.</p>"
            f"<h3>{RED('Oração')}</h3><p>Primeira.</p><p>Segunda.</p>"
            f"<h3>{RED('Despedida')}</h3><p>{RED('Na recitação individual:')}<br />{RED('V.')} Abençoe.</p>")
    assert sections_from_html(html, "Laudes") == [
        ("our_father", "Pai nosso."), ("oremos", "Oremos."), ("prayer", "Primeira."), ("amen", "Amen."), ("prayer", "Segunda."), ("amen", "Amen."),
        ("dismissal", "Abençoe."),
    ]


PRINTED = "Glória ao Pai e ao Filho *<br />e ao Espírito Santo,<br />como era no princípio *<br />agora e sempre. Amen."


def test_every_psalm_ends_with_the_gloria_before_its_antiphon():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 1')} Um.</p><p>{RED('Salmo 1')}</p><p>a *<br />b.</p>"
            f"<p>{RED('Salmo 2')}</p><p>c *<br />d.</p><p>{PRINTED}</p><p>{RED('Ant.')} Um.</p>")
    assert sections_from_html(html, "Laudes") == [
        ("antiphon", "Um."),
        ("psalm", "a *\nb."), ("doxology", DOXOLOGY),  # the first psalm had none printed
        ("psalm", "c *\nd."), ("doxology", PRINTED.replace("<br />", "\n")), ("antiphon", "Um."),
    ]


def test_a_stated_exception_is_kept_and_its_word_not_read():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 2')} Dois.</p><p>{RED('Cântico Dn 3')}</p><p>c *<br />d.</p>"
            f"<p>{RED('Não se diz')} Glória.</p><p>{RED('Ant.')} Dois.</p>"
            f"<p>{RED('Ant. 3')} Três.</p><p>{RED('Salmo 149')}</p><p>e *<br />f.</p><p>{RED('Ant.')} Três.</p>")
    assert sections_from_html(html, "Laudes") == [
        ("antiphon", "Dois."), ("psalm", "c *\nd."), ("antiphon", "Dois."),  # no Gloria
        ("antiphon", "Três."), ("psalm", "e *\nf."), ("doxology", DOXOLOGY), ("antiphon", "Três."),
    ]


def test_the_divisions_of_one_psalm_get_one_gloria_and_the_feeds_own_form_is_reused():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Salmo 33')}</p><p>{RED('I')}</p><p>a *<br />b.</p><p>{RED('II')}</p><p>c *<br />d.</p>"
            f"<p>{PRINTED}</p><p>{RED('Salmo 34')}</p><p>e *<br />f.</p>")
    assert sections_from_html(html, "Sexta") == [
        ("psalm", "a *\nb."), ("psalm", "c *\nd."), ("doxology", PRINTED.replace("<br />", "\n")),
        ("psalm", "e *\nf."), ("doxology", PRINTED.replace("<br />", "\n")),
    ]


def test_the_invitatory_psalm_gets_a_gloria_when_the_feed_omits_it():
    html = f"<p>{RED('V.')} Abri.<br />{RED('R.')} E louvará.</p><p>{RED('Ant.')} Vinde.</p><p>{RED('Salmo 94')}</p><p>a<br />b.</p>"
    assert sections_from_html(html, "Invitatório") == [
        ("invitatory", "Abri.\nE louvará."), ("antiphon", "Vinde."), ("psalm", "a\nb."), ("doxology", DOXOLOGY),
    ]


def test_a_rubric_before_a_canticle_is_no_psalm_and_a_gloria_inside_the_last_stanza_is_enough():
    html = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Ant. 3')} Três.</p>"
            "<p>No cântico seguinte, dizem-se todos os Aleluia.</p>"
            f"<p>{RED('Cântico Ap 19')}</p><p>Aleluia.<br />Glória ao Pai e ao Filho, *<br />como era no princípio.</p><p>{RED('Ant.')} Três.</p>")
    got = sections_from_html(html, "Vésperas")
    assert [k for k, _ in got].count("doxology") == 0
    assert got[-1] == ("antiphon", "Três.")


def test_the_gloria_the_hour_prints_is_used_for_the_psalms_that_lack_it():
    laudes = (f"<h3>{RED('Salmodia')}</h3><p>{RED('Salmo 1')}</p><p>a *<br />b.</p>"
              f"<p>{RED('Salmo 2')}</p><p>c *<br />d.</p><p>Glória ao Pai e ao Filho *<br />como era no princípio, agora e sempre.</p>")
    invitatory = f"<p>{RED('Salmo 94')}</p><p>x<br />y.</p>"
    parts = [{"title": t, "verses": [{"order": 1, "text": h}]} for t, h in (("Invitatório", invitatory), ("Laudes", laudes))]
    sections = build({"masses": [{"date": "2026-12-05"}], "memories": [{"parts": parts}]}, "2026-12-05")["sections"]
    groups: dict[str, str] = {}
    for s in sections:
        if s["type"] == "doxology":
            groups[s["id"].split("_")[0]] = groups.get(s["id"].split("_")[0], "") + " " + s["raw_text"]
    assert len(groups) == 3  # the two it lacked, and the one it printed
    assert all("agora e sempre." in text and "Amen." not in text for text in groups.values())  # all in the Hour's own form


def test_office_of_readings_has_no_invitatory_opens_with_its_invocation_and_keeps_both_readings_apart():
    office = (
        f"<h3>{RED('Invocação inicial')}</h3><p>{RED('V.')} Deus, vinde.</p>"
        f"<h3>{RED('Primeira leitura')}</h3><p>Do Livro de Isaías</p><p>Texto um.</p>"
        f"<h3>{RED('Segunda leitura')}</h3><p>Texto dois.</p>"
    )
    parts = [{"title": t, "verses": [{"order": 1, "text": h}]} for t, h in (("Invitatório", INVITATORY), ("Ofício de Leitura", office))]
    sections = build({"masses": [{"date": "2026-12-05"}], "memories": [{"parts": parts}]}, "2026-12-05", "leitura")["sections"]
    assert sections[0]["type"] == "invocation" and not any(s["type"] == "invitatory" for s in sections)
    readings = [s for s in sections if s["type"] in ("reading", "lesson")]
    assert [s["raw_text"] for s in readings] == ["Do Livro de Isaías", "Texto um.", "Texto dois."]
    assert [s["pause_after_ms"] for s in readings][1:] == [2500, 2500]


def test_a_long_paragraph_is_cut_at_sentence_ends():
    from from_liturgy import split_long, one_prayer
    text = " ".join(f"Frase número {i} do texto." for i in range(80))
    chunks = split_long(text)
    assert len(chunks) > 1 and all(len(c) < 700 for c in chunks) and " ".join(chunks) == text


def test_completas_leaves_out_the_marian_antiphons_which_the_season_chooses():
    html = (
        f"<h3>{RED('Oração')}</h3><p>Iluminai.</p><p>{RED('V.')} Boa noite.<br />{RED('R.')} Amen.</p>"
        f"<p>{RED('Antífonas à bem-aventurada virgem Maria')}</p><p>{RED('I')}<br />Salve, Rainha.</p><p>{RED('II')}<br />Santa Mãe.</p>"
    )
    texts = [t for _, t in sections_from_html(html, "Completas")]
    assert "Iluminai." in texts and not any("Salve" in t or "Santa Mãe" in t for t in texts)
    parts = [{"title": "Compl. dep. Vésp. II", "verses": [{"order": 1, "text": html}]}]
    assert build({"masses": [{"date": "2026-12-13"}], "memories": [{"parts": parts}]}, "2026-12-13", "completas")["sections"]


def test_every_closing_prayer_is_answered_amen():
    from from_liturgy import number, one_prayer
    html = f"<h3>{RED('Oração')}</h3><p>Iluminai. Por Cristo nosso Senhor.</p><p>{RED('V.')} Boa noite.<br />{RED('R.')} Amen.</p>"
    blocks = sections_from_html(html, "Completas")
    assert [k for k, _ in blocks] == ["oremos", "prayer", "amen", "prayer"]  # the second already ends with the printed response
    amen = [s for s in number(blocks) if s["type"] == "amen"]
    assert amen and number(blocks)[1]["pause_after_ms"] < 1000


def test_a_citation_is_never_cut_in_two():
    from from_liturgy import split_long, one_prayer
    text = " ".join(["Uma frase comprida do texto lido em voz alta."] * 13) + " Deus amou o mundo (cf. Jo 3, 16. 18) e deu-nos o Filho. " + " ".join(["Outra frase."] * 30)
    assert any("(cf. Jo 3, 16. 18)" in c for c in split_long(text))


def test_cuts_avoid_abbreviations_closing_quotes_and_a_lone_citation():
    from from_liturgy import split_long, one_prayer
    filler = " ".join(["Uma frase comprida do texto lido em voz alta."] * 12)
    for tail, whole in (
        (" Como ensina S. Paulo aos Romanos, a fé vem da escuta.", "S. Paulo"),
        (" Ele disse «Vinde» e continuou a ensinar a todos os que o ouviam.", "«Vinde» e"),
        (" Deus amou o mundo. (Jo 3, 16).", "mundo. (Jo 3, 16)."),
    ):
        assert any(whole in c for c in split_long(filler + tail)), tail


# Invented text in the Mass's markup: the three shapes the feed gives a psalm refrain, and a long attribution.
MASS = (
    "<p><b>Oração coleta</b><br />Não se lê.</p>"
    "<p><strong>LEITURA</strong> I Is 1, 1<br />«Título»</p><p><em>Comentário.</em></p>"
    "<p>Leitura da Primeira Epístola<br />aos Coríntios<br />Irmãos:<br />Texto.<br />Palavra do Senhor.</p>"
    "<p><strong>SALMO RESPONSORIAL</strong> Salmo 1<br />(R. 2)<br />Refrão: Um refrão<br />em duas linhas. Repete-se<br />"
    "Primeira estrofe. Refrão</p><p>Ouvi a segunda estrofe. Refrão</p><p>Ou Salmo 2</p><p>Outro salmo.</p>"
    "<p><strong>ALELUIA</strong> Jo 1<br />Refrão: Aleluia Repete-se<br />Ou: Outro refrão.<br />Repete-se</p>"
    "<p>O versículo. Refrão</p><p>Diz-se o Credo.</p>"
    "<p><strong>EVANGELHO</strong> – Forma longa Jo 1</p><p>Paixão</p>"
    "<p>N Evangelho de Nosso Senhor Jesus Cristo<br />N Disse:<br />J «Sou Eu».<br />Palavra da salvação.</p>"
    "<p><strong>EVANGELHO</strong> – Forma breve</p><p>Evangelho de Nosso Senhor<br />Breve.<br />Palavra da salvação.</p>"
    "<p>Oração sobre as oblatas</p>"
)


def test_mass_reads_the_readings_and_answers_each_stanza():
    parts = from_liturgy.mass_parts(MASS)
    assert list(parts) == ["leitura-i", "salmo", "evangelho"]
    assert sum(parts.values(), []) == [
        ("reading", "Leitura da Primeira Epístola aos Coríntios."),
        ("reading", "Irmãos:\nTexto."),
        ("reading", "Palavra do Senhor."),
        ("reading", "Graças a Deus."),
        ("antiphon", "Um refrão em duas linhas."),
        ("verse", "Primeira estrofe."),
        ("antiphon", "Um refrão em duas linhas."),
        ("verse", "Ouvi a segunda estrofe."),
        ("antiphon", "Um refrão em duas linhas."),
        ("antiphon", "Aleluia"),
        ("verse", "O versículo."),
        ("antiphon", "Aleluia"),
        ("reading", "Evangelho de Nosso Senhor Jesus Cristo."),
        ("reading", "Disse:\n«Sou Eu»."),
        ("reading", "Palavra da salvação."),
        ("reading", "Glória a Vós, Senhor."),
    ]


def test_mass_text_set_in_other_paragraphs():
    html = (
        "<p><strong>LEITURA I</strong></p><p>Leitura do Livro<br />Texto.<br />Palavra do Senhor.</p>"
        "<p><strong>SALMO RESPONSORIAL</strong> Salmo 1</p><p>Refrão: Resposta. Repete-se<br />Ou: Outra. Repete-se</p>"
        "<p>Estrofe. Refrão<br />Outra estrofe. Refrão</p>"
        "<p><strong>EVANGELHO</strong> Lc 1<br />«Título»<br />Evangelho de Nosso Senhor</p><p>Texto.<br />Palavra da salvação.</p>"
    )
    parts = from_liturgy.mass_parts(html)
    assert [text for part in ("salmo", "evangelho") for _, text in parts[part]] == [
        "Resposta.", "Estrofe.", "Resposta.", "Outra estrofe.", "Resposta.", "Evangelho de Nosso Senhor.", "Texto.", "Palavra da salvação.", "Glória a Vós, Senhor."]


def test_mass_refuses_a_text_it_cannot_follow():
    with pytest.raises(ValueError):
        from_liturgy.mass_parts("<p><strong>EVANGELHO</strong></p><p>Sem atribuição.</p>")
    with pytest.raises(ValueError):
        from_liturgy.mass_parts("<p><strong>LEITURA I</strong></p>")


def test_a_run_ending_on_saturday_also_records_sundays_mass(monkeypatch):
    calls = []
    monkeypatch.delenv("R2_BUCKET", raising=False)
    monkeypatch.setattr(daily, "run", lambda day, hours, dry_run: calls.append((day, hours)) or [])
    daily.main(["--date", "2026-12-19", "--hours", "missa"])
    assert calls == [("2026-12-19", ["missa"]), ("2026-12-20", ["missa"])]


def test_mass_makes_a_file_per_reading_and_they_are_pruned():
    masses = {"masses": [{"date": "2026-12-05", "title": "Sábado", "text": MASS}]}
    names = [f"audio/hours/{d['date']}-{d['hour']}.mp3" for d in from_liturgy.recordings(masses, "2026-12-05", "missa")]
    assert names[0] == "audio/hours/2026-12-05-missa-leitura-i.mp3"
    assert len(names) == 3 and all(r2.DATED.fullmatch(name) for name in names)


def test_every_mass_of_the_day_is_recorded_under_its_number():
    two = f"<h1>Missa matutina</h1>{MASS}<h1><b>MISSA DA VIGÍLIA</b></h1>{MASS}"
    day = {"masses": [{"date": "2026-12-24", "title": "24 de dezembro", "text": two}, {"date": "2026-12-24", "title": "Outra", "text": MASS}]}
    names = [d["hour"] for d in from_liturgy.recordings(day, "2026-12-24", "missa")]
    assert names == [f"{mass}-{part}" for mass in ("missa", "missa-2", "missa-3") for part in ("leitura-i", "salmo", "evangelho")]
    assert all(r2.DATED.fullmatch(f"audio/hours/2026-12-24-{name}.mp3") for name in names)


def test_a_mass_that_cannot_be_read_costs_the_others_nothing():
    texts = [MASS, "<p><strong>LEITURA I</strong></p>", MASS]
    made = []
    with pytest.raises(ValueError, match="Mass 2"):
        for data in from_liturgy.recordings({"masses": [{"date": "2026-12-25", "title": "", "text": t} for t in texts]}, "2026-12-25", "missa"):
            made.append(data["hour"])
    assert len(made) == 6 and made[-1] == "missa-3-evangelho"


def test_christmas_is_recorded_on_its_eve(monkeypatch):
    calls = []
    monkeypatch.delenv("R2_BUCKET", raising=False)
    monkeypatch.setattr(daily, "run", lambda day, hours, dry_run: calls.append(day) or [])
    daily.main(["--date", "2026-12-24", "--hours", "missa"])
    assert calls == ["2026-12-24", "2026-12-25"]


def test_the_voice_is_told_how_to_say_abencoe():
    said = from_liturgy.number([("dismissal", "O Senhor nos abençoe.\nAbençoe."), ("text", "Ele abençoou.")])
    assert [s["raw_text"] for s in said] == ["O Senhor nos abençô-e.\nAbençô-e.", "Ele abençoou."]


@pytest.mark.parametrize("sequence", ["SEQUÊNCIA", "Sequência (facultativa)", "SEQUENCIA"])
def test_mass_title_case_readings_and_every_form_of_sequence(sequence):
    reading = "<p>Leitura {} Rm 1</p><p>Leitura do Livro {}<br />Texto.<br />Palavra do Senhor.</p>"
    html = (
        reading.format("I", "um") + "<p>SALMO RESPONSORIAL Salmo 1</p><p>Refrão: Resposta. Repete-se</p><p>Estrofe.</p>"
        + f"<p><em>{sequence}</em></p><p>Hino que não se lê.</p>" + reading.format("II", "dois")
        + "<p>EVANGELHO</p><p>Evangelho de Nosso Senhor<br />Texto.<br />Palavra da salvação.</p>"
    )
    parts = from_liturgy.mass_parts(html)
    assert list(parts) == ["leitura-i", "salmo", "leitura-ii", "evangelho"]
    assert parts["leitura-ii"][0] == ("reading", "Leitura do Livro dois.")
    assert not any("Hino" in text for blocks in parts.values() for _, text in blocks)


def test_mass_leaves_out_the_procession_gospel_before_the_first_reading():
    gospel = "<p>EVANGELHO</p><p>Evangelho de Nosso Senhor<br />{}.<br />Palavra da salvação.</p>"
    html = (gospel.format("Procissão") + "<p>LEITURA I</p><p>Leitura do Livro<br />Texto.<br />Palavra do Senhor.</p>"
            + gospel.format("Paixão"))
    parts = from_liturgy.mass_parts(html)
    assert list(parts) == ["leitura-i", "evangelho"]
    assert ("reading", "Paixão.") in parts["evangelho"]


@pytest.mark.parametrize("response, dash", [
    ("<em>Ouvi-nos.</em>", RED("—")), ("<i>Ouvi-nos.</i>", RED("—")), ("<em>Ouvi-nos.</em>", RED("–")), ("<em>Ouvi-nos.</em>", "—"),
])
def test_the_response_follows_each_intention_however_it_is_marked(response, dash):
    html = f"<h3>{RED('Preces')}</h3><p>Oremos:<br />{response}</p><p>Pela Igreja,<br />{dash} guardai-a.</p><p>Pelos doentes,<br />{dash} curai-os.</p>"
    said = [t for _, t in sections_from_html(html, "Laudes")]
    assert len(said) == 5 and said[2] == said[4] == "Ouvi-nos."
    # Some days print it after each intention: then it is not said again.
    printed = html.replace("guardai-a.", f"guardai-a.<br />{response}").replace("curai-os.", f"curai-os.<br />{response}")
    assert "".join(t for _, t in sections_from_html(printed, "Laudes")).count("Ouvi-nos.") == 3


def test_an_invitatory_antiphon_without_its_label():
    html = (f"<p>{RED('V.')} Abri.<br />{RED('R.')} E a minha boca.</p><p>Vinde, adoremos.</p><p>{RED('Salmo 94 (95)')}</p>"
            "<p>Vinde, exultemos,<br />aclamemos.</p><p>Vinde, adoremos.</p>")
    assert sections_from_html(html, "Invitatório")[1:] == [
        ("antiphon", "Vinde, adoremos."), ("psalm", "Vinde, exultemos,\naclamemos."), ("doxology", DOXOLOGY), ("antiphon", "Vinde, adoremos.")]


def test_psalms_after_the_hymn_without_their_heading():
    """Neither read as the hymn, nor their divisions left out as if they were other hymns."""
    html = (f"<h3>{RED('Hino')}</h3><p>Luz.</p><p>{RED('Ant. 1')} Um.</p><p>{RED('Salmo 17')}</p><p>a *<br />b.</p><p>{RED('Ant.')} Um.</p>"
            f"<p>{RED('Ant. 2')} Dois.</p><p>{RED('II')}</p><p>c *<br />d.</p><p>{RED('Ant.')} Dois.</p>")
    assert [k for k, _ in sections_from_html(html, "Ofício de Leitura")] == ["hymn", *["antiphon", "psalm", "doxology", "antiphon"] * 2]


def test_one_prayer_keeps_only_the_prayer_of_the_day():
    html = ('<h3><span>Oração</span></h3><p>Primeira.</p><p><span>Nas solenidades que não coincidem com o domingo:'
            '<br /> </span>Visitai.</p>')
    assert one_prayer(html, True) == '<h3><span>Oração</span></h3><p>Primeira.</p>'
    assert one_prayer(html, False) == '<h3><span>Oração</span></h3><p>Visitai.</p>'
