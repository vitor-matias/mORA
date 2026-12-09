/**
 * Where the pre-generated reading of an Hour lives (scripts/audio uploads one
 * MP3 per day and Hour). Null when no audio host is configured, or for the
 * Hours that are never generated.
 */
export function hourAudioUrl(
    base: string | undefined,
    date: string,
    hour: string | null,
    subHour: string | null,
): string | null {
    const host = base?.trim();
    const name = hour === 'laudes' || hour === 'vesperas' || hour === 'completas' ? hour
        : hour === 'oficio' ? 'leitura'
        : hour === 'intermedia' && subHour === 'Sexta' ? 'sexta'
            : null;
    if (!host || !name) return null;
    return `${host.replace(/\/+$/, '')}/audio/hours/${date}-${name}.mp3`;
}

/**
 * Whether there is a recording at `src`. Asked directly because iOS may not
 * load an <audio>'s metadata until playback starts. A host on another origin
 * must allow HEAD requests from the app (CORS), or no player is shown.
 */
export async function recordingExists(src: string, signal?: AbortSignal): Promise<boolean> {
    try {
        const response = await fetch(src, { method: 'HEAD', signal });
        // A dev server or SPA host answers a missing file with its HTML page.
        return response.ok && (response.headers.get('content-type') ?? '').startsWith('audio/');
    } catch {
        return false;
    }
}

// The player is mounted in a different place above and below lg, so crossing that width unmounts one and
// mounts the other. The old one says where it was, and the new one carries on from there.
const HANDOFF_MS = 2000;
let leftBehind: { src: string; time: number; playing: boolean; at: number } | null = null;

export function leavePlayback(src: string, time: number, playing: boolean, now = Date.now()): void {
    leftBehind = { src, time, playing, at: now };
}

/** Whether a player for this recording has just gone, without taking its place; it has proved the file exists. */
export function playbackWaiting(src: string, now = Date.now()): boolean {
    return leftBehind !== null && leftBehind.src === src && now - leftBehind.at < HANDOFF_MS;
}

/** Where the player that has just gone was, if it is the same recording and the hand-over is recent: not an Hour change. */
export function takePlayback(src: string, now = Date.now()): { time: number; playing: boolean } | null {
    const found = leftBehind;
    leftBehind = null;
    return found && found.src === src && now - found.at < HANDOFF_MS ? { time: found.time, playing: found.playing } : null;
}
