"""PT-PT liturgical text sanitization, breath-chunk splitting and cache keys. Stdlib only."""

import hashlib
import re
import textwrap
import unicodedata

MAX_CHUNK_CHARS = 200

# Popes and kings with a fifth: after these names "V." is a number, not the versicle sign.
FIFTHS = ("Adriano|Afonso|Alexandre|Bento|Bonifácio|Carlos|Celestino|Clemente|Estêvão|Filipe|Gregório|Henrique|"
          "Inocêncio|João|Leão|Luís|Martinho|Nicolau|Paulo|Pio|Sisto|Urbano")

DOXOLOGY = (
    "Glória ao Pai e ao Filho e ao Espírito Santo. "
    "Como era no princípio, agora e sempre. Ámen."
)


def normalize_pt_liturgy(raw_text: str) -> str:
    text = unicodedata.normalize("NFC", raw_text)
    # A versicle sign takes its trailing dot with it, or the dot is left stranded.
    text = re.sub(r"[℣℟]\.?|[†‡]", "", text)
    text = re.sub(rf"\b(?:((?:{FIFTHS}) V\.)|V\.|R\.|Ant\.(?:\s*\d+\b\.?)?|Sl\s*\d+\b\.?)", lambda m: m[1] or "", text)
    # shortcut: drops every bracketed span, rubric or not; narrow it if a text needs its parentheses.
    text = re.sub(r"\[[^\]]*\]|\([^)]*\)", "", text)
    # Mediation asterisk: replaces a preceding comma or stop, so no ",..." results.
    text = re.sub(r"[.,;:]?[ \t]*\*\s*", "... ", text)
    text = re.sub(r"Glória ao Pai(?:\.\.\.|…)", DOXOLOGY, text)
    # The verb (stress on "gi"); the noun "refúgio" has its own accent and is left alone.
    text = re.sub(r"\b([Rr])efugio\b", r"\1efugío", text)
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r" (?=[,.;:!?])", "", text)
    return text.strip()


def split_into_breath_chunks(text: str, max_chars: int = MAX_CHUNK_CHARS) -> list[str]:
    """Pack sentences into chunks; an over-long sentence breaks on commas, then spaces."""
    pieces = []
    for sentence in re.split(r"(?<=[.!?;:])\s+", text.strip()):
        parts = [sentence] if len(sentence) <= max_chars else re.split(r"(?<=,)\s+", sentence)
        for part in parts:
            pieces.extend(textwrap.wrap(part, max_chars, break_on_hyphens=False))

    chunks: list[str] = []
    for piece in pieces:
        if chunks and len(chunks[-1]) + 1 + len(piece) <= max_chars:
            chunks[-1] += " " + piece
        else:
            chunks.append(piece)
    return chunks


def content_hash(voice_id: str, normalized_text: str) -> str:
    # `voice_id` is synthesizer.cache_voice(): the model, speed and bitrate are part of it.
    return hashlib.sha256(f"{voice_id}:{normalized_text}".encode("utf-8")).hexdigest()[:16]
