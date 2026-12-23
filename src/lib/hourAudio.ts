/**
 * Where the pre-generated reading of an Hour lives (scripts/audio uploads one
 * MP3 per day and Hour, and one per reading of the Mass, whose part is the subHour). Null when no audio host is configured, or for the
 * Hours that are never generated.
 */
export function hourAudioUrl(
    base: string | undefined,
    date: string,
    hour: string | null,
    subHour: string | null,
): string | null {
    const host = base?.trim();
    // A subHour of Vésperas is only given on the evenings that offer the day's own and the next day's first.
    const name = hour === 'vesperas' && subHour === 'Vésperas I' ? 'vesperas-i'
        : hour === 'laudes' || hour === 'vesperas' || hour === 'completas' ? hour
        : hour === 'missa' ? subHour && `missa-${subHour}`
        : hour === 'oficio' ? 'leitura'
        : hour === 'intermedia' ? ({ 'Tércia': 'tercia', 'Sexta': 'sexta', 'Noa': 'noa' } as Record<string, string>)[subHour ?? ''] ?? null
            : null;
    if (!host || !name) return null;
    return `${host.replace(/\/+$/, '')}/audio/hours/${date}-${name}.mp3`;
}

/**
 * The timing file of the recording of the Terço (`terco-<mistérios>`) or of a Coroa (its id); see
 * scripts/audio/beads.py.
 */
export function beadCuesUrl(base: string | undefined, id: string): string | null {
    const host = base?.trim();
    return host ? `${host.replace(/\/+$/, '')}/audio/beads/${id}.json` : null;
}

/**
 * The audio file a timing file names (beside it), and the start of each bead in it. Null unless the recording
 * was made from exactly today's texts: an older one would say the old words, or move the beads wrongly.
 */
export function beadTrack(
    cues: unknown,
    recording: { id: string; fingerprint: string; steps: { id: string }[] },
): { audio: string; starts: number[] } | null {
    const { audio, fingerprint, steps } = (cues ?? {}) as { audio?: unknown; fingerprint?: unknown; steps?: { id?: unknown; start?: unknown }[] };
    // Only a file of this recording, beside the timing file.
    if (typeof audio !== 'string' || !audio.startsWith(`${recording.id}-`) || !/^[a-z0-9-]+\.mp3$/.test(audio)) return null;
    if (fingerprint !== recording.fingerprint || !Array.isArray(steps) || steps.length !== recording.steps.length) return null;
    return steps.every((s, i) => s?.id === recording.steps[i].id && typeof s.start === 'number')
        ? { audio, starts: steps.map((s) => s.start as number) } : null;
}

/** The bead being said at `time`. A seek can land a few frames early, hence the margin. */
export function beadAt(starts: number[], time: number): number {
    let i = 0;
    while (i + 1 < starts.length && starts[i + 1] <= time + 0.25) i++;
    return i;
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
