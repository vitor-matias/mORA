import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatISODate } from './format';
import { fetchDailyLiturgy, getDefaultMassDate, onePrayer } from './liturgy';

const store = new Map<string, string>();
const day = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return formatISODate(d);
};
const answer = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
const mass = (date: string) => ({
    data: { liturgyWithMemories: { date, masses: [{ title: 'Missa', date, text: '<p>Leitura</p>' }], memories: [] } },
});

beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
        get length() { return store.size; },
        key: (i: number) => [...store.keys()][i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('fetchDailyLiturgy', () => {
    // GraphQL reports failures with HTTP 200; that used to read as "no Mass".
    it('treats a GraphQL error as an outage, not as a day without Mass', async () => {
        vi.stubGlobal('fetch', answer({ errors: [{ message: 'resolver failed' }], data: null }));
        await expect(fetchDailyLiturgy(day(0))).rejects.toThrow('resolver failed');
    });

    // An entry without massDate is a cache miss (see readLiturgyCache), so
    // the fetch runs and the fallback is what returns it.
    it('falls back to the cached day on a GraphQL error', async () => {
        store.set(`mora_liturgy_${day(0)}`, JSON.stringify({
            date: day(0), saintOfDay: 'Missa', htmlContent: '<p>Leitura</p>', memories: [],
        }));
        const failing = answer({ errors: [{ message: 'x' }] });
        vi.stubGlobal('fetch', failing);
        expect((await fetchDailyLiturgy(day(0)))?.htmlContent).toBe('<p>Leitura</p>');
        expect(failing).toHaveBeenCalled();
    });

    it('keeps every Mass of the day, and fetches again a day cached with only one', async () => {
        store.set(`mora_liturgy_${day(0)}`, JSON.stringify({
            date: day(0), massDate: day(0), saintOfDay: 'Missa', htmlContent: '<p>Leitura</p>', memories: [],
        }));
        const body = mass(day(0));
        body.data.liturgyWithMemories.masses.push({ title: 'Missa da Noite', date: day(0), text: '<p>Noite</p>' });
        const fetching = answer(body);
        vi.stubGlobal('fetch', fetching);
        const expected = [{ title: 'Missa da Noite', text: '<p>Noite</p>' }];
        expect((await fetchDailyLiturgy(day(0)))?.otherMasses).toEqual(expected);
        expect((await fetchDailyLiturgy(day(0)))?.otherMasses).toEqual(expected);
        expect(fetching).toHaveBeenCalledTimes(1);
    });

    it('drops cached days more than a week ahead, but keeps the one just opened', async () => {
        for (const offset of [-1, 0, 7, 20, 30]) {
            vi.stubGlobal('fetch', answer(mass(day(offset))));
            await fetchDailyLiturgy(day(offset));
        }
        const cached = [...store.keys()].map((k) => k.replace('mora_liturgy_', '')).sort();
        expect(cached).toEqual([day(-1), day(0), day(7), day(30)].sort());
    });
});

describe('getDefaultMassDate', () => {
    it.each([
        ['2026-12-19T15:59', '2026-12-19'],
        ['2026-12-19T16:00', '2026-12-20'], // an ordinary Saturday: Sunday's
        ['2026-12-24T20:59', '2026-12-24'],
        ['2026-12-24T21:00', '2026-12-25'], // the Night Mass
        ['2022-12-24T18:00', '2022-12-24'], // Saturdays with a vigil of their own
        ['2022-12-24T21:00', '2022-12-25'],
        ['2025-06-28T18:00', '2025-06-28'],
        ['2026-04-04T21:00', '2026-04-04'], // the Easter Vigil
        ['2026-05-23T18:00', '2026-05-23'], // Pentecost's
    ])('at %s is %s', (now, date) => {
        expect(formatISODate(getDefaultMassDate(new Date(now)))).toBe(date);
    });
});

describe('onePrayer', () => {
    const heading = '<h3><span style="color: #ff0000;">Oração</span></h3>';
    const rubric = '<span style="color: #ff0000;">Nas solenidades que não coincidem com o domingo:';
    const end = '<p>V. O Senhor</p>';
    // The two shapes the source has been seen to use: rubric alone, or sharing the prayer's paragraph.
    const shapes = [
        `${heading}<p class="p1">Primeira.</p>\n<p class="p1">${rubric}</span></p>\n<p class="p2">Visitai.</p>\n${end}`,
        `${heading}<p>Primeira.</p>\n<p>&nbsp;</p>\n<p class="p5">${rubric}<br />\n </span>Visitai.</p>\n${end}`,
    ];
    it.each(shapes)('keeps only the prayer of the day', (html) => {
        const sunday = onePrayer(html, true);
        expect(sunday).toContain('Primeira.');
        expect(sunday).not.toMatch(/Visitai|solenidades/);
        const solemnity = onePrayer(html, false);
        expect(solemnity).toContain('Visitai.');
        expect(solemnity).not.toMatch(/Primeira|solenidades/);
        expect(solemnity).toContain(end);
    });
});

describe('fetchDailyLiturgy Completas', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    const text = '<h3><span>Oração</span></h3><p>Primeira.</p><p><span>Nas solenidades que não coincidem com o domingo:</span></p><p>Visitai.</p>';
    it.each([
        ['2026-12-25', 'Compl. dep. Vésp. II', 'Visitai.'],
        ['2026-12-26', 'Compl. dep. Vésp. I', 'Primeira.'],
    ])('on %s (%s) prays only %s', async (date, title, prayer) => {
        // Split across verses, to match only once joined.
        const cut = text.indexOf('<p><span>Nas');
        const verses = [{ id: '2', order: 2, text: text.slice(cut) }, { id: '1', order: 1, text: text.slice(0, cut) }];
        const day = { date, masses: [{ title: 'x', date, text: '' }], memories: [{ parts: [{ title, order: 1, verses }] }] };
        vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 });
        vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ data: { liturgyWithMemories: day } }) }));
        const html = (await fetchDailyLiturgy(date))!.memories[0].parts[0].verses[0].text;
        expect(html).toContain(prayer);
        expect(html).not.toContain(prayer === 'Visitai.' ? 'Primeira.' : 'Visitai.');
    });
});
