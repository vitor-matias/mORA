import { afterEach, describe, expect, it, vi } from 'vitest';
import { hourAudioUrl, leavePlayback, playbackWaiting, recordingExists, takePlayback } from './hourAudio';

describe('hourAudioUrl', () => {
    const base = 'https://audio.example/';

    it('names the generated Hours', () => {
        expect(hourAudioUrl(base, '2026-12-05', 'completas', null)).toBe('https://audio.example/audio/hours/2026-12-05-completas.mp3');
        expect(hourAudioUrl(base, '2026-12-05', 'laudes', null)).toBe('https://audio.example/audio/hours/2026-12-05-laudes.mp3');
        expect(hourAudioUrl(base, '2026-12-05', 'vesperas', null)).toBe('https://audio.example/audio/hours/2026-12-05-vesperas.mp3');
        expect(hourAudioUrl(base, '2026-12-05', 'intermedia', 'Sexta')).toBe('https://audio.example/audio/hours/2026-12-05-sexta.mp3');
    });

    it('names the Office of Readings leitura', () => {
        expect(hourAudioUrl(base, '2026-12-05', 'oficio', null)).toBe('https://audio.example/audio/hours/2026-12-05-leitura.mp3');
    });

    it('offers nothing for other Hours', () => {
        for (const [hour, sub] of [['intermedia', 'Noa'], ['intermedia', null]] as const) {
            expect(hourAudioUrl(base, '2026-12-05', hour, sub)).toBeNull();
        }
    });

    it('offers nothing without a host, and accepts the site itself as one', () => {
        expect(hourAudioUrl(undefined, '2026-12-05', 'laudes', null)).toBeNull();
        expect(hourAudioUrl('  ', '2026-12-05', 'laudes', null)).toBeNull();
        expect(hourAudioUrl('/', '2026-12-05', 'laudes', null)).toBe('/audio/hours/2026-12-05-laudes.mp3');
    });
});

describe('recordingExists', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
        [200, 'audio/mpeg', true],
        [404, 'audio/mpeg', false],
        [200, 'text/html', false],
    ])('status %i with %s', async (status, type, expected) => {
        const request = vi.fn().mockResolvedValue(new Response(null, { status, headers: { 'content-type': type } }));
        vi.stubGlobal('fetch', request);
        expect(await recordingExists('/a.mp3')).toBe(expected);
        expect(request.mock.calls[0][1]).toMatchObject({ method: 'HEAD' });
    });

    it('is false when the request fails (offline, or CORS not allowed)', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('blocked')));
        expect(await recordingExists('/a.mp3')).toBe(false);
    });
});

describe('playback hand-over', () => {
    it('gives the new player where the old one was, once', () => {
        leavePlayback('/a.mp3', 42.5, true, 1000);
        expect(takePlayback('/a.mp3', 1500)).toEqual({ time: 42.5, playing: true });
        expect(takePlayback('/a.mp3', 1500)).toBeNull();
    });

    it('does not carry over to another recording, or after a pause longer than a re-mount', () => {
        leavePlayback('/a.mp3', 10, true, 1000);
        expect(takePlayback('/b.mp3', 1200)).toBeNull();
        leavePlayback('/a.mp3', 10, true, 1000);
        expect(takePlayback('/a.mp3', 4000)).toBeNull();
    });

    it('can be looked at without being taken', () => {
        leavePlayback('/a.mp3', 3, false, 1000);
        expect(playbackWaiting('/a.mp3', 1100)).toBe(true);
        expect(playbackWaiting('/b.mp3', 1100)).toBe(false);
        expect(playbackWaiting('/a.mp3', 5000)).toBe(false);
        expect(takePlayback('/a.mp3', 1200)).toEqual({ time: 3, playing: false });
        expect(playbackWaiting('/a.mp3', 1300)).toBe(false);
    });
});
