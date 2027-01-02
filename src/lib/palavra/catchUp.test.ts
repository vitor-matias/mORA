// The result catch-up: which finished games get a second chance at the relays.
//
// The publish fired when a board is completed is one attempt over the network,
// and the network is a phone on a train. What decides whether a game reaches
// the daily board is therefore this function, not that attempt — so these run
// the real one, with the relay, the signer and the miner stubbed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatUTCDate } from '@/lib/format';
import { resultDTag } from './results';
import type { PalavraPlay } from '@/store/palavra';

const ME = 'a'.repeat(64);
const THEM = 'b'.repeat(64);

/** Who the signer would sign as right now. Mutable: an identity can be
    switched while a pass is in flight, which is one of the cases below. */
let signedIn = ME;

const relayPublish = vi.fn();
// Relays hold nothing unless a case says so.
const queryRead = vi.fn().mockResolvedValue({ events: [] });
const signEvent = vi.fn();

vi.mock('@/lib/pool', () => ({
    pool: {
        query: vi.fn().mockResolvedValue([]),
        event: (...args: unknown[]) => relayPublish(...args),
    },
    RELAYS: [],
}));
/** Whether the identity is a passkey key not yet unlocked this session. */
let locked = false;

vi.mock('@/store/auth', () => ({
    currentPubkey: () => signedIn,
    useAuthStore: { getState: () => ({ isLocked: locked }) },
}));
vi.mock('@/lib/nostr', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/nostr')>()),
    signNostrEvent: (template: unknown) => signEvent(template),
    queryComplete: (...args: unknown[]) => queryRead(...args),
}));
// Mining runs in a Worker, which this environment has none of — and an unmined
// event is refused by `publishPalavraResult` on purpose, so without this every
// case here would pass for the wrong reason.
vi.mock('./pow', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./pow')>()),
    meetsPow: () => true,
    minePalavraEvent: async (template: unknown) => template,
}));
// The device-level sync toggle, off — its default, and the state in which the
// catch-up used to be unreachable.
vi.mock('@/store/app', () => ({
    useAppStore: { getState: () => ({ shareStreaks: false }) },
}));

const { publishMissingResults, publishPalavraResult, adoptPublishedResults, palavraStateTouchedAt } = await import('./nostr');
const { usePalavraStore } = await import('@/store/palavra');
const { rememberedResults } = await import('./resultCache');
const { publishKey, setPublishState, usePublishStatus } = await import('./publishStatus');

const stateOf = (date: string) => usePublishStatus.getState().byKey[publishKey(ME, date)];

const day = (back: number) => formatUTCDate(new Date(Date.now() - back * 86_400_000));

function finished(): PalavraPlay {
    return { guesses: ['CASA'], solved: true, ms: 1000 };
}

/** The `d` tags of everything that reached the relay, in order. */
const publishedTags = () => relayPublish.mock.calls
    .map(([event]) => (event as { tags: string[][] }).tags.find((t) => t[0] === 'd')?.[1]);

describe('publishMissingResults', () => {
    beforeEach(() => {
        relayPublish.mockReset().mockResolvedValue(undefined);
        signedIn = ME;
        locked = false;
        signEvent.mockReset().mockImplementation(async (t: object) =>
            ({ ...t, id: 'signed', pubkey: signedIn, sig: 'sig' }));
        usePalavraStore.setState({ plays: {}, publishedResults: {}, sharing: { [ME]: true } });
        usePublishStatus.setState({ byKey: {} });
        // Mid-month, so the days before "today" are in the same month.
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T12:00:00Z') });
    });
    afterEach(() => { vi.useRealTimers(); });

    it('does not send a result the month ended on while it was being signed', async () => {
        vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        signEvent.mockImplementationOnce(async (t: object) => {
            vi.setSystemTime(new Date('2027-01-01T00:00:05Z'));
            return { ...t, id: 'signed', pubkey: ME, sig: 'sig' };
        });

        await publishMissingResults(ME);

        expect(signEvent).toHaveBeenCalled();
        expect(publishedTags()).toEqual([]);
    });

    // The podium is awarded on the 1st: a game not sent in time is lost.
    it('does not send a game from a month that has ended', async () => {
        vi.setSystemTime(new Date('2027-01-01T00:10:00Z'));
        usePalavraStore.setState({ plays: { [day(1)]: finished() } });

        await publishMissingResults(ME);

        expect(publishedTags()).toEqual([]);
    });

    // The bug this exists for: a game finished late in the UTC day whose
    // publish failed is not "today" the next time the app opens, and the
    // catch-up only ever looked at today.
    it('publishes a finished game from an earlier day', async () => {
        usePalavraStore.setState({ plays: { [day(2)]: finished() } });

        await publishMissingResults(ME);

        expect(publishedTags()).toEqual([resultDTag(day(2))]);
        expect(usePalavraStore.getState().publishedResults[`${ME}:${day(2)}`]).toBe(true);
    });

    // The board's next relay read can be ended before it reaches a relay
    // that took the event, so the player would not see themselves on it.
    // The cache is how the board knows without asking — see resultCache.ts.
    it('hands a published result straight to the boards', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });

        await publishMissingResults(ME);

        expect(rememberedResults([day(0)]).map((event) => event.pubkey)).toEqual([ME]);
    });

    // The bug these exist for: a remote signer that never answered left the
    // player on a board with nobody on it, and nothing on screen to say their
    // own result had failed rather than not been tried.
    it('says a publish is under way while the signer decides', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        let approve: (() => void) | undefined;
        signEvent.mockImplementationOnce((t: object) => new Promise((resolve) => {
            approve = () => resolve({ ...t, id: 'signed', pubkey: ME, sig: 'sig' });
        }));

        const pass = publishMissingResults(ME);
        try {
            await vi.waitFor(() => expect(signEvent).toHaveBeenCalled());
            expect(stateOf(day(0))).toBe('publishing');
        } finally {
            // Always, or a failure here leaves the pass in flight and every
            // later case in the file waits on it.
            approve?.();
            await pass;
        }
        expect(stateOf(day(0))).toBeUndefined();
        expect(usePalavraStore.getState().publishedResults[`${ME}:${day(0)}`]).toBe(true);
    });

    it('says a publish failed when the signer never answers', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        signEvent.mockRejectedValueOnce(new Error('O assinador não respondeu.'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        await publishMissingResults(ME);

        expect(stateOf(day(0))).toBe('failed');
        expect(usePalavraStore.getState().publishedResults[`${ME}:${day(0)}`]).toBeUndefined();
    });

    it('clears a failure once a retry lands', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        setPublishState(ME, day(0), 'failed');

        await publishMissingResults(ME);

        expect(stateOf(day(0))).toBeUndefined();
        expect(usePalavraStore.getState().publishedResults[`${ME}:${day(0)}`]).toBe(true);
    });

    // Usually the page's own attempt, made the moment the board was finished.
    // A second would mine the same proof of work and, with a remote signer,
    // put a second approval request in front of the player.
    it('leaves a day already being published to the attempt in flight', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        setPublishState(ME, day(0), 'publishing');

        await publishMissingResults(ME);

        expect(relayPublish).not.toHaveBeenCalled();
    });

    // Two callers at once — the retry tapped twice, or the page's publish
    // meeting a foreground catch-up — must not both mine and sign.
    it('lets one attempt per result through at a time', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        const play = finished();

        const results = await Promise.all([
            publishPalavraResult(day(0), play),
            publishPalavraResult(day(0), play),
        ]);

        expect(signEvent).toHaveBeenCalledTimes(1);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(usePalavraStore.getState().publishedResults[`${ME}:${day(0)}`]).toBe(true);
    });

    // A locked passkey key has no signer: mining for it is wasted CPU, and
    // the board asks for the unlock instead.
    it('does not mine a result a locked key cannot sign', async () => {
        usePalavraStore.setState({ plays: { [day(0)]: finished() } });
        locked = true;

        await publishMissingResults(ME);

        expect(signEvent).not.toHaveBeenCalled();
        expect(stateOf(day(0))).toBeUndefined();
    });

    it('leaves a day that is already published alone', async () => {
        usePalavraStore.setState({
            plays: { [day(1)]: finished() },
            publishedResults: { [`${ME}:${day(1)}`]: true },
        });

        await publishMissingResults(ME);

        expect(relayPublish).not.toHaveBeenCalled();
    });

    // Mining is around a million hashes a day; a week of them in one
    // foreground is seconds of a phone's CPU. The rest ride the next pass.
    it('publishes oldest first and caps one pass', async () => {
        const plays: Record<string, PalavraPlay> = {};
        for (let back = 0; back < 5; back++) plays[day(back)] = finished();
        usePalavraStore.setState({ plays });

        await publishMissingResults(ME);

        expect(publishedTags()).toEqual([day(4), day(3), day(2)].map(resultDTag));
    });

    it('publishes nothing for an identity that has not opted in', async () => {
        usePalavraStore.setState({
            plays: { [day(0)]: finished() },
            sharing: {},
        });

        await publishMissingResults(ME);

        expect(relayPublish).not.toHaveBeenCalled();
    });

    // The pass is single-flight so two foregrounds can't mine the same day
    // twice — but per identity, not globally: an account switch while one is
    // running must not hand the new identity the old one's pass, which
    // publishes nothing of theirs and leaves them with none of their own.
    it('gives a second identity its own pass', async () => {
        usePalavraStore.setState({
            plays: { [day(1)]: finished() },
            sharing: { [ME]: true, [THEM]: true },
        });

        const first = publishMissingResults(ME);
        signedIn = THEM;
        const second = publishMissingResults(THEM);
        await Promise.all([first, second]);

        expect(usePalavraStore.getState().publishedResults[`${THEM}:${day(1)}`]).toBe(true);
    });

    // An unfinished board is a game in progress, not a result.
    it('skips a day that was never finished', async () => {
        usePalavraStore.setState({
            plays: { [day(0)]: { ...finished(), solved: false } },
        });

        await publishMissingResults(ME);

        expect(relayPublish).not.toHaveBeenCalled();
    });
});

describe('adoptPublishedResults', () => {
    const today = formatUTCDate(new Date());
    const result = (author: string, date: string) => ({
        id: '0'.repeat(64), pubkey: author, kind: 30078, created_at: 1, sig: '',
        content: JSON.stringify({ tries: 3, solved: true, ms: 1000 }),
        tags: [['d', resultDTag(date)], ['date', date], ['t', 'morapalavra']],
    });

    beforeEach(() => {
        queryRead.mockReset();
        usePalavraStore.setState({ publishedResults: {} });
    });

    it('marks days the identity already has a public result for, with no key', async () => {
        queryRead.mockResolvedValue({ events: [result(ME, today)] });

        await adoptPublishedResults(ME);

        expect(usePalavraStore.getState().publishedResults[`${ME}:${today}`]).toBe(true);
    });

    it('ignores results by anyone else', async () => {
        queryRead.mockResolvedValue({ events: [result(THEM, today)] });

        await adoptPublishedResults(ME);

        expect(usePalavraStore.getState().publishedResults).toEqual({});
    });
});

describe('first result wins', () => {
    const today = formatUTCDate(new Date());
    const solved: PalavraPlay = { guesses: ['TERRA'], solved: true, ms: 1000 };

    beforeEach(() => {
        relayPublish.mockReset();
        signEvent.mockReset();
        usePalavraStore.setState({ publishedResults: {}, sharing: { [ME]: true } });
    });
    afterEach(() => queryRead.mockResolvedValue({ events: [] }));

    it('does not replace a result already on the relays, and marks the day published', async () => {
        queryRead.mockResolvedValue({ events: [{
            id: '0'.repeat(64), pubkey: ME, kind: 30078, created_at: 1, sig: '',
            content: JSON.stringify({ tries: 2, solved: true, ms: 500 }),
            tags: [['d', resultDTag(today)], ['date', today], ['t', 'morapalavra']],
        }] });

        expect(await publishPalavraResult(today, solved, ME)).toBe(true);

        expect(signEvent).not.toHaveBeenCalled();
        expect(relayPublish).not.toHaveBeenCalled();
        expect(usePalavraStore.getState().publishedResults[`${ME}:${today}`]).toBe(true);
    });
});

describe('palavraStateTouchedAt', () => {
    const state = (author: string, created_at: number, d = 'mora-palavra-state') => ({
        id: String(created_at).padStart(64, '0'), pubkey: author, kind: 30078, created_at, sig: '', content: 'x',
        tags: [['d', d]],
    });

    beforeEach(() => queryRead.mockReset());

    it('returns when the newest of the identity\'s own play logs was written', async () => {
        queryRead.mockResolvedValue({ events: [state(ME, 10), state(ME, 30), state(THEM, 99), state(ME, 50, 'other')] });

        expect(await palavraStateTouchedAt(ME)).toBe(30);
    });

    it('returns null when there is none', async () => {
        queryRead.mockResolvedValue({ events: [] });

        expect(await palavraStateTouchedAt(ME)).toBeNull();
    });
});
