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
    const name = hour === 'laudes' || hour === 'vesperas' ? hour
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
