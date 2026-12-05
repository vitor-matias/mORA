/**
 * Sequential player for one Hour's pre-generated audio (scripts/audio), with
 * liturgical pauses, section highlighting and lock-screen controls.
 */
export interface AudioTrack {
    section_id: string;
    type: string;
    voice: string;
    hash: string;
    audio_opus: string;
    audio_mp3: string;
    pause_after_ms: number;
}

export interface AudioManifest {
    date: string;
    hour: string;
    tracks: AudioTrack[];
}

const SECTION = '[data-section-id]';
const SPEAKING = 'is-speaking';

export class OremusAudioPlayer {
    private manifest: AudioManifest;
    private current: HTMLAudioElement;
    private spare: HTMLAudioElement;
    private useOpus: boolean;
    private index = 0;
    private loaded = -1;
    private preloaded = -1;
    private playing = false;
    private inGap = false;
    private attempt = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(manifest: AudioManifest, createAudio: () => HTMLAudioElement = () => new Audio()) {
        this.manifest = manifest;
        this.current = createAudio();
        this.spare = createAudio();
        this.useOpus = this.current.canPlayType('audio/ogg; codecs="opus"') !== '';
        for (const audio of [this.current, this.spare]) {
            audio.addEventListener('ended', () => this.onEnded(audio));
            audio.addEventListener('error', () => this.onFailure(audio));
        }
    }

    /** With no index: start, or resume where pause() left off. */
    play(index?: number): void {
        if (index !== undefined) this.start(index);
        else if (this.playing) return;
        else if (this.inGap) this.start(this.index + 1);
        else if (this.loaded === this.index) this.resume();
        else this.start(this.index);
    }

    pause(): void {
        this.playing = false;
        this.attempt++;
        clearTimeout(this.timer);
        this.current.pause();
        this.setPlaybackState('paused');
    }

    stop(): void {
        this.pause();
        this.index = 0;
        this.loaded = -1;
        this.inGap = false;
        this.highlight(null);
        document.removeEventListener('click', this.onClick);
        this.bindMediaSession(false);
    }

    next(): void {
        this.start(this.index + 1);
    }

    previous(): void {
        this.start(this.index - 1);
    }

    private start(requested: number): void {
        const index = Math.max(0, requested);
        const track = this.manifest.tracks[index];
        if (!track) {
            this.stop();
            return;
        }
        clearTimeout(this.timer);
        this.current.pause();
        if (index === this.preloaded) {
            [this.current, this.spare] = [this.spare, this.current];
            this.preloaded = -1;
        } else if (index !== this.loaded) {
            this.current.src = this.url(track);
        }
        // A reused or previously played element is not necessarily at the start.
        if (this.current.currentTime > 0) this.current.currentTime = 0;
        this.index = this.loaded = index;
        this.inGap = false;

        // Adding the same listener twice is a no-op.
        document.addEventListener('click', this.onClick);
        this.bindMediaSession(true);
        this.highlight(track.section_id);
        this.resume();
        this.preload(index + 1);
    }

    private resume(): void {
        this.playing = true;
        const attempt = ++this.attempt;
        const audio = this.current;
        this.setPlaybackState('playing');
        // Rejects on blocked autoplay or a bad source; a superseded attempt is ignored.
        audio.play().catch(() => {
            if (attempt === this.attempt) this.onFailure(audio);
        });
    }

    private preload(index: number): void {
        const track = this.manifest.tracks[index];
        if (!track) return;
        this.spare.preload = 'auto';
        this.spare.src = this.url(track);
        this.spare.load();
        this.preloaded = index;
    }

    private url(track: AudioTrack): string {
        return this.useOpus ? track.audio_opus : track.audio_mp3;
    }

    private onEnded(audio: HTMLAudioElement): void {
        if (audio !== this.current || !this.playing) return;
        this.inGap = true;
        // shortcut: a timer may be throttled on a locked phone; if so, bake the pauses into the audio.
        this.timer = setTimeout(() => this.start(this.index + 1), this.manifest.tracks[this.index].pause_after_ms);
    }

    private onFailure(audio: HTMLAudioElement): void {
        if (audio !== this.current) {
            this.preloaded = -1;
            return;
        }
        if (!this.playing) return;
        this.loaded = -1; // so the next play() fetches it again
        this.pause();
    }

    private onClick = (event: Event): void => {
        const target = event.target as Element;
        if (target.closest('a, button, input')) return;
        const id = target.closest(SECTION)?.getAttribute('data-section-id');
        const index = this.manifest.tracks.findIndex((t) => t.section_id === id);
        if (index >= 0) this.start(index);
    };

    private highlight(sectionId: string | null): void {
        const reduceMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        for (const element of document.querySelectorAll(SECTION)) {
            const active = element.getAttribute('data-section-id') === sectionId;
            element.classList.toggle(SPEAKING, active);
            if (active) element.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
        }
    }

    private bindMediaSession(active: boolean): void {
        const session = globalThis.navigator?.mediaSession;
        if (!session) return;
        const { hour } = this.manifest;
        session.metadata = active
            ? new MediaMetadata({ title: hour.charAt(0).toUpperCase() + hour.slice(1), artist: 'oremus.pt' })
            : null;
        session.setActionHandler('play', active ? () => this.play() : null);
        session.setActionHandler('pause', active ? () => this.pause() : null);
        session.setActionHandler('previoustrack', active ? () => this.previous() : null);
        session.setActionHandler('nexttrack', active ? () => this.next() : null);
        if (!active) session.playbackState = 'none';
    }

    private setPlaybackState(state: MediaSessionPlaybackState): void {
        const session = globalThis.navigator?.mediaSession;
        if (session) session.playbackState = state;
    }
}
