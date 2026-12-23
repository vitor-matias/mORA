import DOMPurify from "dompurify";

/**
 * Turns the liturgy API's loosely-marked-up Mass text into the semantic HTML
 * the reading view styles and navigates:
 *
 *   extractReadings()   — slice the readings out of a full missal text
 *   enrichReadingHtml() — sanitize, fold commentaries away, add the classes
 *                         and anchor ids the stylesheet and TOC rely on
 *
 * The upstream markup is inconsistent day to day (labels in <b> or <strong>,
 * refrains wrapped in <em> or bare, "Ou:" alternatives inline or in their own
 * paragraph), so most of what follows is shape-tolerance.
 */

// Labels that open a liturgical reading section. "IV" comes before the
// shorter numerals — tried the other way round it matches the "I" of a
// "LEITURA IV" header — and the whole label ends on a word boundary, so
// what the match spans is the label and nothing of the reference.
// The Sequence is the hymn a few solemnities sing between the second
// reading and the Alleluia (Easter, Pentecost, Corpus Christi, and ad
// libitum on Our Lady of Sorrows); the accent is optional because upstream
// drops diacritics from a label now and then.
const SECTION_LABEL_RE = /^(LEITURA\s+(IV|I{1,3})|SALMO RESPONSORIAL|SEQU[EÊ]NCIA|EVANGELHO|ALELUIA|ACLAMAÇÃO)\b/i;
const SEQUENCE_RE = /^SEQU[EÊ]NCIA\b/i;
// Lines that close a reading ("Palavra do Senhor.", "Palavra da salvação.").
const ENDING_RE = /^Palavra (do Senhor|da salvação|do Evangelho)/i;
// The same with nothing after it. Away from the end of a paragraph the whole line
// has to match: a prophet's text can open with the same words.
const ENDING_LINE_RE = /^Palavra (do Senhor|da salvação|do Evangelho)\.?$/i;
// First line of a reading body paragraph — the scripture source attribution.
// The Easter Vigil prints the sign of the cross made there as a "+" before it.
const SOURCE_RE = /^(?:\+\s*)?(Leitura (do|da|de|aos|ao)|Do Livro|Da Carta|Do Profeta|Dos Actos|Do Apocalipse|Da Primeira|Da Segunda|Da Terceira|Evangelho de Nosso Senhor)/i;

// ── Responsorial-psalm refrain block ────────────────────────────────────
// "Refrão: … Repete-se", optionally followed by "Ou:" alternatives, all
// laid out as <br>-separated lines.
const REFRAIN_RE = /^Refrão:\s*/i;
const ALT_RE = /^Ou:\s*/i;
// The rubric that closes a refrain; it also shows up on a line of its own.
const REPEATS_RE = /\s*Repete-se\.?\s*$/i;
// A response reference the API sometimes breaks onto its own line, spacing
// and all: "(R. 33a ou Aleluia)", "(R . 97a )".
const RESPONSE_REF_RE = /^\(\s*R\s*\..*\)$/i;

function normalizeLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** An element's text, split at its <br>s and with blank lines dropped. */
function elementLines(el: Element): string[] {
    const lines: string[] = [];
    let line = '';
    for (const node of Array.from(el.childNodes)) {
        if (node.nodeName === 'BR') {
            lines.push(line);
            line = '';
            continue;
        }
        line += node.textContent ?? '';
    }
    lines.push(line);
    return lines.map(normalizeLine).filter(Boolean);
}

/**
 * Reads a refrain block into the refrain itself plus any "Ou:" alternatives.
 * A refrain runs until "Repete-se" (which the missal prints once per
 * response, so the flag covers the whole block); anything after that rubric
 * that isn't another "Ou:" is body text the API spilled into the block, and
 * comes back as `trailing` for the caller to re-emit.
 */
export function parseRefrainBlock(lines: string[]): { refrains: string[]; repeats: boolean; trailing: string[] } {
    const refrains: string[] = [];
    const trailing: string[] = [];
    let repeats = false;
    let closed = false; // the refrain being read hit its "Repete-se"

    for (const line of lines) {
        if (ALT_RE.test(line)) {
            refrains.push(line.replace(ALT_RE, ''));
            closed = false;
        } else if (closed) {
            trailing.push(line);
            continue;
        } else if (refrains.length === 0) {
            refrains.push(line.replace(REFRAIN_RE, ''));
        } else {
            refrains[refrains.length - 1] += ` ${line}`;
        }

        const current = refrains[refrains.length - 1];
        if (REPEATS_RE.test(current)) {
            refrains[refrains.length - 1] = current.replace(REPEATS_RE, '');
            repeats = true;
            closed = true;
        }
    }

    return { refrains: refrains.map((r) => r.trim()).filter(Boolean), repeats, trailing };
}

// Canonical section IDs for stable TOC anchor links.
const SECTION_ID_MAP: Array<[RegExp, string]> = [
    [/^LEITURA\s+I$/i,          'leitura-i'],
    [/^LEITURA\s+III/i,          'leitura-iii'], // before II — "III" also starts with "II"
    [/^LEITURA\s+II/i,           'leitura-ii'],
    [/^SALMO\s+RESPONSORIAL/i,   'salmo'],
    [SEQUENCE_RE,                'sequencia'],
    [/^EVANGELHO/i,              'evangelho'],
];

function slugify(label: string): string {
    return label
        .toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip combining accents
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
}

function getSectionId(label: string): string {
    return SECTION_ID_MAP.find(([re]) => re.test(label))?.[1] ?? slugify(label);
}

// Display label for the TOC: reading headers are ALL-CAPS in the source
// ("LEITURA I") and want title-case with Roman numerals kept uppercase.
function readingDisplayLabel(label: string): string {
    return label
        .toLowerCase()
        .split(/\s+/)
        .map((w) => (/^(i{1,3}|iv)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
        .join(' ');
}

/**
 * Rebuilds a paragraph's first line as "<strong>LABEL</strong> reference"
 * when that line opens with a section label but the markup doesn't say so.
 *
 * The header pass below keys off a leading <strong>/<b> holding the whole
 * label, and upstream doesn't always oblige: some days carry no emphasis at
 * all, others cut the bold across the label ("<strong>SALMO</strong>
 * RESPONSORIAL Salmo 94 (95)"). Those sections used to fall through as body
 * text — no TOC chip, no refrain box, the psalm printed as a wall of prose.
 *
 * Only an ALL-CAPS label counts, which is how the missal prints its headers;
 * that keeps the Gospel's own attribution line ("Evangelho de Nosso Senhor
 * Jesus Cristo…") and a bare "Aleluia." refrain out of the header pass.
 */
function normalizeSectionLabel(doc: Document, p: Element): void {
    const firstEl = p.children[0];
    if ((firstEl?.tagName === 'STRONG' || firstEl?.tagName === 'B')
        && SECTION_LABEL_RE.test(firstEl.textContent?.trim() ?? '')) return;

    // The first line is everything up to the paragraph's first <br>.
    const lineNodes: ChildNode[] = [];
    for (const node of Array.from(p.childNodes)) {
        if (node.nodeName === 'BR') break;
        lineNodes.push(node);
    }

    const line = normalizeLine(lineNodes.map((n) => n.textContent ?? '').join(''));
    const match = line.match(SECTION_LABEL_RE);
    if (!match) return;
    // The Sequence is the one label allowed in mixed case: where it is
    // optional (Our Lady of Sorrows) the missal prints it as an italic
    // rubric, "Sequência", and no body line ever opens with that word.
    if (match[0] !== match[0].toUpperCase() && !SEQUENCE_RE.test(match[0])) return;

    // Flatten the line: the label into its own <strong>, the scripture
    // reference after it as plain text for the header pass to wrap.
    lineNodes.forEach((n) => p.removeChild(n));
    const rest = line.slice(match[0].length);
    if (rest) p.prepend(doc.createTextNode(rest));
    const label = doc.createElement('strong');
    label.textContent = match[0];
    p.prepend(label);
}

/**
 * Lays out a Sequence header. Unlike a reading, the Sequence has no
 * scripture reference and no «title»: what shares the label's line is at most
 * a rubric ("(ad libitum)"), and what follows the first <br> is the hymn
 * itself, one verse per line. The title fold the other headers get would run
 * every verse into a single italic line, so the hymn is handed back to a
 * paragraph of its own, line breaks and all, and the rubric takes the
 * reference's place under the label.
 */
function splitSequenceHeader(doc: Document, p: Element, labelEl: Element): void {
    // The rubric may share the label's bold ("<strong>SEQUÊNCIA (ad
    // libitum)</strong>"): only the label itself belongs in the pill.
    const labelText = normalizeLine(labelEl.textContent ?? '');
    const labelMatch = labelText.match(SEQUENCE_RE);
    const inlineRubric = labelMatch ? labelText.slice(labelMatch[0].length) : '';
    if (labelMatch && inlineRubric.trim()) labelEl.textContent = labelMatch[0];

    const nodes = Array.from(p.childNodes).filter((n) => n !== labelEl);
    const brIdx = nodes.findIndex((n) => n.nodeName === 'BR');
    const lineNodes = brIdx === -1 ? nodes : nodes.slice(0, brIdx);
    const hymnNodes = brIdx === -1 ? [] : nodes.slice(brIdx + 1);

    const rubric = normalizeLine([inlineRubric, ...lineNodes.map((n) => n.textContent ?? '')].join(' '));
    lineNodes.forEach((n) => p.removeChild(n));
    if (brIdx !== -1) p.removeChild(nodes[brIdx]);
    if (rubric) {
        const span = doc.createElement('span');
        span.className = 'reading-ref';
        span.textContent = rubric;
        p.appendChild(span);
    }

    const hymn = doc.createElement('p');
    hymnNodes.forEach((n) => hymn.appendChild(n)); // moves them out of the header
    if (hymn.textContent?.trim()) p.after(hymn);
}

/**
 * Adds semantic CSS classes and anchor IDs to the reading HTML so the
 * stylesheet renders proper typographic hierarchy and the TOC can navigate:
 *
 *   .reading-section-header[id]  — the LEITURA / SALMO / EVANGELHO line
 *     .reading-label              — the ALL-CAPS section name
 *     .reading-ref                — the scripture reference
 *     .reading-title              — the descriptive title in «»
 *   .reading-source               — "Leitura do Livro do Êxodo" attribution
 *   .reading-ending               — "Palavra do Senhor." / "Palavra da salvação."
 */
function enrichReadingTypography(doc: Document): void {
    // Header lines as Pass 2 split them, for Pass 3 to read the psalm refrain
    // back out of — the flattened .reading-title has lost the line breaks the
    // refrain and its "Ou:" alternatives are separated by.
    const headerLines = new Map<Element, string[]>();

    // ── Pass 1: split "Palavra do Senhor." out of body paragraphs ───────
    doc.querySelectorAll('p').forEach((p) => {
        const nodes = Array.from(p.childNodes);
        let lastBrIdx = -1;
        for (let i = nodes.length - 1; i >= 0; i--) {
            if (nodes[i].nodeName === 'BR') { lastBrIdx = i; break; }
        }
        if (lastBrIdx === -1) {
            // The Easter Vigil gives the closing line a paragraph of its own.
            if (ENDING_LINE_RE.test(normalizeLine(p.textContent ?? ''))) p.className = 'reading-ending';
            return;
        }

        // Usually the last line; Easter Sunday runs rubrics on after it.
        const endingIdx = nodes.map((n, i) => {
            if (n.nodeType !== Node.TEXT_NODE) return false;
            const line = n.textContent?.trim() ?? '';
            if (i > lastBrIdx) return ENDING_RE.test(line);
            return nodes[i - 1]?.nodeName === 'BR' && nodes[i + 1].nodeName === 'BR' && ENDING_LINE_RE.test(line);
        }).lastIndexOf(true);
        if (endingIdx === -1) return;
        const endingNode = nodes[endingIdx];

        p.removeChild(nodes[endingIdx > lastBrIdx ? lastBrIdx : endingIdx - 1]);
        p.removeChild(endingNode);

        const endingP = doc.createElement('p');
        endingP.className = 'reading-ending';
        endingP.textContent = (endingNode.textContent ?? '').trim();
        if (endingIdx < lastBrIdx) {
            const rubrics = doc.createElement('p');
            nodes[endingIdx + 1].remove(); // the <br> that closed the line
            rubrics.append(...nodes.slice(endingIdx + 2));
            p.after(rubrics);
        }
        p.after(endingP);
    });

    // ── Pass 2: section headers, source lines ────────────────────────────
    doc.querySelectorAll('p').forEach((p) => {
        normalizeSectionLabel(doc, p);

        const firstEl = p.children[0] as HTMLElement | undefined;
        const label = firstEl?.textContent?.trim() ?? '';

        // Solemnities sometimes arrive with the whole Mass in <b> rather than
        // <strong> (Corpus Christi, Sacred Heart). Either tag opens a reading
        // section; the <b> branch below only ever sees the prayer headers,
        // whose labels don't match SECTION_LABEL_RE.
        if ((firstEl?.tagName === 'STRONG' || firstEl?.tagName === 'B') && SECTION_LABEL_RE.test(label)) {
            p.classList.add('reading-section-header');
            p.id = getSectionId(label);
            // The Sequence chip reads "Sequência" whatever rubric upstream
            // folds into its bold ("SEQUÊNCIA (ad libitum)").
            p.setAttribute('data-toc-label', SEQUENCE_RE.test(label) ? 'Sequência' : readingDisplayLabel(label));
            firstEl.classList.add('reading-label');

            if (SEQUENCE_RE.test(label)) {
                splitSequenceHeader(doc, p, firstEl);
                return;
            }

            // Split the header at its <br>s: what precedes the first one is
            // the scripture reference, the rest are title lines (the <br>s
            // themselves go, so block/inline mixing can't add ghost lines).
            const isPsalm = /^SALMO/i.test(label);
            let seenBr = false;
            let line = '';
            const titleLines: string[] = [];
            const toRemove: ChildNode[] = [];

            for (const node of Array.from(p.childNodes)) {
                if (node === firstEl) continue;
                if (node.nodeName === 'BR') {
                    if (seenBr) titleLines.push(line);
                    line = '';
                    seenBr = true;
                    toRemove.push(node); // strip <br> from the header
                    continue;
                }
                if (!seenBr) {
                    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
                        const span = doc.createElement('span');
                        span.className = 'reading-ref';
                        span.textContent = node.textContent;
                        node.replaceWith(span);
                    }
                    continue;
                }
                // Inline markup counts as part of a psalm header's lines:
                // refrains arrive wrapped in <em>/<strong>, and skipping
                // elements stranded that text up here while the refrain
                // below rendered empty. Other headers leave their elements
                // (a long <em> in one is a commentary, not a title) and the
                // whitespace spacing them out exactly where they are.
                if (!isPsalm && (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim())) continue;
                line += node.textContent ?? '';
                toRemove.push(node);
            }
            if (seenBr) titleLines.push(line);

            toRemove.forEach((n) => n.parentNode?.removeChild(n));

            const lines = titleLines.map(normalizeLine).filter(Boolean);
            if (lines.length > 0) {
                headerLines.set(p, lines);
                const titleSpan = doc.createElement('span');
                titleSpan.className = 'reading-title';
                titleSpan.textContent = lines.join(' ');
                p.appendChild(titleSpan);
            }
            return;
        }

        // Prayer / Mass-part headers (full missal only): "Antífona de entrada",
        // "Oração coleta", "Oração sobre as oblatas", "Prefácio", etc. These use
        // a <b> heading followed by <br>; the reading sections above have first
        // claim on <b>, so what reaches here is only ever a Mass part.
        const hasBrInP = Array.from(p.childNodes).some((n) => n.nodeName === 'BR');
        if (firstEl?.tagName === 'B' && hasBrInP && label.length > 0 && label.length <= 48) {
            p.classList.add('reading-prayer-header');
            p.id = getSectionId(label);
            p.setAttribute('data-toc-label', label);
            firstEl.classList.add('reading-prayer-label');

            // The label is display:block; drop the <br> right after it (and any
            // whitespace text node between) so it doesn't add an empty line.
            let n = firstEl.nextSibling;
            while (n && n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()) {
                const next = n.nextSibling;
                n.parentNode?.removeChild(n);
                n = next;
            }
            if (n && n.nodeName === 'BR') n.parentNode?.removeChild(n);
            return;
        }

        // Source attribution ("Leitura do Livro do Êxodo")
        const firstChild = p.firstChild;
        const hasBr = Array.from(p.childNodes).some((n) => n.nodeName === 'BR');
        if (hasBr && firstChild?.nodeType === Node.TEXT_NODE
            && SOURCE_RE.test(firstChild.textContent?.trim() ?? '')) {
            // Long attributions arrive split by <br> ("Leitura da Primeira
            // Epístola do apóstolo São Paulo<br>aos Coríntios"). Absorb
            // continuation lines — they start lowercase, unlike the body
            // ("Irmãos:", "Naqueles dias", …) — so the dashed rule doesn't
            // cut the attribution mid-sentence.
            const parts = [firstChild.textContent ?? ''];
            let n = firstChild.nextSibling;
            while (
                n?.nodeName === 'BR' &&
                n.nextSibling?.nodeType === Node.TEXT_NODE &&
                /^[a-záàâãéêíóôõúç]/.test(n.nextSibling.textContent?.trim() ?? '')
            ) {
                const textNode = n.nextSibling;
                parts.push((textNode.textContent ?? '').trim());
                const after = textNode.nextSibling;
                p.removeChild(n);
                p.removeChild(textNode);
                n = after;
            }
            const span = doc.createElement('span');
            span.className = 'reading-source';
            span.textContent = parts.join(' ').replace(/\s+/g, ' ').trim();
            firstChild.replaceWith(span);
        }
    });

    // ── Pass 3: surface the responsorial-psalm refrain ───────────────────
    doc.querySelectorAll('p.reading-section-header').forEach((header) => {
        const label = header.querySelector('.reading-label')?.textContent ?? '';
        if (!/^SALMO/i.test(label)) return;

        // The refrain block arrives as <br>-separated lines, either inside
        // the header ("(R. 97a) Refrão: … Repete-se") or as its own plain
        // paragraph right after it on days where the API keeps them apart.
        // Either way, lift the whole block into one highlighted box.
        let block: string[] = [];
        const lines = headerLines.get(header) ?? [];
        const refrainIdx = lines.findIndex((l) => REFRAIN_RE.test(l));
        if (refrainIdx >= 0) {
            block = lines.slice(refrainIdx);

            // Rebuild the small title from what is left, handing a "(R. 8bc)"
            // continuation line back to the reference it was split from
            // rather than showing it as the reading's descriptive title.
            const rest = lines.slice(0, refrainIdx);
            const refPart = rest.filter((l) => RESPONSE_REF_RE.test(l));
            const titlePart = rest.filter((l) => !RESPONSE_REF_RE.test(l));
            const refSpan = header.querySelector('.reading-ref');
            if (refSpan && refPart.length > 0) {
                refSpan.textContent = `${(refSpan.textContent ?? '').trimEnd()} ${refPart.join(' ')}`;
            }
            const title = header.querySelector('.reading-title');
            if (titlePart.length > 0) {
                if (title) title.textContent = titlePart.join(' ');
            } else {
                title?.remove();
            }
        } else {
            const next = header.nextElementSibling;
            if (next?.tagName === 'P' && next.classList.length === 0) {
                const nextLines = elementLines(next);
                if (REFRAIN_RE.test(nextLines[0] ?? '')) {
                    block = nextLines;
                    next.remove();
                }
            }
        }

        // Extra "Ou:" refrains sometimes get a paragraph of their own — the
        // Easter octave gives Sunday II three responses this way.
        let sibling = header.nextElementSibling;
        while (sibling?.tagName === 'P' && sibling.classList.length === 0) {
            const altLines = elementLines(sibling);
            if (!ALT_RE.test(altLines[0] ?? '')) break;
            block = block.concat(altLines);
            const after = sibling.nextElementSibling;
            sibling.remove();
            sibling = after;
        }

        if (block.length > 0) {
            const { refrains, repeats, trailing } = parseRefrainBlock(block);
            if (refrains.length > 0) {
                const refrainP = doc.createElement('p');
                refrainP.className = 'psalm-refrain';
                refrainP.append(`℟ ${refrains[0]}`);
                for (const alt of refrains.slice(1)) {
                    const altSpan = doc.createElement('span');
                    altSpan.className = 'psalm-refrain-alt';
                    altSpan.textContent = `Ou: ${alt}`;
                    refrainP.appendChild(altSpan);
                }
                if (repeats) {
                    const note = doc.createElement('span');
                    note.className = 'psalm-refrain-note';
                    note.textContent = 'Repete-se';
                    refrainP.appendChild(note);
                }
                header.after(refrainP);

                // Upstream occasionally runs the psalm's first stanza into the
                // refrain paragraph. Give it back its own lines instead of
                // burying it inside the highlighted box.
                if (trailing.length > 0) {
                    const stanza = doc.createElement('p');
                    trailing.forEach((l, i) => {
                        if (i > 0) stanza.appendChild(doc.createElement('br'));
                        stanza.append(l);
                    });
                    refrainP.after(stanza);
                }
            }
        }

        // Color the "Refrão" cue that closes each stanza
        let node = header.nextElementSibling;
        while (node && !node.classList.contains('reading-section-header')) {
            const last = node.lastChild;
            if (node.tagName === 'P' && !node.classList.contains('psalm-refrain')
                && last && last.nodeType === Node.TEXT_NODE && /Refrão\s*$/.test(last.textContent ?? '')) {
                last.textContent = (last.textContent ?? '').replace(/\s*Refrão\s*$/, ' ');
                const cue = doc.createElement('span');
                cue.className = 'psalm-cue';
                cue.textContent = '℟ Refrão';
                node.appendChild(cue);
            }
            node = node.nextElementSibling;
        }
    });

    // ── Pass 4: dedupe anchor ids ────────────────────────────────────────
    // Days with alternative readings repeat a section header (e.g. the
    // optional gospel on the memorial of Sts Martha, Mary and Lazarus gives
    // two EVANGELHO sections). Same id twice breaks the TOC: both chips
    // scroll to and highlight the first. Suffix repeat ids and tell the
    // labels apart by their scripture reference (book + chapter).
    const anchors = Array.from(doc.querySelectorAll<HTMLElement>('[id][data-toc-label]'));
    const idTotals = new Map<string, number>();
    anchors.forEach((h) => idTotals.set(h.id, (idTotals.get(h.id) ?? 0) + 1));
    const idSeen = new Map<string, number>();
    anchors.forEach((h) => {
        if ((idTotals.get(h.id) ?? 0) < 2) return;
        const base = h.id;
        const n = (idSeen.get(base) ?? 0) + 1;
        idSeen.set(base, n);
        if (n > 1) h.id = `${base}-${n}`;
        const ref = h.querySelector('.reading-ref')?.textContent?.split(',')[0].trim();
        const label = h.getAttribute('data-toc-label') ?? '';
        h.setAttribute('data-toc-label', ref ? `${label} (${ref})` : `${label} ${n}`);
    });
}

/**
 * The same markup with inline emphasis blanked out to spaces of equal length.
 * A label upstream cut across tags ("<strong>LEITURA</strong> I") then reads
 * as one string to match against, and — lengths being preserved — every index
 * into it still points at the same place in the original.
 */
function withoutInlineEmphasis(html: string): string {
    return html.replace(/<\/?(?:b|strong|em|i|span)\b[^>]*>/gi, (tag) => ' '.repeat(tag.length));
}

// The Alleluia verse, from its label to the Gospel header that closes it.
// ALL-CAPS only, so a psalm whose refrain is "Aleluia." can't swallow the
// rest of the psalm and the Gospel along with it. A Sequence also closes
// it: the missal prints the hymn before the Alleluia, but should upstream
// ever order them the other way round the hymn must not go with the verse.
// That one boundary is case-insensitive, spelt out letter by letter, since
// an optional Sequence is labelled "Sequência" (see SEQUENCE_RE) and the
// rest of the pattern must stay ALL-CAPS.
const ALLELUIA_RE = /<p>\s*(?:ALELUIA|ACLAMAÇÃO\s+ANTES\s+DO\s+EVANGELHO)\b[\s\S]*?(?=<p>\s*(?:EVANGELHO|[Ss][Ee][Qq][Uu][EeÊê][Nn][Cc][Ii][Aa])\b)/;

/**
 * Slices the readings out of a full missal text, dropping the prayers that
 * frame them and the Alleluia verse the reading view doesn't show. The
 * Sequence stays: it is part of the Liturgy of the Word, read or sung in
 * full, not a one-line acclamation.
 *
 * The emphasis around the labels is upstream's whim — <b> on some solemnities,
 * <strong> on most days, cut across the label or missing altogether — and
 * anchoring on any one of those shapes made those days miss the "LEITURA I"
 * start and fall back to the whole missal, prayers and all. So the markers
 * below run against the emphasis-blanked copy, which has none of it.
 */
export function extractReadings(html: string): string {
    const flat = withoutInlineEmphasis(html);

    const start = flat.search(/<p>\s*LEITURA\s+I\b/i);
    if (start === -1) return html;

    // What follows the Gospel is the offertory and on: stop at whichever
    // marker comes first.
    const endMatch = flat.slice(start).search(
        /<p>\s*(?:Oração\s+sobre\s+as\s+oblatas|Prefácio|Credo)\b|<p>\s*Diz-se\s+o\s+Credo/i
    );
    const end = endMatch !== -1 ? start + endMatch : html.length;

    // The Alleluia verse is found in the blanked copy and cut out of the
    // original, which keeps its markup.
    const readings = html.slice(start, end);
    const alleluia = flat.slice(start, end).match(ALLELUIA_RE);
    if (alleluia?.index === undefined) return readings;
    return readings.slice(0, alleluia.index) + readings.slice(alleluia.index + alleluia[0].length);
}

export function enrichReadingHtml(html: string): string {
    if (typeof DOMParser === 'undefined' || !html) return html;

    const safe = DOMPurify.sanitize(html);
    const doc = new DOMParser().parseFromString(safe, 'text/html');

    // An optional Sequence arrives italic from its label to its last stanza,
    // which is the shape a commentary has. Nothing between that label and
    // the next section is a commentary, so the fold below skips the span.
    let inSequence = false;
    doc.querySelectorAll('p').forEach((p) => {
        const text = normalizeLine(p.textContent ?? '');
        if (SEQUENCE_RE.test(text)) {
            inSequence = true;
            return;
        }
        const section = text.match(SECTION_LABEL_RE);
        if (section && section[0] === section[0].toUpperCase()) inSequence = false;
        if (inSequence) return;

        const directText = Array.from(p.childNodes)
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent || '')
            .join('')
            .trim();
        const childEls = Array.from(p.children);
        const allItalic = childEls.length > 0 &&
            childEls.every((c) => c.tagName === 'I' || c.tagName === 'EM');

        if (directText || !allItalic) return;

        const wrapper = doc.createElement('div');
        wrapper.className = 'reading-commentary collapsed';
        wrapper.innerHTML =
            '<button type="button" class="commentary-toggle" aria-expanded="false">' +
            '<span class="commentary-chevron" aria-hidden="true">▸</span>' +
            '<span>Comentário</span>' +
            '</button>' +
            '<div class="commentary-body"></div>';
        wrapper.querySelector('.commentary-body')!.appendChild(p.cloneNode(true));
        p.replaceWith(wrapper);
    });

    enrichReadingTypography(doc);
    return doc.body.innerHTML;
}

/** The day's Gospel heading: Palm Sunday's procession has another before the first reading. */
export function findGospelHeading(root: ParentNode): Element | undefined {
    const first = root.querySelector('#leitura-i');
    return Array.from(root.querySelectorAll('[id^="evangelho"]')).find(
        (h) => !first || first.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** The Gospel's closing line ("Palavra da salvação."), from its heading. */
export function findGospelEnding(heading: Element): Element | undefined {
    let el = heading.nextElementSibling;
    while (el && !el.matches('.reading-ending, .reading-section-header')) el = el.nextElementSibling;
    return el?.matches('.reading-ending') ? el : undefined;
}

export interface Gospel {
    reference: string;
    title: string;
    /** The proclaimed text, without the commentary the missal prints before it. Sanitized. */
    html: string;
}

/** The Gospel alone, out of a day's full missal text; null when it cannot be told apart. */
export function extractGospel(html: string): Gospel | null {
    const doc = new DOMParser().parseFromString(enrichReadingHtml(extractReadings(html)), 'text/html');
    const heading = findGospelHeading(doc);
    const ending = heading && findGospelEnding(heading);
    if (!ending) return null;

    const body: Element[] = [];
    for (let el = heading.nextElementSibling; el && el !== ending; el = el.nextElementSibling) {
        if (!el.matches('.reading-commentary')) body.push(el);
    }
    const source = body.findIndex((el) => SOURCE_RE.test(normalizeLine(el.textContent ?? '')));
    const text = body.slice(Math.max(0, source));
    if (text.length === 0) return null;
    return {
        // Some Sundays offer a long and a short form; the first is the long one.
        reference: normalizeLine(heading.querySelector('.reading-ref')?.textContent ?? '').replace(/^–\s*Forma\s+\S+\s*/i, ''),
        title: normalizeLine(heading.querySelector('.reading-title')?.textContent ?? ''),
        html: [...text, ending].map((el) => el.outerHTML).join(''),
    };
}
