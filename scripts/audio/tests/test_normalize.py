import http.client
import io
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import synthesizer  # noqa: E402
from generate_audio import generate, main  # noqa: E402
from normalize import DOXOLOGY, content_hash, normalize_pt_liturgy, split_into_breath_chunks  # noqa: E402

HOUR = {
    "date": "2026-12-05",
    "hour": "laudes",
    "sections": [
        {"id": "v1", "type": "versicle", "voice": "cantor",
         "raw_text": "℣. Abri, Senhor, os meus lábios. ℟. E a minha boca anunciará o vosso louvor."},
        {"id": "s1", "type": "psalm", "raw_text": "Vinde, * aclamemos. Glória ao Pai..."},
    ],
}


@pytest.mark.parametrize("raw, expected", [
    (HOUR["sections"][0]["raw_text"], "Abri, Senhor, os meus lábios. E a minha boca anunciará o vosso louvor."),
    ("V. Abri os meus lábios. R. E a minha boca.", "Abri os meus lábios. E a minha boca."),
    ("A bula de S. Pio V. No tempo de Henrique V. Depois", "A bula de S. Pio V. No tempo de Henrique V. Depois"),
    ("louvai a Deus R. E cumpriram\nV. O Senhor é bom.", "louvai a Deus E cumpriram O Senhor é bom."),
    ("Ant. Vinde, adoremos.", "Vinde, adoremos."),
    ("Ant. 2 Louvai † o Senhor ‡", "Louvai o Senhor"),
    ("Sl 94 (95)\nVinde", "Vinde"),
    ("no Senhor, * aclamemos", "no Senhor... aclamemos"),
    ("Quem é? * Sou eu", "Quem é?... Sou eu"),
    ("Glória ao Pai...", DOXOLOGY),
    ("Glória ao Pai…", DOXOLOGY),
    ("Refugio-me no refúgio; refugio.", "Refugío-me no refúgio; refugío."),
    ("[De pé] Rezemos (T. P. Aleluia).\n\n  Ámen", "Rezemos. Ámen"),
    ("Diz-nos:  salvai-me à, á â ã ç é ê í ó ô õ ú", "Diz-nos: salvai-me à, á â ã ç é ê í ó ô õ ú"),
])
def test_normalize(raw, expected):
    assert normalize_pt_liturgy(raw) == expected


@pytest.mark.parametrize("text", [
    "Louvai o Senhor. " * 40,
    "louvai o Senhor, " * 40,
    "louvai " * 100,
])
def test_chunks_stay_under_limit_and_lose_nothing(text):
    chunks = split_into_breath_chunks(text)
    assert max(map(len, chunks)) <= 200
    assert " ".join(chunks).split() == text.split()


def test_hash_is_deterministic_and_per_voice():
    assert content_hash("cantor", "Ámen.") == content_hash("cantor", "Ámen.")
    assert content_hash("cantor", "Ámen.") != content_hash("assembly", "Ámen.")
    assert content_hash("cantor", "Ámen.") == "b91f4ffeb84fa6a6"  # pinned: a new key re-synthesizes everything


def fake_render(text, voice, targets):
    for target in targets:
        target.write_bytes(b"x")


def test_second_run_synthesizes_nothing(tmp_path):
    first, count = generate(HOUR, fake_render, tmp_path)
    assert count == 2
    second, count = generate(HOUR, lambda *_: pytest.fail("cache miss"), tmp_path)
    assert count == 0 and second == first
    assert [t["pause_after_ms"] for t in first["tracks"]] == [800, 1500]


def test_half_written_cache_is_regenerated(tmp_path):
    manifest, _ = generate(HOUR, fake_render, tmp_path)
    (tmp_path / f"{manifest['tracks'][0]['hash']}.mp3").unlink()
    assert generate(HOUR, fake_render, tmp_path)[1] == 1


def test_request_and_encoding(tmp_path, monkeypatch):
    monkeypatch.setenv("FISH_API_KEY", "test-key")
    monkeypatch.setenv("FISH_VOICE_ID", "abc123")
    monkeypatch.delenv("FISH_MODEL", raising=False)
    sent = []

    def fake_urlopen(request, timeout):
        sent.append(request)
        return io.BytesIO(b"\x00\x00" * 24000)

    monkeypatch.setattr(synthesizer.urllib.request, "urlopen", fake_urlopen)
    manifest, count = generate(HOUR, synthesizer.render, tmp_path)
    assert count == len(sent) == 2
    assert sent[0].full_url == "https://api.fish.audio/v1/tts"
    assert sent[0].get_header("Authorization") == "Bearer test-key"
    assert sent[0].get_header("Model") == "s3-pro"
    body = json.loads(sent[0].data)
    assert (body["reference_id"], body["format"]) == ("abc123", "mp3")
    assert (body["prosody"]["speed"], body["mp3_bitrate"]) == (1.0, 64)
    assert set(body) == {"text", "reference_id", "format", "mp3_bitrate", "prosody"}  # the rest is fish.audio's default
    assert sorted(p.suffix for p in tmp_path.iterdir()) == [".mp3", ".mp3"]
    assert [p.read_bytes() for p in tmp_path.iterdir()] == [b"\x00\x00" * 24000] * 2  # stored exactly as received
    monkeypatch.setenv("FISH_VOICE_ID", "other456")
    assert generate(HOUR, synthesizer.render, tmp_path)[1] == 2  # a new voice is not a cache hit


@pytest.mark.parametrize("name, value", [("FISH_API_KEY", ""), ("FISH_VOICE_ID", "../x"), ("FISH_MODEL", "s3-pro-fre")])
def test_missing_or_bad_settings_send_nothing(name, value, tmp_path, monkeypatch):
    monkeypatch.setenv("FISH_API_KEY", "test-key")
    monkeypatch.setenv("FISH_VOICE_ID", "abc123")
    monkeypatch.setenv(name, value)
    monkeypatch.setattr(synthesizer.urllib.request, "urlopen", lambda *a, **k: pytest.fail("sent"))
    with pytest.raises(ValueError):
        generate(HOUR, synthesizer.render, tmp_path)


def test_dry_run_prints_manifest_without_writing(tmp_path, capsys):
    source = tmp_path / "hour.json"
    source.write_text(json.dumps(HOUR), encoding="utf-8")
    assert main(["--input", str(source), "--dry-run"]) == 0
    assert len(json.loads(capsys.readouterr().out)["tracks"]) == 2
    assert list(tmp_path.iterdir()) == [source]


@pytest.mark.parametrize("bad", [
    [], {}, {**HOUR, "date": "today"}, {**HOUR, "sections": []},
    {**HOUR, "sections": [HOUR["sections"][0]] * 2},
    {**HOUR, "sections": [{**HOUR["sections"][0], "voice": "../x"}]},
])
def test_invalid_input_is_rejected(bad, tmp_path):
    with pytest.raises(ValueError):
        generate(bad, fake_render, tmp_path)


def answers(monkeypatch, *outcomes):
    """Make urlopen yield these in turn: an HTTP status, an exception, or bytes."""
    left, waits = list(outcomes), []

    def urlopen(request, timeout):
        outcome = left.pop(0)
        if isinstance(outcome, int):
            raise urllib.error.HTTPError(request.full_url, outcome, "x", {}, io.BytesIO(b"error code"))
        if isinstance(outcome, Exception):
            raise outcome
        return io.BytesIO(outcome)

    monkeypatch.setattr(synthesizer.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(synthesizer.time, "sleep", waits.append)
    return left, waits


REQUEST = urllib.request.Request("https://api.fish.audio/v1/tts")


def test_passing_failures_are_retried(monkeypatch):
    left, waits = answers(monkeypatch, 504, TimeoutError(), 429, b"pcm")
    assert synthesizer.send(REQUEST) == b"pcm"
    assert waits == [5, 20, 60] and left == []


@pytest.mark.parametrize("outcomes, waited", [((401,), []), ((504,) * 5, [5, 20, 60, 120])])
def test_lasting_failures_are_reported(monkeypatch, outcomes, waited):
    left, waits = answers(monkeypatch, *outcomes)
    with pytest.raises(OSError, match=f"returned {outcomes[0]}"):
        synthesizer.send(REQUEST)
    assert waits == waited and left == []


@pytest.mark.parametrize("cut_off", [ConnectionResetError(), TimeoutError(), http.client.IncompleteRead(b"")])
def test_a_cut_off_error_body_is_still_retried(monkeypatch, cut_off):
    class Body(io.BytesIO):
        def read(self, *args):
            raise cut_off

    left = [urllib.error.HTTPError(REQUEST.full_url, 502, "x", {}, Body()), b"pcm"]

    def urlopen(request, timeout):
        outcome = left.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return io.BytesIO(outcome)

    monkeypatch.setattr(synthesizer.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(synthesizer.time, "sleep", lambda seconds: None)
    assert synthesizer.send(REQUEST) == b"pcm"
