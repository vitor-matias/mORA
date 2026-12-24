import { formatISODate } from './format';
import { getDefaultMassDate, type DailyLiturgy } from './liturgy';

/** One of the Masses of a day: the vigil, the night, the dawn, the day… */
export interface DayMass {
    /** Its place in the feed, from 1; the recordings are named by it (mass_texts in scripts/audio/from_liturgy.py). */
    n: number;
    label: string;
    html: string;
}

// In the order they are celebrated, which is the order they are offered in.
const LABELS: [RegExp, string][] = [
    [/matutina/i, 'Manhã'],
    [/crismal/i, 'Crismal'],
    [/\bnoite\b/i, 'Noite'],
    [/\baurora\b/i, 'Aurora'],
    [/\bdia\b/i, 'Dia'],
    [/ceia do senhor/i, 'Ceia do Senhor'],
    [/vig[ií]lia/i, 'Vigília'],
    [/^primeira/i, '1.ª Missa'],
    [/^segunda/i, '2.ª Missa'],
    [/^terceira/i, '3.ª Missa'],
];

const HEADING_RE = /<h[1-6]\b[^>]*>(.*?)<\/h[1-6]>/gis;
const NAMES_MASS_RE = /^(?:(?:primeira|segunda|terceira)\s+)?missa\b/i;

const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ').trim();

/**
 * One text of the feed can hold several Masses (24 December, All Souls): a new
 * one starts at a heading that names a Mass, once the one before has had its
 * readings. mass_texts in scripts/audio/from_liturgy.py must cut the same way.
 */
function splitText(html: string): string[] {
    const out: string[] = [];
    let start = 0;
    for (const heading of html.matchAll(HEADING_RE)) {
        if (!NAMES_MASS_RE.test(plain(heading[1])) || !html.slice(start, heading.index).includes('LEITURA')) continue;
        out.push(html.slice(start, heading.index));
        start = heading.index;
    }
    return [...out, html.slice(start)];
}

/** What a text calls itself before its first reading: "Missa matutina", "MISSA DO DIA". */
function ownName(html: string): string {
    const opening = html.split('LEITURA', 1)[0];
    return [...opening.matchAll(/<(p|h[1-6])\b[^>]*>(.*?)<\/\1>/gis)]
        .map((block) => plain(block[2]))
        .find((text) => NAMES_MASS_RE.test(text) && text.length < 60) ?? '';
}

/** The day's Masses, in the order they are celebrated. Nearly always one. */
export function dayMasses(liturgy: Pick<DailyLiturgy, 'saintOfDay' | 'htmlContent' | 'otherMasses'>): DayMass[] {
    const found = [
        // The first title names the whole day, and at times the vigil that follows: not used.
        ...splitText(liturgy.htmlContent).map((html) => ({ html, name: ownName(html) })),
        ...(liturgy.otherMasses ?? []).flatMap(({ title, text }) =>
            splitText(text).map((html, i) => ({ html, name: i === 0 ? title : ownName(html) }))),
    ];
    const rank = LABELS.map(([, label]) => label);
    const used = new Set<string>();
    return found
        .map(({ html, name }, i) => {
            const n = i + 1;
            const known = LABELS.find(([re]) => re.test(name))?.[1] ?? 'Dia';
            const label = used.has(known) ? `Missa ${n}` : known;
            used.add(label);
            return { n, label, html, rank: rank.indexOf(known) };
        })
        // The feed has sent Masses with no text. Dropped only once numbered, so that the rest keep their recordings.
        .filter(({ html }) => html.trim())
        .sort((a, b) => a.rank - b.rank)
        .map(({ n, label, html }) => ({ n, label, html }));
}

// The hours at which each is the Mass to open on. The Night Mass also from the evening before (see getDefaultMassDate).
const HOURS: Record<string, [from: number, to: number]> = {
    'Crismal': [0, 13],
    'Noite': [0, 5],
    'Aurora': [5, 9],
    'Vigília': [16, 24],
};

/** The number of the Mass to open on: the one of this hour, otherwise the day's own. */
export function defaultMass(masses: DayMass[], dateStr: string, now: Date = new Date()): number {
    let found: DayMass | undefined;
    if (dateStr === formatISODate(getDefaultMassDate(now))) {
        // The evening before counts as the start of the day.
        const hour = dateStr === formatISODate(now) ? now.getHours() : 0;
        found = masses.find(({ label }) => HOURS[label] && hour >= HOURS[label][0] && hour < HOURS[label][1]);
    }
    const own = masses.find((m) => m.label === 'Dia') ?? masses.find((m) => m.n === 1);
    return (found ?? own ?? masses[0])?.n ?? 1;
}
