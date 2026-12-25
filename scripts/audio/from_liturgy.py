#!/usr/bin/env python3
"""Fetch one day's Hour (the Invitatory goes with Laudes) or the readings of its Mass and write the sections JSON generate_audio.py reads.

The output holds copyrighted liturgical text: data/liturgy/ is git ignored.
"""

import argparse
import datetime
import json
import re
import sys
import urllib.request
from collections.abc import Iterable, Iterator
from html import unescape
from html.parser import HTMLParser
from pathlib import Path

API = "https://apiapp.glauco.it/liturgiadashoras/graphql"
QUERY = """query($date: String!) { liturgyWithMemories(date: $date, rite: "portoghese") {
    masses { date title text } memories { parts { title verses { order text } } } } }"""
# h3 heading prefix -> section type; longest prefixes first.
TYPES = (
    ("Hino", "hymn"), ("Salmodia", "psalm"), ("Leitura breve", "reading"), ("Primeira leitura", "reading"), ("Segunda leitura", "lesson"),
    ("Responsório", "responsory"), ("Cântico evangélico", "canticle"), ("Preces", "preces"),
    ("Oração dominical", "our_father"), ("Oração", "prayer"), ("Despedida", "dismissal"),
    ("Invocação", "invocation"), ("Conclusão", "conclusion"),
)
# Hour -> the feed parts it is made of; of alternatives, the first one present (Vespers is I or II on feasts).
# The Gloria Patri, in the feed's own form, for a psalm whose doxology the feed leaves out.
DOXOLOGY = "Glória ao Pai e ao Filho *\ne ao Espírito Santo,\ncomo era no princípio *\nagora e sempre. Amen."
HOURS = {
    "laudes": (("Invitatório",), ("Laudes",)),
    "tercia": (("Tércia",),),
    "sexta": (("Sexta",),),
    "noa": (("Noa",),),
    "vesperas": (("Vésperas", "Vésperas I", "Vésperas II"),),
    # Only on the evenings that have both: "vesperas" is then the day's own, and this the next day's first Vespers.
    "vesperas-i": (("Vésperas I",),),
    # On Sundays and solemnities the feed names it after the Vespers it follows.
    "completas": (("Completas", "Compl. dep. Vésp. I", "Compl. dep. Vésp. II"),),
    "missa": (),  # not an Hour: the readings of the Mass, one file per reading
    # Last: it is the longest, and a job cut off at its time limit must not cost the Hours already working.
    "leitura": (("Ofício de Leitura",),),
}
# Consecutive blocks of these share a number; each stanza or intercession is its own section, so it gets a pause.
GROUPED = {"hymn", "psalm", "canticle", "preces", "reading", "lesson"}
# Added to the silence the voice already leaves at the end of each piece (about 0.35 s).
HALF_PAUSE_MS = 400
VERSE_PAUSE_MS = 600
STANZA_PAUSE_MS = 900
VERSED = {"psalm", "canticle", "doxology", "verse"}  # "verse": a stanza of the Mass psalm, answered by its refrain
# The silence that closes a whole part; antiphons and doxologies lead straight on, so theirs is shorter.
PART_PAUSE_MS = 2500
LINKING_PAUSE_MS = {"antiphon": 1500, "doxology": 1800, "oremos": 1000, "verse": 1500}
BEFORE_DOXOLOGY_MS = 1500
BEFORE_AMEN_MS = 700
ENDS_PSALM = {"psalm", "canticle", "doxology"}
BREATH_MS = 1000  # more, after a psalm and before the Our Father: time to pray it, not only hear it
MARKER = re.compile(r"(?:V\.|R\.|Ant\.?(?:\s*\d+)?|—)$")


DIV = r"<div[^>]*>((?:(?!<div|<p[ >]|<h\d).)*?)</div>"


def divs_to_paragraphs(html: str) -> str:
    """Some days mark a psalm up as one div per line: an empty div ends a stanza, an antiphon stands alone."""
    def convert(run):
        paragraphs: list[list[str]] = [[]]
        for inner in re.findall(DIV, run.group(0), re.S):
            plain = re.sub(r"<[^>]+>|&nbsp;|\s", "", inner)
            if not plain:
                paragraphs.append([])
            elif plain.startswith("Ant") and "#ff0000" in inner:
                paragraphs += [[inner], []]
            else:
                paragraphs[-1].append(inner)
        return "".join(f"<p>{'<br />'.join(lines)}</p>" for lines in paragraphs if lines)

    return re.sub(rf"(?:{DIV}\s*)+", convert, html, flags=re.S)


class Blocks(HTMLParser):
    """Turn the feed's HTML into (tag, lines); a line is a list of (text, is_red, is_italic)."""

    def __init__(self):
        super().__init__()
        self.blocks, self.red, self.italic, self.spans = [], 0, 0, []

    def handle_starttag(self, tag, attrs):
        if tag in ("p", "h3", "h6"):
            self.blocks.append((tag, [[]]))
        elif tag == "br" and self.blocks:
            self.blocks[-1][1].append([])
        elif tag == "span":
            red = "#ff0000" in (dict(attrs).get("style") or "")
            self.spans.append(red)
            self.red += red
        elif tag in ("em", "i"):
            self.italic += 1

    def handle_endtag(self, tag):
        if tag == "span" and self.spans:
            self.red -= self.spans.pop()
        elif tag in ("em", "i"):
            self.italic -= 1

    def handle_data(self, data):
        if self.blocks and data.strip("\n"):
            self.blocks[-1][1][-1].append((data.replace("\xa0", " "), self.red > 0, self.italic > 0))


def spoken(line) -> str:
    return "".join(text for text, red, _ in line if not red).strip()


def rubric(line) -> str:
    return " ".join("".join(text for text, red, _ in line if red).split())


def join_lines(lines) -> str:
    parts: list[str] = []
    for line in lines:
        text = spoken(line)
        if not text:
            continue
        # The feed often leaves a versicle unpunctuated; without a stop it runs into the response.
        if parts and MARKER.match(rubric(line)) and parts[-1][-1].isalnum():
            parts[-1] += "."
        parts.append(text)
    return "\n".join(parts)


def verses(stanza: str) -> list[str]:
    """Cut a stanza into verses. Half-verses often wrap onto extra lines, so lines cannot just be paired."""
    lines = stanza.split("\n")
    marks = [i for i, line in enumerate(lines) if line.endswith("*")]
    if not marks:  # unpointed (Psalm 94): pairs, never leaving a line on its own
        cuts = list(range(2, len(lines) - 1, 2))
    else:
        # One verse ends somewhere between two mediation asterisks: at the strongest punctuation there.
        cuts = []
        for mark, following in zip(marks, marks[1:]):
            ends = [i for i in range(mark + 1, following) if not lines[i].endswith("†")]
            if len(ends) > 1:  # do not leave a scrap such as "nosso pai, *" as a whole first half
                ends = [i for i in ends if len(" ".join(lines[i + 1:following + 1])) >= 15] or ends
            if ends:
                cuts.append(max(ends, key=lambda i: (stop_strength(lines[i]), -i)) + 1)
    return ["\n".join(lines[a:b]) for a, b in zip([0, *cuts], [*cuts, len(lines)])]


MAX_PIECE = 600
ABBREVIATION = re.compile(r"(?:^|\s)(?:[A-ZÁÉÍÓÚ]|Sto|Sta|Sr|Sra|Dr|cf|n|nn|v|vv|cap)\.$")


def split_long(text: str) -> list[str]:
    """Cut a long paragraph (a patristic reading runs to thousands of characters) at sentence ends, into pieces under MAX_PIECE where it can."""
    if len(text) <= MAX_PIECE:  # untouched, so every existing recording keeps its hash
        return [text]
    units: list[str] = []
    for sentence in re.split(r"(?:(?<=[.!?])|(?<=[.!?][»”]))\s+", text):
        # Not a sentence end: a full stop inside a citation "(cf. Jo 3, 16)", after an abbreviation ("S. Paulo"),
        # or before a citation, which normalize strips and would leave a piece of one full stop.
        if units and (units[-1].count("(") > units[-1].count(")") or ABBREVIATION.search(units[-1]) or sentence.startswith("(")):
            units[-1] += " " + sentence
        else:
            units.append(sentence)
    out: list[str] = []
    for sentence in units:
        if out and len(out[-1]) + len(sentence) < MAX_PIECE:
            out[-1] += " " + sentence
        else:
            out.append(sentence)
    return out


def halves(verse: str, pointed: bool) -> list[str]:
    """Break a verse at its asterisk and flex; an unpointed psalm breaks at every line."""
    out, current = [], []
    for line in verse.split("\n"):
        current.append(line.rstrip(" *†"))  # the silence replaces the mark, and its own punctuation stays
        if not pointed or line.endswith(("*", "†")):
            out.append("\n".join(current))
            current = []
    if current:
        out.append("\n".join(current))
    return out


def stop_strength(line: str) -> int:
    end = line.rstrip("»”\"")[-1:]
    return 3 if end in ".!?" else 2 if end in ";:" else 1 if end == "," else 0


GLORIA_START = "Glória ao Pai e ao Filho"
GLORIA_END = re.compile(r"(?i)como era|ao Deus que é")


def has_gloria(text: str) -> bool:
    """Whether a paragraph carries the Gloria Patri, on its own or inside a stanza that ends with it."""
    return GLORIA_START in text and GLORIA_END.search(text) is not None


def parse(html: str) -> list:
    parser = Blocks()
    parser.feed(divs_to_paragraphs(html).replace("\xad", "").replace("&shy;", ""))  # soft hyphens would split words
    parser.close()
    return parser.blocks


def printed_gloria(html: str) -> str | None:
    """The Gloria as this feed prints it on its own, if the part has one: the form to use where it is left out."""
    for tag, lines in parse(html):
        text = join_lines(lines) if tag == "p" else ""
        if text.startswith(GLORIA_START) and has_gloria(text):
            return text
    return None


def sections_from_html(html: str, part: str, gloria: str = DOXOLOGY) -> list[tuple[str, str]]:
    """Return (type, text) for what is read aloud: no headings, rubrics, psalm titles or alternatives."""
    blocks = parse(html)
    out: list[tuple[str, str]] = []
    kind = "invitatory" if part == "Invitatório" else "text"
    skipping = False
    response = ""
    antiphon = number_open = ""  # the one opened before the current psalm and not yet repeated after it
    oremos_due = False  # "Oremos" is said before the closing prayer, but the feed does not print it
    # Every psalm and canticle ends with the Gloria Patri. Where the feed leaves it out it is added, unless the
    # feed says "Não se diz Glória" (printed after the Daniel canticle, for one).
    # Only text that follows a "Salmo …" / "Cântico …" heading counts as a psalm, so a rubric before one does not.
    unfinished = skip_gloria = titled = False
    headed = any(rubric(lines[0]).startswith("Salmo") for _, lines in blocks)

    def finish_psalm() -> None:
        nonlocal unfinished, skip_gloria, titled
        if unfinished and not skip_gloria:
            out.append(("doxology", gloria))
        unfinished = skip_gloria = titled = False

    for tag, lines in blocks:
        whole = " ".join("".join(t for line in lines for t, _, _ in line).split())
        if tag == "h3":
            kind = next((k for prefix, k in TYPES if whole.casefold().startswith(prefix.casefold())), "text")
            skipping = False
            finish_psalm()
            antiphon = ""  # an antiphon never carries into the next section, even if its closing is missing
            oremos_due = kind == "prayer"
            continue
        if re.match(r"(?i)ou\b\s*(?:[–—:-]|$)", whole):
            skipping = True  # an alternative to what was just read
        if kind == "hymn" and re.fullmatch(r"I{2,3}|IV", whole):
            skipping = True  # hymns II onwards are alternatives to the first
        if skipping or tag != "p" or not whole:
            continue
        first = lines[0]
        if "Antífonas à bem-aventurada" in rubric(first):
            skipping = True  # five alternatives and the season picks one (Advent: not the Salve Rainha); left to the user
            continue
        if re.match(r"(?:Salmo|Cântico)\b", rubric(first)):
            finish_psalm()  # a new psalm begins, so the one before it is over
            titled = True
            if kind == "hymn":
                kind = "psalm"  # some days leave out the "Salmodia" heading
        elif kind in ("psalm", "canticle") and re.fullmatch(r"(?:I{1,3}|IV|V|VI{0,3}|IX|X)", whole) and rubric(first):
            titled = True  # a division of a long psalm, with its own antiphon, is prayed with its own Gloria
        if re.match(r"(?i)não se diz\b", rubric(first)):
            skip_gloria = True  # "Não se diz Glória.": the word after the rubric is not to be read
            continue
        if rubric(first) and not spoken(first) and not MARKER.match(rubric(first)):
            if any(italic for line in lines for _, _, italic in line):
                continue  # psalm title and its epigraph
        if kind in ("psalm", "canticle") and re.search(r"\([^()]*\)\.?$", spoken(lines[-1])) and any(i for line in lines for _, _, i in line):
            continue  # an epigraph set apart from its title
        if kind == "dismissal":
            if "individual" not in rubric(first):
                continue  # the other forms need a priest, or are optional
        text = join_lines(lines)
        if not text:
            continue
        words = re.sub(r"\W", "", text).casefold()
        # Some days the Invitatory's antiphon has no "Ant.": it is what comes before the psalm, and the same words after it.
        unmarked = kind == "invitatory" and not rubric(first) and (
            words == antiphon or headed and not titled and not any(k in ("antiphon", "psalm") for k, _ in out))
        if rubric(first).startswith("Ant") or unmarked:
            finish_psalm()  # the closing antiphon comes after the Gloria
            if len(text) > 400:
                raise ValueError("an antiphon runs on for hundreds of characters; the feed layout is not understood")
            block = "antiphon"
        elif text.startswith(GLORIA_START) and has_gloria(text):
            block = "doxology"  # its own section, so it is synthesized once and reused
        else:
            # The Invitatory has no headings: only its versicle dialogue starts with a marker.
            block = "psalm" if kind == "invitatory" and not rubric(first) else kind
        if block == "prayer" and oremos_due:
            out.append(("oremos", "Oremos."))
            oremos_due = False
        if block == "doxology":
            unfinished = skip_gloria = False
        elif block in ("psalm", "canticle") and (titled or kind in ("canticle", "invitatory")):  # the gospel canticle and the Invitatory have no heading line
            # A last stanza that carries the Gloria inside it ("Aleluia. Glória ao Pai ...") needs none added.
            unfinished = not has_gloria(text)
        out.append((block, text))
        if block == "prayer" and not re.search(r"(?i)amen\W*$", text):
            out.append(("amen", "Amen."))  # the people's answer is printed as a rubric, so it is not in the text
        if block == "antiphon":
            digits = re.sub(r"\D", "", rubric(lines[0]))
            # A bare "Ant." closes, even where the feed prints a different text from the opening;
            # a differently numbered one opens a new pair, even where the text is the same.
            if antiphon and (re.fullmatch(r"Ant\.?", rubric(lines[0])) or (words == antiphon and digits == number_open)):
                antiphon = ""
            else:
                antiphon, number_open = words, digits
        if block == "preces":
            # The people's response is printed once, in italics; praying aloud it follows each intercession.
            italic = "\n".join(spoken(line) for line in lines if spoken(line) and all(i for t, r, i in line if t.strip() and not r))
            if italic and not response:
                response = italic
            elif (response and any("".join(t for t, _, _ in line).lstrip().startswith(("—", "–")) for line in lines)
                  and not text.endswith(response)):  # some days print it after each one
                out.append((block, response))
    finish_psalm()
    return out


# A line of the Mass text that opens a part; upper case, so "Leitura do Livro de…" is not one.
MASS_HEADER = re.compile(r"(LEITURA|Leitura(?=\s+I{1,3}\b)|SALMO RESPONSORIAL|(?i:SEQU[EÊ]NCIA)|ALELUIA\b(?!\.)|ACLAMAÇÃO|EVANGELHO)(?:\s+(I{1,3}|IV|VI{0,3}|V)\b)?")
ATTRIBUTION = re.compile(r"(?:N )?(?:Leitura d|Evangelho de Nosso)")
ENDING = re.compile(r"Palavra d[ao] (?:Senhor|salvação)\.?")
# "Ou" opens an alternative; "Ouvi, Senhor" does not.
ALTERNATIVE = re.compile(r"Ou\b")
# Who speaks in the Passion (narrator, Jesus, others, the people): printed, not said.
SPEAKER = re.compile(r"^(?:[NJRS]|✠|\+)\s+")


def mass_paragraphs(html: str) -> list[list[str]]:
    paragraphs = []
    for body in re.findall(r"<p[^>]*>(.*?)</p>", html.replace("\xad", "").replace("&shy;", ""), re.S):
        lines = (unescape(re.sub(r"<[^>]+>", "", line)).replace("\xa0", " ") for line in re.split(r"<br\s*/?>", body))
        lines = [" ".join(line.split()) for line in lines]
        if any(lines):
            paragraphs.append([line for line in lines if line])
    return paragraphs


def scripture(part: list[list[str]], label: str) -> list[tuple[str, str]]:
    """Attribution, text and "Palavra …": what is between the header and the attribution is commentary and titles."""
    every = [line for paragraph in part for line in paragraph][1:]
    start = next((i for i, line in enumerate(every) if ATTRIBUTION.match(line)), None)
    if start is None:
        raise ValueError(f"{label}: no reading found; the feed layout is not understood")
    passion = every[start].startswith("N ")
    lines = []
    for line in every[start:]:
        if passion:
            line = SPEAKER.sub("", line)
        if ENDING.fullmatch(line):
            head = [lines.pop(0)]
            while lines and lines[0][:1].islower():  # a long attribution wraps onto a second line
                head.append(lines.pop(0))
            text = "\n".join(lines)
            if not text:
                raise ValueError(f"{label}: the reading is empty")
            # The people's answer is not in the feed; these are the words the guided Mass prints (massGuide.ts).
            answer = "Glória a Vós, Senhor." if "salvação" in line else "Graças a Deus."
            return [("reading", " ".join(head).rstrip(".:") + "."), ("reading", text), ("reading", line), ("reading", answer)]
        lines.append(line)
    raise ValueError(f'{label}: no "Palavra …" closes it; the feed layout is not understood')


def responsory(part: list[list[str]], label: str) -> list[tuple[str, str]]:
    """The psalm, or the verse before the Gospel: the refrain, then each stanza answered by it."""
    # Some days set the refrain apart from the label and reference, in the paragraph after.
    if len(part) > 1 and not any(line.startswith("Refrão") for line in part[0]) and part[1][0].startswith("Refrão"):
        part = [part[0] + part[1], *part[2:]]
    lines = part[0][1:]  # the first line is the label and the reference
    refrain = ""
    start = next((i for i, line in enumerate(lines) if line.startswith("Refrão")), None)
    if start is not None:
        end = next((i for i in range(start, len(lines)) if re.search(r"(?:[.!?»]|Repete-se)(?:\s*R\.)?$", lines[i])), len(lines) - 1)
        refrain = re.sub(r"^Refrão\s*[:.]?|Repete-se\.?$|\bR\.$", "", " ".join(lines[start:end + 1])).strip()
        if len(refrain) > 200:
            raise ValueError(f"{label}: the refrain runs on into the verses; the feed layout is not understood")
        lines = lines[end + 1:]
    else:
        lines = []
    # Alternative refrains may follow, each on its own line or lines.
    stanzas, other = [], False
    first = []
    for line in lines:
        other = other or bool(ALTERNATIVE.match(line))
        if not other and not line.startswith("Repete-se"):
            first.append(line)
        other = other and not re.search(r"(?:[.!?»]|Repete-se)$", line)
    for paragraph in [first, *part[1:]]:
        if paragraph and ALTERNATIVE.match(paragraph[0]):
            if stanzas:
                break  # an alternative psalm or verse
            continue
        if not paragraph or re.match(r"\d|Diz-se|Não se|Repete-se", paragraph[0]):
            continue  # rubrics
        # "Refrão" marks where each stanza ends, and one paragraph can hold two.
        stanzas += filter(None, map(str.strip, re.split(r"\b(?:Refrão\.?|R\.)[ \t]*(?=\n|$)", "\n".join(paragraph))))
        if stanzas and label != "SALMO RESPONSORIAL":
            break  # one verse only before the Gospel
    if not stanzas:
        raise ValueError(f"{label}: no verses found; the feed layout is not understood")
    answer = [("antiphon", refrain)] if refrain else []
    return answer + [block for stanza in stanzas for block in [("verse", stanza), *answer]]


def mass_parts(html: str) -> dict[str, list[tuple[str, str]]]:
    """What to read of each reading, the psalm and the Gospel: no prayers, commentaries, titles or Sequence.

    The keys are the page's section ids (src/lib/readingHtml.ts); the verse before the Gospel goes with it.
    """
    parts: list[tuple[str, str, list[list[str]]]] = []
    for paragraph in mass_paragraphs(html):
        header = MASS_HEADER.match(paragraph[0])
        if header:
            parts.append((header[1].upper(), header[2] or "", [paragraph]))
        elif parts:
            parts[-1][2].append(paragraph)
    out: dict[str, list[tuple[str, str]]] = {}
    before_gospel: list[tuple[str, str]] = []
    done, last = set(), ""
    # As the page does, start at the first reading: Palm Sunday's procession has a Gospel of its own before it.
    start = next((i for i, (kind, _, _) in enumerate(parts) if kind == "LEITURA"), None)
    if start is None:
        raise ValueError("the Mass has no first reading; the feed layout is not understood")
    for kind, numeral, part in parts[start:]:
        # The same part again is its short or alternative form.
        key = (kind, numeral) if kind != "SALMO RESPONSORIAL" else (kind, last)
        if kind.startswith("SEQU") or key in done:
            continue
        done.add(key)
        if kind == "EVANGELHO":
            out["evangelho"] = before_gospel + scripture(part, kind)
            return out
        if kind == "LEITURA":
            last = f"leitura-{(numeral or 'I').lower()}"
            out[last] = scripture(part, last)
        elif kind == "SALMO RESPONSORIAL":
            out["salmo" if "salmo" not in out else f"salmo-{last}"] = responsory(part, kind)
        else:
            before_gospel = responsory(part, kind)
    raise ValueError("the Mass has no Gospel that can be read; the feed layout is not understood")


def recordings(day: dict, date: str, hour: str) -> Iterable[dict]:
    """The files to make for one entry of HOURS: one per Hour, but one per reading for the Mass."""
    if hour == "vesperas-i" and not two_vespers(day):
        return []
    return mass(day, date) if hour == "missa" else [build(day, date, hour)]


def two_vespers(day: dict) -> bool:
    """Whether the feed offers both the day's Vespers and the first Vespers of the next."""
    return {"Vésperas", "Vésperas I"} <= {p["title"] for p in day["memories"][0]["parts"]}


def confirmed_masses(day: dict, date: str) -> list:
    masses = day.get("masses") or []
    # The feed has served another day's data before; never voice the wrong day.
    if not masses or any(m["date"] != date for m in masses):
        raise ValueError(f"the feed did not confirm the date {date}")
    return masses


def mass_texts(masses: list) -> list[str]:
    """The text of each Mass of the day, cut where src/lib/dayMasses.ts cuts: its number there names the recording."""
    out = []
    for html in (m["text"] for m in masses):
        start = 0
        for heading in re.finditer(r"<h[1-6]\b[^>]*>(.*?)</h[1-6]>", html, re.S | re.I):
            name = " ".join(re.sub(r"<[^>]+>|&nbsp;", " ", heading[1]).split())
            if re.match(r"(?:(?:primeira|segunda|terceira)\s+)?missa\b", name, re.I) and "LEITURA" in html[start:heading.start()]:
                out.append(html[start:heading.start()])
                start = heading.start()
        out.append(html[start:])
    return out


def mass(day: dict, date: str) -> Iterator[dict]:
    """The readings of every Mass of the day. One that cannot be read is reported last, so it costs the others nothing."""
    masses = confirmed_masses(day, date)
    # shortcut: the Vigil has optional readings and alternatives this cannot tell apart; record none of it.
    if masses[0]["title"].startswith("Vigília Pascal"):
        raise ValueError("the Easter Vigil is not recorded")
    errors = []
    for n, text in enumerate(mass_texts(masses), 1):
        try:
            parts = mass_parts(text)
        except ValueError as error:
            errors.append(f"Mass {n}: {error}")
            continue
        # The first has no number, as when it was the only one recorded.
        prefix = "missa" if n == 1 else f"missa-{n}"
        for part, blocks in parts.items():
            yield {"date": date, "hour": f"{prefix}-{part}", "sections": number(blocks)}
    if errors:
        raise ValueError("; ".join(errors))


def one_prayer(html: str, sunday: bool) -> str:
    """Keep one of the two closing prayers some Completas print (see onePrayer in src/lib/liturgy.ts)."""
    return re.sub(
        r"(<h3\b[^>]*>(?:<[^>]*>|\s)*Oração(?:<[^>]*>|\s)*</h3>)([\s\S]*?)<p\b[^>]*>\s*<span[^>]*>\s*"
        r"Nas solenidades que não coincidem com o domingo:(?:\s|<br\s*/?>)*</span>(?:\s*</p>\s*<p\b[^>]*>)?([\s\S]*?</p>)",
        lambda m: m[1] + (m[2] if sunday else f"<p>{m[3]}"), html, count=1, flags=re.I)


def build(day: dict, date: str, hour: str = "laudes") -> dict:
    confirmed_masses(day, date)
    parts = {p["title"]: p for p in day["memories"][0]["parts"]}
    chosen = []
    for titles in HOURS[hour]:
        title = next((t for t in titles if t in parts), None)
        if title is None:
            raise ValueError(f'the feed has no "{titles[0]}" for {date}')
        chosen.append(title)
    htmls = {t: "".join(v["text"] for v in sorted(parts[t]["verses"], key=lambda v: v["order"] or 0)) for t in chosen}
    if hour == "completas":
        # After first Vespers the day celebrated is tomorrow.
        eve = chosen[0].endswith("Vésp. I")
        sunday = (datetime.date.fromisoformat(date) + datetime.timedelta(days=eve)).weekday() == 6
        htmls = {t: one_prayer(h, sunday) for t, h in htmls.items()}
    # The Gloria as the Hour prints it anywhere (Invitatory and Laudes are one Hour), for the psalms that lack it.
    gloria = next((g for g in map(printed_gloria, htmls.values()) if g), DOXOLOGY)
    sections = []
    for title in chosen:
        found = sections_from_html(htmls[title], title, gloria)
        if title == "Laudes":
            # The opening versicle is omitted when the Hour begins with the Invitatory.
            found = [s for s in found if s[0] != "invocation"]
        if not found:
            raise ValueError(f'nothing readable in "{title}"; the feed layout may have changed')
        sections += found
    return {"date": date, "hour": hour, "sections": number(sections)}


# Words the voice reads badly, as it is told to say them; the screen keeps the spelling.
SAID_AS = ((re.compile(r"\b([Aa])bençoe\b"), r"\1bençô-e"),)  # otherwise heard as "abençói"


def number(blocks: list[tuple[str, str]]) -> list[dict]:
    groups: list[tuple[str, list[str]]] = []
    for kind, text in blocks:
        repeated = kind == "antiphon" and bool(groups) and groups[-1][1] == [text]
        if groups and kind == groups[-1][0] and (kind in GROUPED or repeated):
            groups[-1][1].append(text)
        else:
            groups.append((kind, [text]))
    # The antiphon groups that start by closing a psalm: after its doxology (or its last verse), the words that opened it, or any words
    # when no psalm follows. The feed can leave the closing one out, and the same words can close one psalm and open the next.
    closes, opened = set(), None
    for g, (kind, texts) in enumerate(groups):
        if kind == "antiphon":
            psalm_next = g + 1 < len(groups) and groups[g + 1][0] in ("psalm", "canticle")
            ended = g and groups[g - 1][0] in ENDS_PSALM  # some psalms have no doxology, or have it in their last stanza
            if ended and (texts[0] == opened or not psalm_next):
                closes.add(g)
                opened = texts[1] if len(texts) > 1 else None
            else:
                opened = texts[-1]
    sections = []
    for n, (kind, texts) in enumerate(groups, 1):
        pieces: list[tuple[str, int]] = []
        first_ends = 0  # the last piece of texts[0]
        for t, text in enumerate(texts):
            if kind in VERSED:
                pointed = any(line.endswith("*") for line in text.split("\n"))
                for verse in verses(text):
                    *inner, last = halves(verse, pointed)
                    pieces += [(half, HALF_PAUSE_MS) for half in inner] + [(last, VERSE_PAUSE_MS)]
                pieces[-1] = (pieces[-1][0], STANZA_PAUSE_MS)
            else:
                pieces += [(chunk, STANZA_PAUSE_MS) for chunk in split_long(text)]
            if t == 0:
                first_ends = len(pieces) - 1
        doxology_next = n < len(groups) and groups[n][0] == "doxology"
        amen_next = n < len(groups) and groups[n][0] == "amen"
        closing = BEFORE_DOXOLOGY_MS if doxology_next else BEFORE_AMEN_MS if amen_next else LINKING_PAUSE_MS.get(kind, PART_PAUSE_MS)
        # A psalm ends with its closing antiphon, or, when that is left out, with its doxology or last verse.
        ends_psalm = kind in ENDS_PSALM and n < len(groups) and n not in closes and not doxology_next
        if ends_psalm or n < len(groups) and groups[n][0] == "our_father":
            closing += BREATH_MS
        pieces[-1] = (pieces[-1][0], closing)
        if n - 1 in closes:
            text, pause = pieces[first_ends]
            pieces[first_ends] = (text, max(pause, LINKING_PAUSE_MS["antiphon"]) + BREATH_MS)
        for i, (text, pause) in enumerate(pieces, 1):
            for word, said in SAID_AS:
                text = word.sub(said, text)
            section = {"id": f"{n:02d}_{kind}" + (f"_{i}" if len(pieces) > 1 else ""),
                       "type": kind, "voice": "cantor", "raw_text": text}
            section["pause_after_ms"] = pause
            sections.append(section)
    return sections


def fetch(date: str) -> dict:
    request = urllib.request.Request(
        API,
        data=json.dumps({"query": QUERY, "variables": {"date": date}}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        answer = json.load(response)
    # The feed can answer 200 with errors and no data.
    liturgy = (answer.get("data") or {}).get("liturgyWithMemories")
    if answer.get("errors") or not liturgy:
        raise ValueError(f"the feed returned no liturgy for {date}: {str(answer.get('errors'))[:200]}")
    return liturgy


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", required=True, help="YYYY-MM-DD")
    parser.add_argument("--hour", choices=sorted(HOURS), default="laudes")
    parser.add_argument("--output", type=Path, help="default: data/liturgy/<date>-<hour>.json; not for missa, which is several files")
    args = parser.parse_args(argv)
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.date):
        parser.error("--date must be YYYY-MM-DD")
    if args.hour == "missa" and args.output:
        parser.error("--output cannot be used with missa")
    try:
        for data in recordings(fetch(args.date), args.date, args.hour):
            output = args.output or Path(f"data/liturgy/{args.date}-{data['hour']}.json")
            write_json(output, data)
            print(f"{len(data['sections'])} sections -> {output}")
    except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
