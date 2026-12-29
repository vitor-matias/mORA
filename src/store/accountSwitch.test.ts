// Streaks and the Palavra log live on the device and merge into whoever syncs
// next — so switching identity must not hand one person's to another.

import { beforeEach, describe, expect, it } from 'vitest';
import { generateSecretKey, nip19 } from 'nostr-tools';
import { starredIds, useAppStore } from './app';
import { useAuthStore } from './auth';
import { sharesResults, usePalavraStore } from './palavra';

const nsec = () => nip19.nsecEncode(generateSecretKey());
const game = { guesses: ['PEDRA'], solved: true, ms: 1000 };

describe('signing in on a device another identity used', () => {
    beforeEach(() => {
        useAuthStore.getState().logout();
        useAppStore.setState({ localDataOwner: null });
    });

    it('adopts what was played signed out', () => {
        usePalavraStore.setState({ plays: { '2026-10-27': game } });
        useAuthStore.getState().loginWithPrivateKey(nsec());
        expect(Object.keys(usePalavraStore.getState().plays)).toEqual(['2026-10-27']);
    });

    it('keeps the data when the same identity signs back in', () => {
        const key = nsec();
        useAuthStore.getState().loginWithPrivateKey(key);
        usePalavraStore.setState({ plays: { '2026-10-27': game } });
        useAuthStore.getState().logout();
        useAuthStore.getState().loginWithPrivateKey(key);
        expect(Object.keys(usePalavraStore.getState().plays)).toEqual(['2026-10-27']);
    });

    it('keeps result sharing off for someone who switched it off', () => {
        const key = nsec();
        const shares = () => sharesResults(usePalavraStore.getState(), useAuthStore.getState().login!.pubkey);
        useAuthStore.getState().loginWithPrivateKey(key);
        usePalavraStore.getState().setSharePalavraResults(useAuthStore.getState().login!.pubkey, false);
        useAuthStore.getState().logout();
        useAuthStore.getState().loginWithPrivateKey(key);
        expect(shares()).toBe(false);
    });

    it('shares results at once only for an identity created here', () => {
        const shares = () => sharesResults(usePalavraStore.getState(), useAuthStore.getState().login!.pubkey);
        useAuthStore.getState().generateLocalKey();
        expect(shares()).toBe(true);
        // May have switched it off on another device: sync finds out.
        useAuthStore.getState().loginWithPrivateKey(nsec());
        expect(shares()).toBe(false);
    });

    it('starts a different identity clean', () => {
        useAuthStore.getState().loginWithPrivateKey(nsec());
        usePalavraStore.setState({ plays: { '2026-10-27': game } });
        useAppStore.getState().incrementStreak('rosary');
        useAuthStore.getState().logout();

        useAuthStore.getState().loginWithPrivateKey(nsec());

        expect(usePalavraStore.getState().plays).toEqual({});
        expect(useAppStore.getState().streaks.rosary?.days ?? 0).toBe(0);
    });

    // Favourites sync the same way: left in place, they would merge into the
    // new identity's starred prayers and hymns.
    it('starts a different identity with no favourites', () => {
        useAuthStore.getState().loginWithPrivateKey(nsec());
        useAppStore.getState().togglePrayerFavourite('angelus');
        useAppStore.getState().toggleChantFavourite('salve-regina');
        useAuthStore.getState().logout();

        useAuthStore.getState().loginWithPrivateKey(nsec());

        expect(starredIds(useAppStore.getState().prayerFavourites)).toEqual([]);
        expect(starredIds(useAppStore.getState().chantFavourites)).toEqual([]);
    });
});
