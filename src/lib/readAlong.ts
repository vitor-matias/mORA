/**
 * Finding what a recording says in the text on screen. The recording's manifest (scripts/audio/daily.py) gives,
 * for each piece, when it is said and a fingerprint of its letters, never the words.
 */

interface Piece { start: number; end: number; letters: number; sum: number }

export interface Cues { seconds: number; pieces: Piece[] }

/** A stretch of the page and when it is said. `repeat`: said again, further up than what was just read. */
export interface Passage { start: number; range: Range; repeat: boolean }

/** The timings in a manifest, or null: recordings made before there were any do not have them. */
export function readCues(manifest: unknown): Cues | null {
    const { seconds, tracks } = (manifest ?? {}) as { seconds?: unknown; tracks?: unknown };
    if (typeof seconds !== 'number' || !Array.isArray(tracks)) return null;
    const timed = tracks.every((t) => [t?.start, t?.end, t?.letters, t?.sum].every((n) => typeof n === 'number'));
    return timed ? { seconds, pieces: tracks } : null;
}

const LETTER = /[\p{L}\p{N}]/u;
const MARK = /\p{M}/u;
const BLOCK = /^(?:P|DIV|H[1-6]|BR|HR|LI|UL|DETAILS|SUMMARY|BUTTON)$/;
// Printed, not said: the page's red markers (V., R., Ant.).
// A reading's header and commentary are never read, and its title often quotes the very words of the Alleluia.
// Only those headers: the Missal prints the Alleluia or Lent acclamation inside its own, which is therefore read.
const UNSAID = '.rubric, [style*="#ff0000" i], .reading-section-header:is([id^="leitura"], [id^="salmo"], [id^="evangelho"]), .reading-commentary';

interface PageText {
    codes: number[];
    /** Where each letter is. */
    nodes: Text[];
    offsets: number[];
    /** How many letters come before each edge of a word, and before each full stop, colon or the like. */
    edges: Set<number>;
    stops: Set<number>;
}

// The most letters a bracket may hold across paragraphs. One left open must not take a later one's closer and hide all between.
const ASIDE = 300;

function readPage(root: Node): PageText {
    const page: PageText = { codes: [], nodes: [], offsets: [], edges: new Set([0]), stops: new Set() };
    const edge = () => page.edges.add(page.codes.length);
    // How many letters came before a bracket still open. What is in brackets (a citation) is not said.
    let opened: { at: number; closer: string; paragraph: number } | null = null;
    let paragraph = 0;
    const dropBracketed = (from: number) => {
        page.codes.length = page.nodes.length = page.offsets.length = from;
        for (const set of [page.edges, page.stops]) for (const at of set) if (at > from) set.delete(at);
    };
    const visit = (node: Node) => {
        if (node instanceof Text) {
            Array.from(node.data).reduce((offset, char) => {
                for (const c of char.normalize('NFD').toLowerCase()) {
                    if (LETTER.test(c)) {
                        page.codes.push(c.codePointAt(0)!);
                        page.nodes.push(node);
                        page.offsets.push(offset);
                    } else if (!MARK.test(c)) {
                        edge();
                        // Within a paragraph the first one holds, as in the recording; a later paragraph's replaces one left open.
                        if (/[([]/.test(c) && opened?.paragraph !== paragraph) opened = { at: page.codes.length, closer: c === '(' ? ')' : ']', paragraph };
                        if (opened !== null && c === opened.closer) {
                            if (opened.paragraph === paragraph || page.codes.length - opened.at <= ASIDE) dropBracketed(opened.at);
                            opened = null;
                        }
                        if (/[.!?;:]/.test(c)) page.stops.add(page.codes.length);
                    }
                }
                return offset + char.length;
            }, 0);
            return;
        }
        if (node.nodeName === 'P') paragraph++;
        const apart = BLOCK.test(node.nodeName) || (node instanceof Element && node.matches(UNSAID));
        if (apart) edge();
        if (!(node instanceof Element && node.matches(UNSAID))) node.childNodes.forEach(visit);
        if (apart) edge();
    };
    visit(root);
    edge();
    return page;
}

/**
 * Every place in the page where each piece is printed, as whole words.
 * shortcut: the Passion prints who speaks (N, J, R) between the words, so most of it is not found or marked.
 */
function places(page: PageText, pieces: Piece[]): number[][] {
    // prefix[i] sums the first i letters, so the sum of any stretch is one subtraction.
    const prefix = [0], power = [1];
    for (const code of page.codes) {
        prefix.push((Math.imul(prefix[prefix.length - 1], 31) + code) | 0);
        power.push(Math.imul(power[power.length - 1], 31));
    }
    const edges = [...page.edges].sort((a, b) => a - b);
    const known = new Map<string, number[]>();
    return pieces.map(({ letters, sum }) => {
        const key = `${letters}:${sum}`;
        let found = known.get(key);
        if (!found) {
            found = letters === 0 ? [] : edges.filter((at) => page.edges.has(at + letters)
                && ((prefix[at + letters] - Math.imul(prefix[at], power[letters])) >>> 0) === sum);
            known.set(key, found);
        }
        return found;
    });
}

// A letter of text passed over costs this much of a letter found, so a lone "Amen" does not jump pages ahead.
const SKIP_COST = 0.01;
// How far up a repeated response or refrain may be from where the reading is, in letters.
const REPEAT_REACH = 1500;
// Shorter than "Aleluia" are "Amen" and "Oremos": where the page leaves them out, an earlier one is not the one said.
const SHORTEST_REPEAT = 7;

/**
 * Where each piece is on the page, or null. The page prints things that are not read (alternatives, comments) and
 * the voice repeats what is printed once, so taking the next match each time would lose its way: this picks the
 * matches, in reading order, that cover the most text.
 */
function align(found: number[][], pieces: Piece[]): ({ at: number; repeat: boolean } | null)[] {
    const chain: { piece: number; at: number; end: number; score: number; before: number }[] = [];
    let best = -1;
    found.forEach((starts, piece) => {
        const earlier = chain.length;
        for (const at of starts) {
            const { letters } = pieces[piece];
            let score = letters, before = -1;
            for (let i = 0; i < earlier; i++) {
                const total = chain[i].score + letters - (at - chain[i].end) * SKIP_COST;
                if (chain[i].end <= at && total > score) { score = total; before = i; }
            }
            chain.push({ piece, at, end: at + letters, score, before });
            if (best < 0 || score > chain[best].score) best = chain.length - 1;
        }
    });
    const result: ({ at: number; repeat: boolean } | null)[] = pieces.map(() => null);
    for (let i = best; i >= 0; i = chain[i].before) result[chain[i].piece] = { at: chain[i].at, repeat: false };
    let reached = 0;
    const said = new Set<number>();
    return result.map((match, piece) => {
        const { letters } = pieces[piece];
        if (match) {
            reached = match.at + letters;
            said.add(match.at);
            return match;
        }
        if (letters < SHORTEST_REPEAT) return null;
        const near = found[piece].filter((start) => start < reached && start > reached - REPEAT_REACH);
        // Where it was first said, over the same words in a verse.
        const at = near.find((start) => said.has(start)) ?? near.at(-1);
        return at === undefined ? null : { at, repeat: true };
    });
}

// A piece longer than this is followed sentence by sentence; a sentence shorter than MIN_SENTENCE joins the next.
const LONG_PIECE = 120;
const MIN_SENTENCE = 15;

/** What is said, in time order. A piece the page does not print has no passage. */
export function findPassages(root: Node, { pieces }: Cues): Passage[] {
    const page = readPage(root);
    return align(places(page, pieces), pieces).flatMap((match, n) => {
        if (!match) return [];
        const { start, end, letters } = pieces[n];
        const last = match.at + letters;
        const cuts = [match.at];
        if (letters > LONG_PIECE) {
            for (let i = match.at + MIN_SENTENCE; i <= last - MIN_SENTENCE; i++) {
                if (page.stops.has(i) && i - cuts[cuts.length - 1] >= MIN_SENTENCE) cuts.push(i);
            }
        }
        return cuts.map((from, i) => {
            const to = (cuts[i + 1] ?? last) - 1;
            const range = document.createRange();
            range.setStart(page.nodes[from], page.offsets[from]);
            // With the punctuation that closes it.
            const tail = /^.[\p{M}]*[^\s\p{L}\p{N}*†]*/u.exec(page.nodes[to].data.slice(page.offsets[to]))![0];
            range.setEnd(page.nodes[to], page.offsets[to] + tail.length);
            // shortcut: a sentence's time is guessed from its share of the letters, right to about a second.
            return { start: start + (end - start) * (from - match.at) / letters, range, repeat: match.repeat };
        });
    });
}

/** The passage being said at `time`: the last one begun, so it stays through a pause or words that are not printed. */
export function passageAt(passages: Passage[], time: number): Passage | undefined {
    return passages.filter((p) => p.start <= time + 0.25).at(-1);
}

/**
 * How far to move the page for the words at `box`, `through` (0–1) of the way said, on a screen `height` tall. As the
 * Bible app does: not at all while they are within the reading area, clear of the header and the player; once they are
 * not, far enough to bring them to its top. Words taller than the area go by the line being said.
 */
export function moveFor(box: { top: number; bottom: number }, through: number, height: number, covered = 0): number {
    const top = Math.max(height * 0.15, 120, covered + 16);
    const bottom = height - Math.max(height * 0.2, 170);
    const fits = box.bottom - box.top <= bottom - top;
    const point = fits ? box.top : box.top + through * (box.bottom - box.top);
    const inside = fits ? box.top >= top && box.bottom <= bottom : point >= top && point <= bottom;
    return inside ? 0 : point - top;
}
