import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatISODate } from './format';
import { fetchDailyLiturgy, getDefaultMassDate } from './liturgy';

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
