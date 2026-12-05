"""Keep the audio in a Cloudflare R2 bucket, through the AWS CLI (preinstalled on GitHub runners).

Used when R2_BUCKET is set; also needs R2_ACCOUNT_ID, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY
(an R2 API token limited to that bucket).
"""

import json
import os
import re
import subprocess
import tempfile
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

PIECES = "audio/pt-pt"
# R2 is free up to 10 GB. Recordings are kept this many days after the day they belong to: long enough
# for the four-week psalter to come round and find its pieces still there.
KEEP_DAYS = 35
# A piece no manifest mentions may belong to an Hour that failed half-way; give it time to be retried.
ORPHAN_DAYS = 7
SIZE_LIMIT = 9 * 10**9
DATED = re.compile(r"(?:audio/hours|manifests)/(\d{4}-\d{2}-\d{2})-[a-z]+\.(?:mp3|json)")
PIECE = re.compile(r"audio/pt-pt/([0-9a-f]{16})\.(?:opus|mp3)")
# folder under public/ -> (extension, content type). Nothing else, and never data/liturgy, is uploaded.
UPLOADS = (
    (PIECES, "opus", "audio/ogg"),
    (PIECES, "mp3", "audio/mpeg"),
    ("audio/hours", "mp3", "audio/mpeg"),
    ("manifests", "json", "application/json"),
)


def enabled() -> bool:
    return bool(os.environ.get("R2_BUCKET"))


def _aws(*arguments: str) -> str:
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
    return subprocess.run(
        ["aws", *arguments, "--endpoint-url", f"https://{account}.r2.cloudflarestorage.com"],
        check=True, env=environment, stdout=subprocess.PIPE, text=True,
    ).stdout


def _s3(verb: str, source: str, destination: str, *options: str) -> None:
    _aws("s3", verb, source, destination, "--only-show-errors", *options)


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


def expired(objects: list[tuple[str, datetime]], referenced: set[str], today: date) -> list[str]:
    """Keys to delete. Only names this pipeline writes are ever chosen."""
    oldest_kept = (today - timedelta(days=KEEP_DAYS)).isoformat()
    orphaned_before = datetime.combine(today - timedelta(days=ORPHAN_DAYS), time(), timezone.utc)
    doomed = []
    for key, modified in objects:
        dated, piece = DATED.fullmatch(key), PIECE.fullmatch(key)
        if dated and dated[1] < oldest_kept:
            doomed.append(key)
        # With no manifest to go by, every piece would look unused: keep them all.
        elif piece and referenced and piece[1] not in referenced and modified < orphaned_before:
            doomed.append(key)
    return doomed


def prune(today: date) -> tuple[int, int]:
    """Delete expired audio from the bucket. Returns (objects deleted, bytes left)."""
    bucket = os.environ["R2_BUCKET"]
    listing = json.loads(_aws("s3api", "list-objects-v2", "--bucket", bucket, "--output", "json",
                              "--query", "Contents[].[Key,Size,LastModified]") or "null") or []
    objects = [(key, datetime.fromisoformat(modified)) for key, _, modified in listing]
    oldest_kept = (today - timedelta(days=KEEP_DAYS)).isoformat()
    with tempfile.TemporaryDirectory() as tmp:
        _s3("sync", _remote("manifests"), tmp)
        # An unreadable manifest raises here, before anything is deleted.
        referenced = {
            track["hash"]
            for path in Path(tmp).glob("*.json") if path.name[:10] >= oldest_kept
            for track in json.loads(path.read_text(encoding="utf-8"))["tracks"]
        }
        doomed = expired(objects, referenced, today)
        for start in range(0, len(doomed), 1000):  # the most one request takes
            request = Path(tmp) / "delete.request"
            request.write_text(json.dumps({"Objects": [{"Key": k} for k in doomed[start:start + 1000]], "Quiet": True}))
            answer = _aws("s3api", "delete-objects", "--bucket", bucket, "--delete", request.as_uri(), "--output", "json")
            if answer.strip() and json.loads(answer).get("Errors"):
                raise OSError(f"the bucket refused to delete some objects: {answer[:300]}")
    gone = set(doomed)
    return len(doomed), sum(size for key, size, _ in listing if key not in gone)
