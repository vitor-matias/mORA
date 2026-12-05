"""Keep the audio in a Cloudflare R2 bucket, through the AWS CLI (preinstalled on GitHub runners).

Used when R2_BUCKET is set; also needs R2_ACCOUNT_ID, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY
(an R2 API token limited to that bucket).
"""

import os
import re
import subprocess
from pathlib import Path

PIECES = "audio/pt-pt"
# folder under public/ -> (extension, content type). Nothing else, and never data/liturgy, is uploaded.
UPLOADS = (
    (PIECES, "opus", "audio/ogg"),
    (PIECES, "mp3", "audio/mpeg"),
    ("audio/hours", "mp3", "audio/mpeg"),
    ("manifests", "json", "application/json"),
)


def enabled() -> bool:
    return bool(os.environ.get("R2_BUCKET"))


def _s3(verb: str, source: str, destination: str, *options: str) -> None:
    account = os.environ.get("R2_ACCOUNT_ID", "")
    if not re.fullmatch(r"[0-9a-f]{32}", account):
        raise ValueError("R2_ACCOUNT_ID must be the 32-character Cloudflare account ID")
    environment = {
        **os.environ,
        "AWS_DEFAULT_REGION": "auto",
        # R2 does not accept every checksum newer AWS CLIs send by default.
        "AWS_REQUEST_CHECKSUM_CALCULATION": "when_required",
        "AWS_RESPONSE_CHECKSUM_VALIDATION": "when_required",
    }
    subprocess.run(
        ["aws", "s3", verb, source, destination, "--endpoint-url", f"https://{account}.r2.cloudflarestorage.com",
         "--only-show-errors", *options],
        check=True, env=environment,
    )


def _remote(folder: str) -> str:
    return f"s3://{os.environ['R2_BUCKET']}/{folder}"


def pull(hashes: list[str], public: Path) -> None:
    """Fetch whichever of these pieces the bucket already has, so they are not paid for again."""
    include = [arg for digest in sorted(set(hashes)) for arg in ("--include", f"{digest}.*")]
    if include:
        _s3("sync", _remote(PIECES), str(public / PIECES), "--exclude", "*", *include)


def push(public: Path) -> None:
    for folder, extension, content_type in UPLOADS:
        if not (public / folder).is_dir():
            continue
        # A piece's name is a hash of its content, so one already there need not be sent again. Manifests
        # and joined Hours keep their name when they change, often at the same size: always send those.
        verb, how = ("sync", "--size-only") if folder == PIECES else ("cp", "--recursive")
        # .part files are half-written audio.
        _s3(verb, str(public / folder), _remote(folder), "--exclude", "*", "--include", f"*.{extension}",
            "--exclude", "*.part.*", "--content-type", content_type, how)
