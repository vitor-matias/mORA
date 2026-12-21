"""Keep the audio in a Cloudflare R2 bucket, through the AWS CLI (preinstalled on GitHub runners).

Used when R2_BUCKET is set; also needs R2_ACCOUNT_ID, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY
(an R2 API token limited to that bucket).
"""

import json
import os
import re
import subprocess
import tempfile
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

PIECES = "audio/pt-pt"
# A piece no manifest mentions may belong to an Hour that failed half-way; give it time to be retried.
ORPHAN_DAYS = 7
# R2 is free up to 10 GB. Nothing is deleted for its age: past this size the oldest days go.
SIZE_LIMIT = 9 * 10**9
DATED = re.compile(r"(?:audio/hours|audio/podcast|manifests)/(\d{4}-\d{2}-\d{2})-[a-z]+(?:-[a-z]+)*(?:-[0-9a-f]{8})?\.(?:mp3|json)")
BEAD = re.compile(r"audio/beads/([a-z0-9-]+)-[0-9a-f]{12}\.mp3")  # a Terço or Coroa, named for its audio
PIECE = re.compile(r"audio/pt-pt/([0-9a-f]{16})\.(?:opus|mp3)")  # .opus: pieces made before fish MP3s were kept as sent
CONTENT_TYPES = {".opus": "audio/ogg", ".mp3": "audio/mpeg", ".json": "application/json",
                 ".jpg": "image/jpeg", ".png": "image/png", ".xml": "application/rss+xml"}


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


def pull_voice(public: Path) -> None:
    """Fetch the clips recorded in a person's voice (voice.py). Nothing here ever deletes them."""
    _s3("sync", _remote("audio/voice"), str(public / "audio" / "voice"), "--exclude", "*", "--include", "*.mp3", "--include", "takes.json")


# An Hour keeps its name when it is recorded again, so caches may keep it only briefly: Cloudflare's own default is 4 hours.
RERECORDED = "public, max-age=300"


def push_file(path: Path, public: Path, content_type: str | None = None, cache: str | None = None) -> None:
    """Upload one file under public/, replacing whatever has its name. Never called on data/liturgy."""
    _s3("cp", str(path), _remote(path.relative_to(public).as_posix()), "--content-type", content_type or CONTENT_TYPES[path.suffix],
        *(["--cache-control", cache] if cache else []))


def push_pieces(public: Path) -> None:
    """Send any piece the bucket lacks. A piece's name is a hash of its content, so same size means same file."""
    if not (public / PIECES).is_dir():
        return
    # .part files are half-written audio.
    _s3("sync", str(public / PIECES), _remote(PIECES), "--exclude", "*", "--include", "*.mp3",
        "--exclude", "*.part.*", "--content-type", CONTENT_TYPES[".mp3"], "--size-only")


def push_hour(public: Path, name: str) -> None:
    """The joined recording and then the manifest of one finished Hour, even if their size is unchanged."""
    push_file(public / "audio" / "hours" / f"{name}.mp3", public, cache=RERECORDED)
    push_file(public / "manifests" / f"{name}.json", public, cache=RERECORDED)


def names(folder: str) -> set[str]:
    """The names of the files the bucket has in a folder."""
    keys = json.loads(_aws("s3api", "list-objects-v2", "--bucket", os.environ["R2_BUCKET"], "--prefix", f"{folder}/",
                           "--output", "json", "--query", "Contents[].Key") or "null") or []
    return {key.rsplit("/", 1)[1] for key in keys}


def expired(objects: list[tuple[str, int, datetime]], manifests: dict[str, set[str]], today: date,
            beads: dict[str, str] | None = None) -> list[str]:
    """Keys to delete, given the pieces each manifest names and the audio each Terço or Coroa now plays (beads.py).

    Only names this pipeline writes are ever chosen.
    """
    orphaned_before = datetime.combine(today - timedelta(days=ORPHAN_DAYS), time(), timezone.utc)
    uses = Counter(digest for hashes in manifests.values() for digest in hashes)
    days, pieces, doomed = {}, {}, []
    for key, _, modified in objects:
        dated, piece, bead = DATED.fullmatch(key), PIECE.fullmatch(key), BEAD.fullmatch(key)
        if bead:
            # Remade, it gets a new name; the old one goes once it has had time to stop being downloaded.
            playing = (beads or {}).get(bead[1])
            if playing and key != f"audio/beads/{playing}" and modified < orphaned_before:
                doomed.append(key)
        elif dated:
            days.setdefault(dated[1], []).append(key)
        elif piece:
            pieces.setdefault(piece[1], []).append(key)
            # With no manifest to go by, every piece would look unused: keep them all.
            if uses and not uses[piece[1]] and modified < orphaned_before:
                doomed.append(key)
    sizes = {key: size for key, size, _ in objects}
    left = sum(sizes.values()) - sum(sizes[key] for key in doomed)
    # Oldest days first, never today's or later. A piece goes with the last manifest that names it.
    for day in sorted(day for day in days if day < today.isoformat()):
        if left <= SIZE_LIMIT:
            break
        gone = list(days[day])
        for key in days[day]:
            for digest in manifests.get(key, ()):
                uses[digest] -= 1
                if not uses[digest]:
                    gone += pieces.get(digest, [])
        doomed += gone
        left -= sum(sizes[key] for key in gone)
    return doomed


def prune(today: date) -> tuple[int, int]:
    """Delete expired audio from the bucket. Returns (objects deleted, bytes left)."""
    bucket = os.environ["R2_BUCKET"]
    listing = json.loads(_aws("s3api", "list-objects-v2", "--bucket", bucket, "--output", "json",
                              "--query", "Contents[].[Key,Size,LastModified]") or "null") or []
    objects = [(key, size, datetime.fromisoformat(modified)) for key, size, modified in listing]
    with tempfile.TemporaryDirectory() as tmp:
        _s3("sync", _remote("manifests"), tmp)
        # An unreadable manifest raises here, before anything is deleted.
        manifests = {
            f"manifests/{path.name}": {track["hash"] for track in json.loads(path.read_text(encoding="utf-8"))["tracks"]}
            for path in Path(tmp).glob("*.json")
        }
        _s3("sync", _remote("audio/beads"), f"{tmp}/beads", "--exclude", "*", "--include", "*.json")
        beads = {path.stem: json.loads(path.read_text(encoding="utf-8"))["audio"] for path in Path(tmp, "beads").glob("*.json")}
        doomed = expired(objects, manifests, today, beads)
        for start in range(0, len(doomed), 1000):  # the most one request takes
            request = Path(tmp) / "delete.request"
            request.write_text(json.dumps({"Objects": [{"Key": k} for k in doomed[start:start + 1000]], "Quiet": True}))
            answer = _aws("s3api", "delete-objects", "--bucket", bucket, "--delete", request.as_uri(), "--output", "json")
            if answer.strip() and json.loads(answer).get("Errors"):
                raise OSError(f"the bucket refused to delete some objects: {answer[:300]}")
    gone = set(doomed)
    return len(doomed), sum(size for key, size, _ in listing if key not in gone)
