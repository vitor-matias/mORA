"""Fish Audio (fish.audio) text-to-speech. Stdlib only. The MP3 it returns is stored as received.

Put the settings in scripts/audio/fish.env.local (git ignores it) and load it with:
    uv run --no-project --env-file scripts/audio/fish.env.local \\
        python scripts/audio/generate_audio.py --input scripts/audio/sample.json --output public/manifests/sample.json

Settings:
    FISH_API_KEY            required to synthesize
    FISH_VOICE_ID           the cantor: the ID of the fish.audio voice to read with
    FISH_VOICE_ID_ASSEMBLY  optional; falls back to the cantor
    FISH_MODEL              optional; s3-pro (default, paid) or s3-pro-free (testing only)
"""

import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from normalize import split_into_breath_chunks

API = "https://api.fish.audio/v1/tts"
# An unrecognised model name is silently billed as the paid default, so only these are accepted.
MODELS = ("s3-pro", "s3-pro-free")
MAX_REQUEST_CHARS = 5000
# Hundreds of requests make an Hour, and one passing gateway timeout must not sink it.
RETRY_STATUS = {429, 500, 502, 503, 504}
RETRY_DELAYS = (5, 20, 60, 120)
SPEED = 1.0
MP3_KBPS = 64
# Everything else is fish.audio's default. Nothing is done to the audio afterwards.
VOICES = {"cantor": "FISH_VOICE_ID", "assembly": "FISH_VOICE_ID_ASSEMBLY"}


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
    return f"{model()}:{os.environ.get(VOICES[voice]) or voice}:{SPEED}:{MP3_KBPS}"


def request_speech(text: str, voice: str) -> bytes:
    """Return the MP3 for one request, exactly as fish.audio sent it."""
    key = os.environ.get("FISH_API_KEY")
    voice_id = os.environ.get(VOICES[voice], "")
    if not key:
        raise ValueError("FISH_API_KEY is not set")
    if not re.fullmatch(r"[A-Za-z0-9]+", voice_id):
        raise ValueError(f"{VOICES[voice]} is not set to a voice ID")
    body = {"text": text, "reference_id": voice_id, "format": "mp3", "mp3_bitrate": MP3_KBPS, "prosody": {"speed": SPEED}}
    request = urllib.request.Request(
        API,
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "model": model()},
    )
    return send(request)


def send(request: urllib.request.Request) -> bytes:
    """Make the request, waiting and trying again while the failure looks passing."""
    for delay in (*RETRY_DELAYS, None):
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            try:
                detail = error.read().decode("utf-8", "replace")[:500]
            except (OSError, http.client.HTTPException):  # body cut off; the status still decides
                detail = ""
            failure = f"Fish Audio returned {error.code}: {detail}"
            if error.code not in RETRY_STATUS:
                break
        except (OSError, http.client.HTTPException) as error:  # no connection, timeout, cut-off answer
            failure = f"Fish Audio could not be reached: {error}"
        if delay is None:
            break
        print(f"{failure} (retrying in {delay} s)", file=sys.stderr, flush=True)
        time.sleep(delay)
    raise OSError(failure)


def render(text: str, voice: str, targets: list[Path]) -> None:
    """Save the speech as the one MP3 in `targets`. A long section is several requests, joined end to end."""
    (target,) = targets
    audio = b"".join(request_speech(chunk, voice) for chunk in split_into_breath_chunks(text, MAX_REQUEST_CHARS))
    part = target.with_name(f"{target.stem}.part{target.suffix}")
    try:
        part.write_bytes(audio)
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)
