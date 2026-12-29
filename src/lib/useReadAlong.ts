import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { findPassages, passageAt, readCues, type Cues, type Passage } from '@/lib/readAlong';
import { lenis } from '@/lib/smoothScroll';
import { useWakeLock } from '@/lib/useWakeLock';

const NAME = 'read-along';
// How far a recording's length may be from its timings' (seconds) before they are of different recordings.
const SAME_LENGTH = 1;
// How long the page may take to glide to the words.
const GLIDE_MS = 1000;

/** Whether any of it is on screen. */
function inView(range: Range): boolean {
    const { top, bottom } = range.getBoundingClientRect();
    return bottom > 0 && top < window.innerHeight;
}

/**
 * Marks in `text` what the recording at `src` is saying, and keeps it on screen. `still` marks without moving the
 * page. Returns what the player calls as it plays. Does nothing where the recording has no timings or the
 * browser cannot mark text (the CSS Custom Highlight API).
 */
export function useReadAlong(src: string, text?: RefObject<HTMLElement | null>, still = false) {
    const cues = useRef<Cues | null>(null);
    const request = useRef<AbortController | null>(null);
    const found = useRef<{ printed: string; passages: Passage[] } | null>(null);
    const current = useRef<Passage | undefined>(undefined);
    /** The furthest words read, which the page follows. */
    const reached = useRef<Range | null>(null);
    const glided = useRef(0);
    const mark = useRef<Highlight | null>(null);
    const marked = useRef<HTMLElement | null>(null);
    const [playing, setPlaying] = useState(false);
    const [following, setFollowing] = useState(false);
    // Reading along, nothing touches the screen, and it would go dark.
    useWakeLock(playing && following);

    const clear = useCallback(() => {
        // Another reading may have begun, and the mark is then its own.
        if (mark.current && CSS.highlights.get(NAME) === mark.current) CSS.highlights.delete(NAME);
        mark.current?.clear();
        mark.current = null;
        current.current = undefined;
        // Safari repaints the letters but not the whole height of the mark, and leaves slivers of it; a change of
        // background too faint to see has it repaint all of the text.
        const style = marked.current?.style;
        if (style) style.backgroundColor = style.backgroundColor ? '' : 'rgb(0 0 0 / 0.004)';
        marked.current = null;
    }, []);
    useEffect(() => () => {
        request.current?.abort();
        request.current = null;
        clear();
    }, [src, clear]);

    const onTime = (audio: HTMLAudioElement) => {
        const root = text?.current;
        // readyState 0: the source is being swapped for the downloaded copy, and the time means nothing.
        if (!cues.current || !root || audio.readyState === 0) return;
        if (!(Math.abs(audio.duration - cues.current.seconds) <= SAME_LENGTH)) return;
        const printed = root.textContent ?? '';
        // The text changes under the recording: a folded Invitatório, another mode of the Mass.
        if (found.current?.printed !== printed || found.current.passages.some((p) => !p.range.startContainer.isConnected)) {
            found.current = { printed, passages: findPassages(root, cues.current) };
            clear();
        }
        const passage = passageAt(found.current.passages, audio.currentTime);
        if (passage === current.current) return;
        // Taken away first: Safari leaves the old words marked when a mark is only replaced.
        clear();
        if (!passage) return;
        current.current = passage;
        marked.current = root;
        mark.current = new Highlight(passage.range);
        CSS.highlights.set(NAME, mark.current);
        if (!passage.repeat) setFollowing(true); // a repeat does not say whether the reader is still here
        // A response said again further up is marked, but the page does not go back and forth for it.
        if (still || audio.paused || passage.repeat) return;
        // A reader who has scrolled away from the words is left alone until they are back, or press play or seek.
        const away = reached.current && !inView(reached.current) && performance.now() - glided.current > GLIDE_MS;
        reached.current = passage.range;
        setFollowing(!away);
        if (away) return;
        const { top, bottom } = passage.range.getBoundingClientRect();
        const line = Math.max(window.innerHeight * 0.3, 180); // clear of the title bar and the docked player
        if (top >= line * 0.8 && bottom <= window.innerHeight * 0.75) return;
        lenis?.reset();
        glided.current = performance.now();
        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollBy({ top: top - line, behavior: calm ? 'auto' : 'smooth' });
    };

    const onPlay = () => {
        setPlaying(true);
        if (!text || !('highlights' in CSS)) return;
        // Another reading was paused for this one; this one may have no timings to mark over it.
        const other = CSS.highlights.get(NAME);
        if (other && other !== mark.current) {
            other.clear();
            CSS.highlights.delete(NAME);
            marked.current = text.current;
        }
        clear(); // the same words are then marked, and followed, anew
        if (request.current) return;
        const asked = (request.current = new AbortController());
        fetch(src.replace('/audio/hours/', '/manifests/').replace(/\.mp3$/, '.json'), { cache: 'no-cache', signal: asked.signal })
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
            .then((manifest) => { if (!asked.signal.aborted) cues.current = readCues(manifest); })
            .catch(() => { if (request.current === asked) request.current = null; }); // the next play asks again
    };

    const onSeeking = () => {
        reached.current = null;
        current.current = undefined;
    };
    const onPause = () => {
        setPlaying(false);
        reached.current = null;
    };
    const onEnded = () => {
        onPause();
        clear();
    };
    return { onPlay, onTime, onSeeking, onPause, onEnded };
}
