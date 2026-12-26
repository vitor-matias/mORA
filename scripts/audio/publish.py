#!/usr/bin/env python3
"""Publish recorded Hours as podcast episodes: tags, chapters, show notes and the feed.

    uv run --no-project --with-requirements scripts/audio/requirements.txt \
        python scripts/audio/publish.py --date 2026-12-15 --hours laudes vesperas

Everything goes to public/audio/podcast/: <date>-<hour>-<hash>.mp3, its chapters in a .json of the same name,
the cover and feed.xml. With --upload (and R2_BUCKET set, see r2.py) it is also put in the bucket, the feed last.
The feed is its own record: an episode is added to the one already published, or replaces itself in it.
"""

import argparse
import hashlib
import html
import json
import os
import re
import sys
import urllib.error
import xml.etree.ElementTree as ET
from datetime import date, datetime, time, timedelta
from email.utils import format_datetime, parsedate_to_datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import r2
from from_liturgy import HOURS, confirmed_masses, fetch, parse, rubric, spoken, two_vespers, write_json
from generate_audio import REPO_ROOT
from master import CONFIG, ERRORS, asset, download, ffmpeg, liturgical_year, load_config, master_hour

ITUNES = "http://www.itunes.com/dtds/podcast-1.0.dtd"
PODCAST = "https://podcastindex.org/namespace/1.0"
ATOM = "http://www.w3.org/2005/Atom"
for prefix, uri in (("itunes", ITUNES), ("podcast", PODCAST), ("atom", ATOM)):
    ET.register_namespace(prefix, uri)
CHAPTERS_TYPE = "application/json+chapters"
LISBON = ZoneInfo("Europe/Lisbon")
# In the order they are prayed, which is the order they are listed in.
NAMES = {"leitura": "Ofício de Leitura", "laudes": "Laudes", "sexta": "Hora Intermédia",
         "vesperas": "Vésperas", "completas": "Completas",
         "vesperas-i": "Vésperas I"}  # last, so that adding it moved no published date
GOSPEL_CANTICLES = {"laudes": "Benedictus (Lc 1, 68-79)", "vesperas": "Magnificat (Lc 1, 46-55)",
                    "completas": "Nunc dimittis (Lc 2, 29-32)",
                    "vesperas-i": "Magnificat (Lc 1, 46-55)"}
WEEKDAYS = ("Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado", "Domingo")
MONTHS = ("janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro",
          "novembro", "dezembro")


def long_date(day: str) -> str:
    d = date.fromisoformat(day)
    return f"{WEEKDAYS[d.weekday()]}, {d.day} de {MONTHS[d.month - 1]} de {d.year}"


def citations(liturgy: dict, hour: str) -> list[str]:
    """The Scripture an Hour reads, as the feed cites it. Never the texts themselves, which are copyrighted."""
    parts = {p["title"]: p for p in liturgy["memories"][0]["parts"]}
    out: list[str] = []
    for titles in HOURS[hour]:
        title = next((t for t in titles if t in parts), None)
        if title is None:
            raise ValueError(f'the feed has no "{titles[0]}"')
        html = "".join(v["text"] for v in sorted(parts[title]["verses"], key=lambda v: v["order"] or 0))
        skipping = first_reading = False
        for tag, lines in parse(html):
            whole = " ".join("".join(text for line in lines for text, _, _ in line).split())
            heading = " ".join("".join(text for text, _, _ in lines[0]).split())
            if tag == "h3":
                skipping, first_reading = False, whole.startswith("Primeira leitura")
            if re.match(r"(?i)ou\b\s*(?:[–—:-]|$)", whole):
                skipping = True  # an alternative, which is not read
            if skipping:
                continue
            if found := re.match(r"Leitura breve\s+(.*\d.*)", heading):
                out.append(f"Leitura breve: {found[1]}")
            elif re.match(r"(?:Salmo|Cântico)\s.*\d", heading) and rubric(lines[0]) and not (hour == "completas" and "Lc 2" in heading):
                out.append(heading)
            elif first_reading and tag != "h3" and whole:
                source = " ".join(f"{spoken(lines[0])} {rubric(lines[0])}".split())
                if re.search(r"\d", rubric(lines[0])):
                    out.append(f"Primeira leitura: {source}")
                first_reading = False
    if hour in GOSPEL_CANTICLES:
        out.append(GOSPEL_CANTICLES[hour])
    return list(dict.fromkeys(out))


def day_name(liturgy: dict, day: str, hour: str) -> str:
    """"Quarta-feira da Semana IV do Advento", as the feed heads the Hour; the date where it has no heading."""
    parts = {p["title"]: p for p in liturgy["memories"][0]["parts"]}
    # Evening Hours may belong to the next day. The others are headed like Laudes, which the feed gets right:
    # it has headed a Saturday's Sexta "Sexta-feira". Compline's own heading is vague or missing.
    if hour == "completas" and hour_name(liturgy, hour).endswith("Vésperas I"):
        hour = "vesperas-i" if two_vespers(liturgy) else hour
    titles = HOURS["vesperas" if hour == "completas" else hour][0] if hour in ("vesperas", "vesperas-i", "completas") else ("Laudes",)
    part = next((parts[t] for t in titles if t in parts), {"verses": []})
    html = "".join(v["text"] for v in sorted(part["verses"], key=lambda v: v["order"] or 0))
    for tag, lines in parse(html):
        if tag == "h6":  # a line naming the printed volume may come before the one naming the day
            heading = " ".join("".join(t for line in lines for t, _, _ in line).split())
            names = [n for n in re.split(r"\s+[–—-]\s+", heading) if n.strip() and not re.match(r"(?i)Semana \S+ (?:do )?Saltério|Vol\.", n)]
            if names:
                return " – ".join(names)
    return long_date(day)


def hour_name(liturgy: dict, hour: str) -> str:
    """The Hour's name, saying which Vespers, or which Compline, where the feed tells them apart."""
    if hour in ("vesperas", "completas"):
        parts = {p["title"] for p in liturgy["memories"][0]["parts"]}
        title = next((t for t in HOURS[hour][0] if t in parts), "")  # the one that is recorded
        if title.endswith((" I", " II")):
            return title.replace("Compl. dep. Vésp.", "Completas depois de Vésperas")
    return NAMES[hour]


# The Hour as the app opens it from a link, whose routes come after "#/" (the "hora" a reminder opens, in pages/LiturgiaHoras.tsx).
APP_HOURS = {"leitura": "oficio", "sexta": "intermedia"}


def notes(liturgy: dict, day: str, hour: str, link: str) -> str:
    # The feed's title can end with the date, which the first line already gives.
    celebration = re.sub(r"\s*\(\d+ de \w+\)$", "", confirmed_masses(liturgy, day)[0]["title"].strip())
    app = f"{link.rstrip('/')}/#/liturgia-horas?hora={APP_HOURS.get(hour, hour)}"
    return "\n".join([f"{hour_name(liturgy, hour)} – {long_date(day)}", celebration,
                      "", "Nesta Hora:", *citations(liturgy, hour), "", f"Para rezar com o texto, na aplicação Oremus: {app}",
                      "Voz gerada por inteligência artificial."])


def tag(source: Path, output: Path, title: str, day: str, text: str, chapters: list[dict], show: dict, cover: Path | None) -> None:
    """Write the ID3v2 tags, the CHAP and CTOC frames and the cover, without touching the audio."""
    def escaped(value: str) -> str:
        return re.sub(r"([=;#\\\n])", r"\\\1", value)

    tags = {"title": title, "artist": show["author"], "album": show["title"], "date": day, "genre": "Podcast", "comment": text}
    lines = [";FFMETADATA1", *(f"{key}={escaped(value)}" for key, value in tags.items())]
    for chapter in chapters:
        lines += ["[CHAPTER]", "TIMEBASE=1/1000", f"START={round(chapter['start'] * 1000)}", f"END={round(chapter['end'] * 1000)}",
                  f"title={escaped(chapter['title'])}"]
    metadata = output.with_suffix(".txt")
    try:
        metadata.write_text("\n".join(lines) + "\n", encoding="utf-8")
        picture = ["-i", str(cover)] if cover else []
        shown = ["-map", "2:v", "-metadata:s:v", "title=Cover", "-metadata:s:v", "comment=Cover (front)",
                 "-disposition:v", "attached_pic"] if cover else []
        ffmpeg("-i", str(source), "-f", "ffmetadata", "-i", str(metadata), *picture, "-map", "0:a", *shown,
               "-map_metadata", "1", "-map_chapters", "1", "-c", "copy", "-id3v2_version", "3", str(output))
    finally:
        metadata.unlink(missing_ok=True)


def episode(liturgy: dict, day: str, hour: str, config: dict, public: Path) -> ET.Element:
    """Make an Hour's files and return its <item>."""
    show = config["show"]
    text = notes(liturgy, day, hour, show["link"])  # first: a day the feed does not confirm costs nothing
    mastered, chapters = master_hour(day, hour, config, public)
    title = f"{hour_name(liturgy, hour)} – {day_name(liturgy, day, hour)}"
    tagged = mastered.with_suffix(".tagged.mp3")
    tag(mastered, tagged, title, day, text, chapters, show, asset(config, "show", "covers", hour) or asset(config, "show", "cover"))
    # Named for its content, as a new version under an old name would go on being served from caches.
    digest = hashlib.sha256(tagged.read_bytes()).hexdigest()[:8]
    audio = mastered.with_name(f"{day}-{hour}-{digest}.mp3")
    for old in mastered.parent.glob(f"{day}-{hour}-????????.*"):
        old.unlink()
    os.replace(tagged, audio)
    mastered.unlink()
    write_json(audio.with_suffix(".json"), {"version": "1.2.0", "title": title, "chapters": [
        {"startTime": c["start"], "endTime": c["end"], "title": c["title"]} for c in chapters]})

    url = f"{config['audio_base'].rstrip('/')}/audio/podcast/{audio.name}"
    published = published_at(day, hour, show)
    item = ET.Element("item")

    def add(name: str, value: str | None = None, **attributes: str) -> None:
        ET.SubElement(item, name, attributes).text = value

    add("title", title)
    add("guid", f"oremus:{day}:{hour}", isPermaLink="false")
    add("pubDate", format_datetime(published))
    add("link", show["link"])
    add("description", text)
    add("enclosure", url=url, length=str(audio.stat().st_size), type="audio/mpeg")
    add(f"{{{ITUNES}}}duration", str(round(chapters[-1]["end"])))
    add(f"{{{ITUNES}}}episodeType", "full")
    add(f"{{{ITUNES}}}explicit", "false")
    add(f"{{{PODCAST}}}chapters", url=url.removesuffix(".mp3") + ".json", type=CHAPTERS_TYPE)
    return item


def published_items(text: bytes | None) -> list[ET.Element]:
    return ET.fromstring(text).findall("channel/item") if text else []


def files(item: ET.Element) -> set[str]:
    """The names of an episode's audio and chapters."""
    audio = item.find("enclosure").get("url").rsplit("/", 1)[1]
    return {audio, audio.removesuffix(".mp3") + ".json"}


def published_at(day: str, hour: str, show: dict) -> datetime:
    """When the Hour is prayed: until then the site leaves it out of the feed.

    The Hours a second apart, so that two set to the same time are still listed in order.
    """
    at = datetime.combine(date.fromisoformat(day), time.fromisoformat(show["times"][hour]), LISBON)
    return at + timedelta(seconds=list(NAMES).index(hour))


def as_html(text: str) -> str:
    """A description as apps read it: as HTML, where a new line is only a space. Lines after one ending in ":" are its list."""
    if text.startswith("<p>"):
        return text  # an episode already published this way
    out = []
    # A link ends before a quote, a bracket or the punctuation after it; the only entity inside one is &amp;.
    link = r"https://(?:[^\s&]|&amp;)+(?<![.,:;!?…)\]}»”’])"
    for block in re.sub(link, r'<a href="\g<0>">\g<0></a>', html.escape(text)).split("\n\n"):
        first, *rest = block.split("\n")
        out.append(f"<p>{first}</p>")
        if first.endswith(":") and rest:
            out.append(f"<ul>{''.join(f'<li>{line}</li>' for line in rest)}</ul>")
        else:
            out += [f"<p>{line}</p>" for line in rest]
    return "".join(out)


def feed(items: list[ET.Element], config: dict) -> bytes:
    """The whole feed: the newest first, each Hour once (the last given wins), as far back as keep_days."""
    show, folder = config["show"], f"{config['audio_base'].rstrip('/')}/audio/podcast"
    # Tércia and Noa are no longer episodes, and those already published leave the feed.
    items = [item for item in items if not (item.findtext("guid") or "").endswith((":tercia", ":noa"))]
    for item in items:  # episodes published before the times changed are dated again
        match = re.fullmatch(r"oremus:(\d{4}-\d\d-\d\d):([\w-]+)", item.findtext("guid") or "")
        if match and match[2] in show["times"]:
            day, hour = match.groups()
            if hour == "sexta":  # published as "Sexta" before
                for field in (item.find("title"), item.find("description")):
                    if field is not None:
                        field.text = re.sub(r"^Sexta (?=–)", "Hora Intermédia ", field.text or "")
            item.find("pubDate").text = format_datetime(published_at(day, hour, show))
            number = liturgical_year(day, hour) - 2026  # a season for each liturgical year, the first from Advent 2026
            if number > 0 and item.find(f"{{{ITUNES}}}season") is None:
                ET.SubElement(item, f"{{{ITUNES}}}season").text = str(number)
            if cover := asset(config, "show", "covers", hour):
                image = item.find(f"{{{ITUNES}}}image")
                if image is None:
                    image = ET.SubElement(item, f"{{{ITUNES}}}image")
                image.set("href", f"{folder}/cover-{hour}{cover.suffix}")
    for item in items:
        if (description := item.find("description")) is not None:
            description.text = as_html(description.text or "")
    when = {id(item): parsedate_to_datetime(item.findtext("pubDate")) for item in items}
    kept = sorted({item.findtext("guid"): item for item in items}.values(), key=lambda i: when[id(i)], reverse=True)
    if kept:
        oldest = when[id(kept[0])] - timedelta(days=show["keep_days"])
        kept = [item for item in kept if when[id(item)] > oldest]
    rss = ET.Element("rss", version="2.0")
    channel = ET.SubElement(rss, "channel")

    def add(name: str, value: str | None = None, parent: ET.Element = channel, **attributes: str) -> ET.Element:
        element = ET.SubElement(parent, name, attributes)
        element.text = value
        return element

    add("title", show["title"])
    add("link", show["link"])
    add("description", as_html(show["description"].strip()))
    add("language", show["language"])
    add(f"{{{ATOM}}}link", href=show["feed"], rel="self", type="application/rss+xml")
    add(f"{{{ITUNES}}}author", show["author"])
    if show.get("email"):  # where Spotify and Apple send the code that proves the podcast is ours
        owner = add(f"{{{ITUNES}}}owner")
        add(f"{{{ITUNES}}}name", show["author"], parent=owner)
        add(f"{{{ITUNES}}}email", show["email"], parent=owner)
    add(f"{{{ITUNES}}}type", "episodic")
    add(f"{{{ITUNES}}}explicit", "false")
    category, *inner = show["category"]
    outer = add(f"{{{ITUNES}}}category", text=category)
    for name in inner:
        add(f"{{{ITUNES}}}category", parent=outer, text=name)
    cover = asset(config, "show", "cover")
    if cover:
        add(f"{{{ITUNES}}}image", href=f"{folder}/cover{cover.suffix}")
    if kept:
        add("lastBuildDate", kept[0].findtext("pubDate"))
    channel.extend(kept)
    ET.indent(rss)
    return ET.tostring(rss, encoding="utf-8", xml_declaration=True)


def current_feed(config: dict, local: Path, upload: bool) -> bytes | None:
    """The feed to add to: the published one, or, when only trying things out here, the one on this disk."""
    if not upload and local.is_file():
        return local.read_bytes()
    try:
        return download(f"{config['audio_base'].rstrip('/')}/audio/podcast/feed.xml")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise  # any other answer does not mean there is none, and publishing would lose its episodes


def run(days: list[str], hours: list[str], config: dict, public: Path, upload: bool) -> list[str]:
    """Return one line per Hour that failed; the others are published all the same."""
    folder = public / "audio" / "podcast"
    folder.mkdir(parents=True, exist_ok=True)
    existing = current_feed(config, folder / "feed.xml", upload)
    items = published_items(existing)
    failures, made = [], []
    for day in days:
        try:
            liturgy = fetch(day)
        except ERRORS as error:
            failures.append(f"{day}: could not fetch ({error})")
            continue
        try:
            both = two_vespers(liturgy)
        except ERRORS:
            both = False  # a day this malformed fails Hour by Hour below
        wanted = [h for h in hours if both or h != "vesperas-i"]
        # It goes wherever Vespers go, so that asking for "vesperas" offers both.
        if both and "vesperas" in wanted and "vesperas-i" not in wanted:
            wanted.insert(wanted.index("vesperas") + 1, "vesperas-i")
        for hour in wanted:
            try:
                item = episode(liturgy, day, hour, config, public)
                audio = folder / item.find("enclosure").get("url").rsplit("/", 1)[1]
                if upload:
                    r2.push_file(audio, public)
                    r2.push_file(audio.with_suffix(".json"), public, CHAPTERS_TYPE)
                made.append(item)
                print(f"{day} {hour}: {audio}", flush=True)
            except ERRORS as error:
                failures.append(f"{day} {hour}: {error}")
    listed = len(items)
    if upload:
        # The clean-up of a full bucket deletes old episodes; the feed must not go on naming them.
        there = r2.names("audio/podcast")
        items = [item for item in items if there.issuperset(files(item))]
    whole = feed(items + made, config)
    # Also when only the settings changed; but never a first, empty feed.
    if made or len(items) < listed or existing is not None and whole != existing:
        (folder / "feed.xml").write_bytes(whole)
        sources = {"cover": asset(config, "show", "cover"), **{f"cover-{hour}": asset(config, "show", "covers", hour) for hour in NAMES}}
        covers = [folder / f"{name}{source.suffix}" for name, source in sources.items() if source]
        for path, source in zip(covers, filter(None, sources.values())):
            path.write_bytes(source.read_bytes())
        if upload:
            for path in [*covers, folder / "feed.xml"]:  # the feed last: it must not name what is not there yet
                r2.push_file(path, public)
    return failures


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--date", type=date.fromisoformat, help="first day, YYYY-MM-DD (default: today in Lisbon)")
    parser.add_argument("--days", type=int, default=1, choices=range(1, 32), metavar="1-31")
    parser.add_argument("--hours", nargs="+", choices=list(NAMES), default=list(NAMES))
    parser.add_argument("--config", type=Path, default=CONFIG)
    parser.add_argument("--upload", action="store_true", help="publish: put the episodes and the feed in the bucket")
    args = parser.parse_args(argv)
    if args.upload and not r2.enabled():
        parser.error("--upload needs R2_BUCKET and its keys (see r2.py)")
    first = args.date or datetime.now(LISBON).date()
    days = [(first + timedelta(days=n)).isoformat() for n in range(args.days)]
    try:
        failures = run(days, args.hours, load_config(args.config), REPO_ROOT / "public", args.upload)
    except (*ERRORS, ET.ParseError) as error:
        failures = [str(error)]
    for failure in failures:
        print(f"error: {failure}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
