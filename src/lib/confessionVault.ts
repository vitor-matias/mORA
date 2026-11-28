/**
 * The one way an exam of conscience outlives the page: on request, sealed
 * under a passkey (fingerprint, face or device code) and kept on this device
 * only. Its own localStorage keys, which nothing syncs or sweeps. Nothing is
 * kept in clear but the passkey id, IV, salt and ciphertext: no count, no
 * date, no exam.
 */
import { createPrfPasskey, openSecret, PasskeyUnsupportedError, passkeysAvailable, sealSecret, type ProtectedKey } from '@/lib/keyVault';

export { PasskeyUnsupportedError, passkeysAvailable };

const SAVED = 'mora-exame-guardado';
// Kept after a delete, so saving again reuses the passkey instead of piling
// up new ones in the password manager.
const PASSKEY = 'mora-exame-chave';
// The browser can't tell a cancelled prompt from a deleted passkey, so after
// any failed unlock the next save starts over with a new passkey.
let unlockFailed = false;
// Every save is padded to the same size, so the ciphertext's length can't
// betray how many (or which) marks it holds. A whole Mandamentos exam is ~26 KB.
const PADDED_BYTES = 32 * 1024;

/** The question text travels with its key: if an exam is edited, a key that
    now points at another question is dropped instead of showing a wrong sin. */
export type SavedMark = { key: string; question: string };

/** False too when site storage is blocked: the page must still render. */
export function hasSavedExam(): boolean {
    try {
        return localStorage.getItem(SAVED) !== null;
    } catch {
        return false;
    }
}

export async function saveExam(marks: SavedMark[]): Promise<void> {
    if (!passkeysAvailable()) throw new Error('Sem chaves de acesso neste aparelho.');
    let credentialId = unlockFailed ? null : localStorage.getItem(PASSKEY);
    const fresh = !credentialId;
    if (!credentialId) {
        // A neutral name: it shows (and syncs) in the password manager.
        credentialId = await createPrfPasskey('Oremus · notas');
        localStorage.setItem(PASSKEY, credentialId);
        // Just made, so it certainly exists: a cancelled prompt now must not
        // make the next save create yet another.
        unlockFailed = false;
    }
    const sealing = sealSecret(pad(JSON.stringify(marks)), credentialId);
    const sealed = await (fresh ? sealing : unlocking(sealing));
    localStorage.setItem(SAVED, JSON.stringify(sealed));
}

export async function openExam(): Promise<SavedMark[]> {
    const raw = localStorage.getItem(SAVED);
    if (!raw) return [];
    return JSON.parse(await unlocking(openSecret(JSON.parse(raw) as ProtectedKey))) as SavedMark[];
}

export function deleteSavedExam(): void {
    localStorage.removeItem(SAVED);
}

/** Trailing spaces, which JSON.parse ignores, up to a fixed UTF-8 size. */
function pad(json: string): string {
    const bytes = new TextEncoder().encode(json).length;
    return json + ' '.repeat(Math.ceil(bytes / PADDED_BYTES) * PADDED_BYTES - bytes);
}

async function unlocking<T>(work: Promise<T>): Promise<T> {
    try {
        const result = await work;
        unlockFailed = false;
        return result;
    } catch (error) {
        unlockFailed = true;
        throw error;
    }
}
