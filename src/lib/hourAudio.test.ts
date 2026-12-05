import { describe, expect, it } from 'vitest';
import { hourAudioUrl } from './hourAudio';

describe('hourAudioUrl', () => {
    const base = 'https://audio.example/';

    it('names the three generated Hours', () => {
        expect(hourAudioUrl(base, '2026-12-05', 'laudes', null)).toBe('https://audio.example/audio/hours/2026-12-05-laudes.mp3');
        expect(hourAudioUrl(base, '2026-12-05', 'vesperas', null)).toBe('https://audio.example/audio/hours/2026-12-05-vesperas.mp3');
        expect(hourAudioUrl(base, '2026-12-05', 'intermedia', 'Sexta')).toBe('https://audio.example/audio/hours/2026-12-05-sexta.mp3');
    });

    it('offers nothing for other Hours', () => {
        for (const [hour, sub] of [['oficio', null], ['completas', null], ['intermedia', 'Noa'], ['intermedia', null]] as const) {
            expect(hourAudioUrl(base, '2026-12-05', hour, sub)).toBeNull();
        }
    });

    it('offers nothing without a host, and accepts the site itself as one', () => {
        expect(hourAudioUrl(undefined, '2026-12-05', 'laudes', null)).toBeNull();
        expect(hourAudioUrl('  ', '2026-12-05', 'laudes', null)).toBeNull();
        expect(hourAudioUrl('/', '2026-12-05', 'laudes', null)).toBe('/audio/hours/2026-12-05-laudes.mp3');
    });
});
