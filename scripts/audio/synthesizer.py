"""Fish Audio (fish.audio) text-to-speech. Stdlib only, plus ffmpeg on PATH.

Put the settings in scripts/audio/fish.env.local (git ignores it) and load it with:
    uv run --no-project --env-file scripts/audio/fish.env.local \\
        python scripts/audio/generate_audio.py --input scripts/audio/sample.json --output public/manifests/sample.json

Settings:
    FISH_API_KEY            required to synthesize
    FISH_VOICE_ID           the cantor: the ID of the fish.audio voice to read with
    FISH_VOICE_ID_ASSEMBLY  optional; falls back to the cantor
    FISH_MODEL              optional; s3-pro (default, paid) or s3-pro-free (testing only)
"""

import json
import os
import re
import subprocess
import tempfile
import urllib.error
import urllib.request
import wave
from pathlib import Path

from normalize import split_into_breath_chunks

API = "https://api.fish.audio/v1/tts"
# An unrecognised model name is silently billed as the paid default, so only these are accepted.
MODELS = ("s3-pro", "s3-pro-free")
MAX_REQUEST_CHARS = 5000
SAMPLE_RATE = 24000
# Calm delivery for prayer: a little slower than normal and less expressive than the 0.7 default.
SPEED = 0.9
TEMPERATURE = 0.5
VOICES = {"cantor": "FISH_VOICE_ID", "assembly": "FISH_VOICE_ID_ASSEMBLY"}
ENCODERS = {
    "opus": ["-c:a", "libopus", "-b:a", "48k", "-vbr", "on", "-application", "voip"],
    "mp3": ["-c:a", "libmp3lame", "-q:a", "4"],
}


def resolve_voice(voice: str) -> str:
    """Assembly falls back to cantor when it has no voice of its own."""
    if voice == "assembly" and not os.environ.get(VOICES["assembly"]):
        return "cantor"
    return voice


def model() -> str:
    name = os.environ.get("FISH_MODEL") or MODELS[0]
    if name not in MODELS:
        raise ValueError(f"FISH_MODEL must be one of {', '.join(MODELS)}")
    return name


def cache_voice(voice: str) -> str:
    """What the cache key records, so that changing voice, model or delivery re-synthesizes."""
    return f"{model()}:{os.environ.get(VOICES[voice]) or voice}:{SPEED}:{TEMPERATURE}"


def encode(wav_path: Path, targets: list[Path]) -> None:
    """Transcode to every target, moving them into place only once all have succeeded."""
    parts = [t.with_name(f"{t.stem}.part{t.suffix}") for t in targets]
    try:
        for target, part in zip(targets, parts):
            subprocess.run(
                ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav_path),
                 *ENCODERS[target.suffix[1:]], str(part)],
                check=True,
            )
        for target, part in zip(targets, parts):
            os.replace(part, target)
    finally:
        for part in parts:
            part.unlink(missing_ok=True)


def request_speech(text: str, voice: str) -> bytes:
    """Return raw 16-bit mono PCM for one request."""
    key = os.environ.get("FISH_API_KEY")
    voice_id = os.environ.get(VOICES[voice], "")
    if not key:
        raise ValueError("FISH_API_KEY is not set")
    if not re.fullmatch(r"[A-Za-z0-9]+", voice_id):
        raise ValueError(f"{VOICES[voice]} is not set to a voice ID")
    body = {"text": text, "reference_id": voice_id, "format": "pcm", "sample_rate": SAMPLE_RATE, 
            "prosody": {"speed": SPEED}, "temperature": TEMPERATURE}
    request = urllib.request.Request(
        API,
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "model": model()},
    )
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:500]
        raise OSError(f"Fish Audio returned {error.code}: {detail}") from None


def render(text: str, voice: str, targets: list[Path]) -> None:
    pcm = b"".join(request_speech(chunk, voice) for chunk in split_into_breath_chunks(text, MAX_REQUEST_CHARS))
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "section.wav"
        with wave.open(str(path), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(SAMPLE_RATE)
            wav.writeframes(pcm)
        encode(path, targets)
