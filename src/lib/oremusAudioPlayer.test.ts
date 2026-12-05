import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OremusAudioPlayer, type AudioManifest } from './oremusAudioPlayer';

class FakeAudio extends EventTarget {
    src = '';
    preload = '';
    currentTime = 0;
    paused = true;
    fail = false;
    canPlayType() { return ''; }
    load() { this.currentTime = 0; }
    pause() { this.paused = true; }
    play() {
        if (this.fail) return Promise.reject(new Error('blocked'));
        this.paused = false;
        return Promise.resolve();
    }
    finish() { this.paused = true; this.dispatchEvent(new Event('ended')); }
}

function section(id: string) {
    const classes = new Set<string>();
    const element = {
        classes,
        getAttribute: () => id,
        scrollIntoView: vi.fn(),
        classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) },
        closest: (selector: string) => (selector === '[data-section-id]' ? element : null),
    };
    return element;
}

const manifest: AudioManifest = {
    date: '2026-12-05',
    hour: 'laudes',
    tracks: ['a', 'b', 'c'].map((id) => ({
        section_id: id, type: 'psalm', voice: 'cantor', hash: id,
        audio_opus: `/${id}.opus`, audio_mp3: `/${id}.mp3`, pause_after_ms: 800,
    })),
};

describe('OremusAudioPlayer', () => {
    let audios: FakeAudio[];
    let sections: ReturnType<typeof section>[];
    let click: ((event: Event) => void) | undefined;
    let player: OremusAudioPlayer;

    const sounding = () => audios.filter((a) => !a.paused).map((a) => a.src);
    const active = () => audios.find((a) => !a.paused)!;
    const highlighted = () => sections.filter((s) => s.classes.has('is-speaking')).map((s) => s.getAttribute());

    beforeEach(() => {
        vi.useFakeTimers();
        audios = [];
        sections = ['a', 'b', 'c'].map(section);
        click = undefined;
        vi.stubGlobal('document', {
            querySelectorAll: () => sections,
            addEventListener: (_: string, listener: (event: Event) => void) => { click = listener; },
            removeEventListener: () => { click = undefined; },
        });
        player = new OremusAudioPlayer(manifest, () => {
            const audio = new FakeAudio();
            audios.push(audio);
            return audio as unknown as HTMLAudioElement;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('falls back to mp3, preloads the next track and advances after the pause', () => {
        player.play();
        expect(sounding()).toEqual(['/a.mp3']);
        const spare = audios.find((a) => a.src === '/b.mp3')!;
        active().finish();
        vi.advanceTimersByTime(799);
        expect(sounding()).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(active()).toBe(spare);
        expect(highlighted()).toEqual(['b']);
    });

    it('resumes mid-track from the same position', () => {
        player.play();
        const audio = active();
        audio.currentTime = 4;
        player.pause();
        player.play();
        expect(active()).toBe(audio);
        expect(audio.currentTime).toBe(4);
    });

    it('cancels a pending pause, and resumes from it with the following track', () => {
        player.play();
        active().finish();
        player.pause();
        vi.advanceTimersByTime(5000);
        expect(sounding()).toEqual([]);
        player.play();
        expect(sounding()).toEqual(['/b.mp3']);
    });

    it('jumps to a clicked section, dropping the pending pause', () => {
        player.play();
        active().finish();
        click!({ target: sections[2] } as unknown as Event);
        vi.advanceTimersByTime(5000);
        expect(sounding()).toEqual(['/c.mp3']);
        expect(highlighted()).toEqual(['c']);
    });

    it('cleans up at the end of the hour and can start again', () => {
        player.play(2);
        active().finish();
        vi.advanceTimersByTime(800);
        expect(sounding()).toEqual([]);
        expect(highlighted()).toEqual([]);
        expect(click).toBeUndefined();
        player.play();
        expect(sounding()).toEqual(['/a.mp3']);
    });

    it('pauses when playback is refused, and retries on the next play', async () => {
        player.play();
        player.pause();
        audios.forEach((a) => { a.fail = true; });
        player.play();
        await vi.advanceTimersByTimeAsync(0);
        audios.forEach((a) => { a.fail = false; });
        player.play();
        expect(sounding()).toEqual(['/a.mp3']);
    });
});
