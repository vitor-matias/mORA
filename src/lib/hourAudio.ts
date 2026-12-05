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
