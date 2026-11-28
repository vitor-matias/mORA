/**
 * The one way an exam of conscience outlives the page: on request, sealed
 * under a passkey (fingerprint, face or device code) and kept on this device
 * only. Its own localStorage keys, which nothing syncs or sweeps. Nothing is
 * kept in clear but the passkey id, IV, salt and ciphertext: no count, no
 * date, no exam.
 */
import { createPrfPasskey, openSecret, passkeysAvailable, sealSecret, type ProtectedKey } from '@/lib/keyVault';

export { passkeysAvailable };

const SAVED = 'mora-exame-guardado';
// Kept after a delete, so saving again reuses the passkey instead of piling
// up new ones in the password manager.
const PASSKEY = 'mora-exame-chave';
// The browser can't tell a cancelled prompt from a deleted passkey, so after
// any failed unlock the next save starts over with a new passkey.
let unlockFailed = false;

/** The question text travels with its key: if an exam is edited, a key that
    now points at another question is dropped instead of showing a wrong sin. */
export type SavedMark = { key: string; question: string };

export function hasSavedExam(): boolean {
    return localStorage.getItem(SAVED) !== null;
}

export async function saveExam(marks: SavedMark[]): Promise<void> {
    if (!passkeysAvailable()) throw new Error('Sem chaves de acesso neste aparelho.');
    let credentialId = unlockFailed ? null : localStorage.getItem(PASSKEY);
    if (!credentialId) {
        // A neutral name: it shows (and syncs) in the password manager.
        credentialId = await createPrfPasskey('Oremus · notas');
        localStorage.setItem(PASSKEY, credentialId);
    }
    const sealed = await unlocking(sealSecret(JSON.stringify(marks), credentialId));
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
