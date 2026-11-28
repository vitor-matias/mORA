import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteSavedExam, hasSavedExam, openExam, saveExam } from './confessionVault';

// Real WebCrypto; only the authenticator is faked, with a fixed PRF output.
const prfOutput = new Uint8Array(32).fill(7).buffer;
const create = vi.fn(async () => ({ rawId: new Uint8Array([1, 2, 3]).buffer, getClientExtensionResults: () => ({ prf: { enabled: true } }) }));
const get = vi.fn(async () => ({ getClientExtensionResults: () => ({ prf: { results: { first: prfOutput } } }) }));
const store = new Map<string, string>();

function stubBrowser(withPasskeys: boolean) {
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    });
    vi.stubGlobal('window', { isSecureContext: true, location: { hostname: 'localhost' }, ...(withPasskeys ? { PublicKeyCredential: class {} } : {}) });
    vi.stubGlobal('navigator', { credentials: { create, get } });
}

const marks = [{ key: 'adultos-0-1', question: 'Faltei à Missa ao domingo?' }];

describe('saved exam of conscience', () => {
    beforeEach(() => { store.clear(); create.mockClear(); get.mockClear(); });
    afterEach(() => vi.unstubAllGlobals());

    it('keeps only ciphertext, and opens it back', async () => {
        stubBrowser(true);
        await saveExam(marks);
        const kept = [...store.values()].join(' ');
        expect(kept).not.toContain('adultos');
        expect(kept).not.toContain('Missa');
        expect(hasSavedExam()).toBe(true);
        expect(await openExam()).toEqual(marks);
    });

    it('stores the same size whatever is marked', async () => {
        stubBrowser(true);
        await saveExam(marks);
        const one = store.get('mora-exame-guardado')!.length;
        await saveExam(Array.from({ length: 30 }, (_, i) => ({ key: `adultos-1-${i}`, question: 'Menti?' })));
        expect(store.get('mora-exame-guardado')!.length).toBe(one);
    });

    it('says no saved exam when storage is blocked', () => {
        vi.stubGlobal('localStorage', { getItem: () => { throw new DOMException('blocked', 'SecurityError'); } });
        expect(hasSavedExam()).toBe(false);
    });

    it('creates the passkey once, even across a delete', async () => {
        stubBrowser(true);
        await saveExam(marks);
        deleteSavedExam();
        expect(hasSavedExam()).toBe(false);
        await saveExam(marks);
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('starts over with a new passkey after a failed unlock', async () => {
        stubBrowser(true);
        await saveExam(marks);
        get.mockRejectedValueOnce(new DOMException('gone', 'NotAllowedError'));
        await expect(openExam()).rejects.toThrow();
        await saveExam(marks);
        expect(create).toHaveBeenCalledTimes(2);
        expect(await openExam()).toEqual(marks);
    });

    it('keeps a just-made passkey when its first prompt is cancelled', async () => {
        stubBrowser(true);
        get.mockRejectedValueOnce(new DOMException('cancelled', 'NotAllowedError'));
        await expect(saveExam(marks)).rejects.toThrow();
        await saveExam(marks);
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('writes nothing without passkeys', async () => {
        stubBrowser(false);
        await expect(saveExam(marks)).rejects.toThrow();
        expect(store.size).toBe(0);
    });
});
