// Palavra on Nostr: what gets written.
//
// Three distinct things, with deliberately different visibility:
//
//   mora-palavra-state       NIP-44 to self   the play log, for cross-device
//   mora-palavra-r:<date>    public           one result, for the social views
//   kind 1                   public           the emoji grid, on request
//
// The split matters. The encrypted state is a backup of your own progress,
// readable only by you. Publishing a *public* result says "I played today, in
// N tries" to everyone, and cannot be unsaid once it is on relays — so it has
// its own flag, `sharePalavraResults`, separate from `shareStreaks`.
//
// That flag is turned **on** when an identity signs in (see auth.ts): the
// leaderboard, duels and leagues are most of the point, and an empty board
// nobody appears on is a worse first run than a disclosure the Perfil toggle
// reverses. Worth being clear-eyed that it is a real disclosure made by
// default, and that switching it off later doesn't retract what is already
// published.
//
// Reads — leaderboard, duels, leagues — live in ./social.ts.

import { pool } from '@/lib/pool';
import { appUrl } from '@/lib/appUrl';
import { formatUTCDate } from '@/lib/format';
import { currentPubkey, useAuthStore } from '@/store/auth';
import { useAppStore } from '@/store/app';
import {
    KIND_APP_STATE,
    RELAY_PUBLISH_TIMEOUT_MS,
    RELAY_QUERY_TIMEOUT_MS,
    matching,
    newestEvent,
    queryComplete,
    fetchSnapshot,
    publishSnapshot,
    signNostrEvent,
} from '@/lib/nostr';
import {
    derivePalavraStats,
    isFinished,
    mergePalavraPlays,
    playsEqual,
    sharesResults,
    usePalavraStore,
    type PalavraPlay,
} from '@/store/palavra';
import { MAX_GUESSES } from './types';
import { meetsPow, minePalavraEvent } from './pow';
import { rememberResults } from './resultCache';
import { CATCH_UP_DAYS, monthOf } from './scoring';
import { publishKey, setPublishState, usePublishStatus } from './publishStatus';

/** The private cross-device log. */
export const D_PALAVRA_STATE = 'mora-palavra-state';

// The day key and the hashtag now live in results.ts, with the reader that
// depends on them, so Node can import all three without dragging the signer
// and the stores in. Imported for use below and re-exported, because this is
// where the writer half looks for them.
import { PALAVRA_TOPIC, resultDTag, entriesFromEvents, tagValue, KIND_RESULT } from './results';
export { PALAVRA_TOPIC, resultDTag };

// One sync at a time; overlapping callers await the same run — the same
// arrangement the prayer-streak sync uses, and for the same reason: sign-in
// forces a sync that can land while a foreground one is still in flight.
let inFlightSync: Promise<void> | null = null;
let queuedSync: Promise<void> | null = null;

// ── Private state ────────────────────────────────────────────────────────

async function publishPalavraStateToNostr(): Promise<void> {
    const pubkey = currentPubkey();
    if (!pubkey || !useAppStore.getState().shareStreaks) return;
    const state = usePalavraStore.getState();
    await publishSnapshot(
        D_PALAVRA_STATE,
        // The sharing choice rides along so this identity's other devices
        // inherit it — left out while there is none, so it can't pass for an
        // "off". Encrypted to self like the rest of the snapshot.
        {
            plays: state.plays,
            sharesResults: state.sharing[pubkey],
            sharesResultsAt: state.sharingAt[pubkey] ?? 0,
            updatedAt: Date.now(),
        },
        'palavra state',
    );
}

/**
 * Pull this identity's play log, merge it in, and republish if this device now
 * knows more. Safe to call repeatedly — the merge is a union and idempotent,
 * which is what lets it run on every foreground.
 */
export function syncPalavraWithNostr(): Promise<void> {
    // A run in flight may have read the store before the guess that prompted
    // this call, so one more run follows it rather than sharing it.
    if (inFlightSync) {
        queuedSync ??= inFlightSync.catch(() => {}).then(() => {
            queuedSync = null;
            return syncPalavraWithNostr();
        });
        return queuedSync;
    }
    inFlightSync = doSync().finally(() => { inFlightSync = null; });
    return inFlightSync;
}

async function doSync(): Promise<void> {
    const pubkey = currentPubkey();
    if (!pubkey || !useAppStore.getState().shareStreaks) return;

    const { snapshot, complete } = await fetchSnapshot(pubkey, D_PALAVRA_STATE);
    const remote = snapshot?.payload.plays;

    // The sharing switch: the latest choice wins, so an "off" reaches every
    // device, and an older remote value never reverts one made here. -1 is no
    // choice at all, 0 one whose time was not kept. An "on" needs a complete
    // read: one relay alone may still hold what a later "off" replaced.
    const { sharing, sharingAt, setSharePalavraResults } = usePalavraStore.getState();
    const { sharesResults: remoteChoice, sharesResultsAt } = snapshot?.payload ?? {};
    const remoteAt = typeof remoteChoice !== 'boolean' ? -1
        : Number.isFinite(sharesResultsAt) ? Number(sharesResultsAt) : 0;
    let localAt = pubkey in sharing ? sharingAt[pubkey] ?? 0 : -1;
    if (typeof remoteChoice === 'boolean' && remoteAt > localAt && (complete || !remoteChoice)) {
        setSharePalavraResults(pubkey, remoteChoice, remoteAt);
        localAt = remoteAt;
    } else if (complete && localAt < 0) {
        // Never chosen anywhere: on by default.
        setSharePalavraResults(pubkey, true, 0);
        localAt = 0;
    }

    // Read the store after the round-trip, not before: a game may have
    // finished while the query was in flight.
    const { plays: local, setPlays } = usePalavraStore.getState();
    const merged = mergePalavraPlays(local, remote);

    if (!playsEqual(merged, local)) setPlays(merged);

    // Seed the relays on first sync, and push whatever they were missing.
    // Comparing the merge against the remote alone tells us whether this
    // device is adding anything they don't already have.
    // Only from a complete read — see SnapshotRead in lib/nostr.ts.
    if (complete && (!remote || localAt > remoteAt || !playsEqual(merged, mergePalavraPlays({}, remote)))) {
        await publishPalavraStateToNostr();
    }

    // The public-result catch-up is not called from here: it belongs to the
    // other opt-in, and useNostrSync runs it after this merge whether or not
    // the encrypted sync is switched on.
}

// CATCH_UP_DAYS, not today alone: a game finished at 23:50 UTC whose publish
// failed is not today's game the next time the app opens, and a player who
// doesn't open the app for a few days would lose those days the same way.

/** How many of those one pass will publish. Each mines a proof of work —
    roughly a million hashes — so a week of missing days would otherwise put
    several seconds of a phone's CPU into one foreground. The rest ride the
    next pass. */
const CATCH_UP_PER_PASS = 3;

/**
 * Publish any finished game from the last few days that hasn't reached the
 * relays as a public result.
 *
 * The per-game publish in the page fires the moment a board is completed, and
 * only then — which is one attempt over a network that is often a phone on a
 * train. It also misses the player who plays with no identity and signs in
 * afterwards, and the one who plays opted out and changes their mind in
 * Perfil. In all three the player has done the work and asked to be counted.
 *
 * A day published late is still filed under its own day: the result is an
 * addressable event keyed on the date, so a repeat overwrites itself rather
 * than accumulating, and both the board and the badge job read by date tag
 * rather than by when the event was written.
 *
 * Runs on sign-in and on every foreground, and not under `shareStreaks`: that
 * toggle governs the encrypted cross-device snapshot, while publishing a
 * result is governed by `sharePalavraResults`. Two switches, and the one that
 * matters here is the one that is on by default.
 */
const inFlightCatchUp = new Map<string, Promise<void>>();

export function publishMissingResults(pubkey: string): Promise<void> {
    // One pass at a time per identity. Sign-in forces a sync that can land
    // while a foreground one is still running, and two passes over the same
    // day would each mine the same proof of work before either could set the
    // marker.
    //
    // Keyed on the pubkey rather than shared: switching identity while a pass
    // is running would otherwise hand the new one the old one's promise, which
    // publishes nothing of theirs — and, since the caller awaits it and
    // returns, leaves them with no pass until some later foreground.
    let pass = inFlightCatchUp.get(pubkey);
    if (!pass) {
        pass = doPublishMissingResults(pubkey)
            .finally(() => { inFlightCatchUp.delete(pubkey); });
        inFlightCatchUp.set(pubkey, pass);
    }
    return pass;
}

async function doPublishMissingResults(pubkey: string): Promise<void> {
    const state = usePalavraStore.getState();
    if (!sharesResults(state, pubkey)) return;

    const today = Date.now();
    const dates = Array.from(
        { length: CATCH_UP_DAYS },
        (_, back) => formatUTCDate(new Date(today - back * 86_400_000)),
    ).reverse(); // Oldest first: a backlog drains in the order it was played.

    let published = 0;
    for (const date of dates) {
        if (published >= CATCH_UP_PER_PASS) return;

        // Read the store afresh each time: publishing awaits the network, and
        // a game can finish — or the identity can change — while it does.
        const current = usePalavraStore.getState();
        const play = current.plays[date];
        if (!play || !isFinished(play)) continue;
        // Publishing mines a proof of work and this runs on every foreground,
        // so without the marker the app would re-mine events the relays
        // already hold every time it comes back on screen.
        if (current.publishedResults[`${pubkey}:${date}`]) continue;
        // A day already being published — usually by the page that just
        // finished it — is turned away inside publishPalavraResult, which
        // keeps one attempt per result whoever calls.

        try {
            // Counted on the return value, not on the absence of a throw.
            // `publishPalavraResult` swallows its own failures and returns
            // early on half a dozen paths — no signer, the proof of work lost,
            // the relay unreachable — so awaiting it says nothing about
            // whether anything reached a relay. It sets the marker itself,
            // and only when one did.
            if (await publishPalavraResult(date, play, pubkey)) published++;
        } catch (error) {
            // Never let one day fail the rest, or the caller this rides on —
            // the next foreground tries again.
            console.warn(`Could not publish the result for ${date}.`, error);
        }
    }
}

// ── Public result ────────────────────────────────────────────────────────

/**
 * Publish one finished game, so it can appear in the daily ranking, in duels
 * and in leagues.
 *
 * Only ever called for a real game on its own day: practice runs through the
 * archive never reach here, so they cannot surface anywhere shared.
 *
 * The numbers are self-reported and unverifiable — the server issues puzzles
 * and nothing else, so nobody countersigns this. Someone can hand-write an
 * event claiming a one-guess win. That is the accepted cost of a stateless
 * server and a social graph nobody but its users owns.
 */
export async function publishPalavraResult(
    date: string,
    play: PalavraPlay,
    /** The identity this result belongs to, when the caller decided that
        earlier. Sync awaits the network before getting here, and an account
        switch in that window would otherwise publish one person's game under
        the next person's key. */
    expectedPubkey?: string,
): Promise<boolean> {
    const pubkey = currentPubkey();
    if (!pubkey) return false;
    if (expectedPubkey && pubkey !== expectedPubkey) {
        console.warn('The signed-in identity changed; not publishing this result.');
        return false;
    }
    if (!sharesResults(usePalavraStore.getState(), pubkey)) return false;
    if (!isFinished(play)) return false;
    if (monthHasEnded(date)) return false;
    // A passkey-protected key that hasn't been unlocked this session has no
    // signer, so mining a proof of work for an event nothing can sign is
    // seconds of a phone's CPU for nothing. The notice above the boards asks
    // for the unlock instead, and unlocking re-runs the catch-up
    // (useNostrSync), which publishes it then.
    if (useAuthStore.getState().isLocked) return false;
    // One attempt per result at a time: a retry tapped twice before its
    // import landed, or the page's publish meeting a foreground catch-up,
    // would otherwise each mine the same proof of work and, with a remote
    // signer, put two approval requests in front of the player. The check
    // and the mark below have no await between them, so two callers can't
    // both get through; the one in flight sets the outcome for both.
    if (usePublishStatus.getState().byKey[publishKey(pubkey, date)] === 'publishing') return false;

    // From here the player is owed an outcome they can see: the boards say
    // "publishing" or "not published" instead of leaving an empty board to
    // speak for a publish that is still out or has given up. See
    // publishStatus.ts.
    //
    // Recorded here rather than by each caller, so a publish from the page
    // and one from the catch-up land the same way. The marker goes in before
    // the in-flight state comes out, so nothing in between reads as "never
    // tried".
    setPublishState(pubkey, date, 'publishing');
    // First result wins. A day already on the relays (finished on another
    // device, or by a game started here before the lookup that would have
    // closed the board came back) is not replaced by a second attempt.
    if (await resultOnRelays(pubkey, date)) {
        usePalavraStore.getState().markResultPublished(pubkey, date);
        setPublishState(pubkey, date, null);
        return true;
    }
    const sent = await sendResult(date, play, pubkey);
    if (sent) usePalavraStore.getState().markResultPublished(pubkey, date);
    setPublishState(pubkey, date, sent ? null : 'failed');
    return sent;
}

/** Whether this identity already has a valid public result for `date`. A
    failed read says no, so publishing goes ahead as it always did. */
async function resultOnRelays(pubkey: string, date: string): Promise<boolean> {
    try {
        const { events } = await queryComplete(
            [{ kinds: [KIND_RESULT], authors: [pubkey], '#d': [resultDTag(date)], limit: 5 }],
            { signal: AbortSignal.timeout(RELAY_QUERY_TIMEOUT_MS) },
        );
        return entriesFromEvents(events, date).some((entry) => entry.pubkey === pubkey);
    } catch {
        return false;
    }
}

/** A month's podium is awarded on the 1st, so nothing is sent into it after. */
function monthHasEnded(date: string): boolean {
    return monthOf(date) < monthOf(formatUTCDate(new Date()));
}

/** Mine, sign and send one result. True only once a relay has accepted it. */
async function sendResult(date: string, play: PalavraPlay, pubkey: string): Promise<boolean> {
    const tags: string[][] = [
        ['d', resultDTag(date)],
        ['t', PALAVRA_TOPIC],
        ['date', date],
        ['client', 'mora'],
    ];

    // The guesses themselves are deliberately absent: they would hand anyone
    // reading the relay a head start on a puzzle they haven't played yet.
    // The streak travels with the result rather than being derived from it.
    //
    // A lifetime streak can't be recomputed by a reader: it would mean
    // fetching one event per day per player, for as many days as the streak is
    // long, and the answer would still stop at whatever window the query used.
    // Declaring it costs one number and makes a 1,000-day streak as cheap to
    // read as a 3-day one.
    //
    // Self-reported, like the guess count and the time beside it. Nobody
    // countersigns any of this; the NIP-13 proof prices bulk fabrication and
    // says nothing about one inflated number. The UI should not imply more.
    const content = JSON.stringify({
        tries: play.guesses.length,
        solved: play.solved,
        ms: play.ms,
        streak: derivePalavraStats(usePalavraStore.getState().plays).currentStreak,
    });

    try {
        // Mine before signing: the id is a pure function of the fields, so the
        // signer recomputes the same one from the mined created_at and tags.
        const mined = await minePalavraEvent({
            kind: KIND_APP_STATE,
            created_at: Math.floor(Date.now() / 1000),
            tags,
            content,
        }, pubkey);
        // Mining can take many seconds, and the player may have opted out since.
        if (!sharesResults(usePalavraStore.getState(), pubkey)) return false;
        const event = await signNostrEvent(mined);
        // The signer is the last place the identity can change — a NIP-46
        // bunker or an extension can sign as whoever it is currently pointed
        // at. Checking the event we are about to publish, rather than the
        // store we read a moment ago, is what makes this airtight.
        if (event.pubkey !== pubkey) {
            console.warn('The result was signed by a different identity; not publishing.');
            return false;
        }
        // The comment above holds only while the signer passes the template
        // through untouched. A NIP-07 extension or NIP-46 remote signer is
        // free to stamp its own created_at, and that changes the id and
        // throws the mined work away. The publish would still succeed, and
        // then every reader — leaderboard, duels, league standings — would
        // filter the result out for failing the PoW gate, so the player's
        // game would vanish with nothing anywhere saying why.
        if (!meetsPow(event.id)) {
            // Two ways to land here: mining failed or timed out (pow.ts falls
            // back to the unmined template), or the signer restamped
            // created_at and threw the work away. Either way every reader
            // applies the same gate, so publishing would put an event on the
            // relays that nothing will ever display.
            console.warn(
                'The result carries no usable proof of work, so it was not published. '
                + 'Either mining failed or the signer altered the event.',
            );
            return false;
        }
        // Again here: mining and signing can run past midnight.
        if (monthHasEnded(date)) return false;
        await pool.event(event, { signal: AbortSignal.timeout(RELAY_PUBLISH_TIMEOUT_MS) });
        // Straight into the boards' cache. `pool.event` returns on the first
        // relay to accept, and the read that follows can easily be ended by
        // others that haven't got it yet — this device knows the event exists,
        // so its own board needn't wait to be told. See resultCache.ts.
        rememberResults([event]);
        return true;
    } catch (error) {
        // Relays reject or go offline routinely, and the game is already
        // recorded locally — warn rather than throw.
        console.warn('Could not publish the Palavra result to Nostr.', error);
        return false;
    }
}

// ── Share note ───────────────────────────────────────────────────────────

/**
 * Post the emoji grid as an ordinary note, so it shows up in every Nostr
 * client rather than only in Oremus. Always an explicit action — nothing here
 * runs on its own.
 *
 * No verse reference. This lands on public timelines where most readers
 * haven't played yet, and "João 1,1" hands them the day's word — the grid says
 * how it went without giving anything away, which is the whole point of the
 * form. A link to the app goes where the reference was, so someone who sees
 * the grid can go and play the same puzzle.
 */
export async function sharePalavraNote({
    date,
    tries,
    solved,
    grid,
}: {
    date: string;
    tries: number;
    solved: boolean;
    grid: string;
}): Promise<void> {
    const score = solved ? `${tries}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
    const lines = [
        `Palavra Bíblica do Dia — ${date} ${score}`,
        '',
        grid,
        '',
        `${appUrl()}#/palavra`,
    ];
    const event = await signNostrEvent({
        kind: 1,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
            ['t', PALAVRA_TOPIC],
            ['date', date],
            ['client', 'mora'],
        ],
        content: lines.join('\n'),
    });
    await pool.event(event, { signal: AbortSignal.timeout(RELAY_PUBLISH_TIMEOUT_MS) });
}

/**
 * Learn from the relays which recent days this identity already has a public
 * result for, and record them as published.
 *
 * Needs no key: the results are public and signed, so a locked passkey key (or
 * a device that never played the day) can still tell that the player has
 * finished it. That is what lets the boards open and the "publish" notice stay
 * quiet without a biometric prompt. Each event goes through the same checks a
 * board applies (date/d agreement, proof of work), and only the identity's own
 * are asked for.
 */
export async function adoptPublishedResults(pubkey: string): Promise<void> {
    const since = Math.floor((Date.now() - CATCH_UP_DAYS * 86_400_000) / 1000);
    const { events } = await queryComplete(
        [{ kinds: [KIND_RESULT], authors: [pubkey], '#t': [PALAVRA_TOPIC], since, limit: 50 }],
        { signal: AbortSignal.timeout(RELAY_QUERY_TIMEOUT_MS) },
    );
    const mine = events.filter((event) => event.pubkey === pubkey);
    const { markResultPublished } = usePalavraStore.getState();
    for (const date of new Set(mine.map((event) => tagValue(event, 'date')))) {
        if (!date) continue;
        if (entriesFromEvents(mine, date).some((entry) => entry.pubkey === pubkey)) {
            markResultPublished(pubkey, date);
        }
    }
}

/**
 * When this identity's encrypted play log was last written, in seconds, or
 * null if none was found. The timestamp is public metadata, so a locked key
 * can still tell that some device has touched the log today, which is the
 * only hint it can get that a game may be in progress elsewhere.
 */
export async function palavraStateTouchedAt(pubkey: string): Promise<number | null> {
    const { events } = await queryComplete(
        [{ kinds: [KIND_APP_STATE], authors: [pubkey], '#d': [D_PALAVRA_STATE], limit: 1 }],
        { signal: AbortSignal.timeout(RELAY_QUERY_TIMEOUT_MS) },
    );
    return newestEvent(matching(events, { kind: KIND_APP_STATE, author: pubkey, dTag: D_PALAVRA_STATE }))?.created_at ?? null;
}
