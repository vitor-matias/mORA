import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { findPassages, passageAt, readCues, type Cues, type Passage, moveFor } from '@/lib/readAlong';
import { lenis } from '@/lib/smoothScroll';
import { collapsedBottom } from '@/lib/useDockTop';
import { useWakeLock } from '@/lib/useWakeLock';

// How far a recording's length may be from its timings' (seconds) before they are of different recordings.
const SAME_LENGTH = 1;
// How long the page takes to glide to the words.
// The page moves at reading pace while the words stay on screen, and only goes faster to fetch them back.
const SPEED = 45; // px/s
// How far (px) the words may be from their place before the page moves for them.
const SLACK = 40;

// The line under the words being read: one for the page, drawn here because Safari often leaves a CSS highlight
// unpainted.
const lines = Object.assign(document.createElement('div'), { id: 'read-along' });
let drawnBy: object | null = null;
// The player last started: only its words are drawn, so a paused one that is sought does not take the line.
let voice: object | null = null;

/** Draws a line under each line of text in `range`. */
function underline(range: Range, host: Element): void {
    const root = range.commonAncestorContainer;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const part = document.createRange();
    const drawn: HTMLElement[] = [];
    // In the text, not on the body: what floats over the text (a button, the player) then covers the lines too.
    if (lines.parentNode !== host) host.append(lines);
    const origin = lines.getBoundingClientRect();
    // Text by text: asked of the whole range, a paragraph inside it answers with its box.
    for (let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
        if (!range.intersectsNode(node)) continue;
        part.selectNodeContents(node);
        if (node === range.startContainer) part.setStart(node, range.startOffset);
        if (node === range.endContainer) part.setEnd(node, range.endOffset);
        if (!part.toString().trim()) continue;
        for (const { left, bottom, width } of part.getClientRects()) {
            const line = document.createElement('i');
            line.style.cssText = `left:${left - origin.left}px;top:${bottom - origin.top - 2}px;width:${width}px`;
            drawn.push(line);
        }
    }
    lines.replaceChildren(...drawn);
}

/** Scrolls `by` pixels, eased at both ends; the reader's own touch or wheel stops it. Returns what stops it. */
function glide(by: number, duration: number, ended: () => void): () => void {
    const from = window.scrollY;
    const began = performance.now();
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    let frame = 0;
    const stop = () => {
        cancelAnimationFrame(frame);
        for (const event of events) window.removeEventListener(event, stop);
        ended();
    };
    const step = (now: number) => {
        const done = Math.min(1, Math.max(0, now - began) / duration);
        window.scrollTo({ top: from + (by * (1 - Math.cos(Math.PI * done))) / 2, behavior: 'instant' });
        if (done < 1) frame = requestAnimationFrame(step);
        else stop();
    };
    for (const event of events) window.addEventListener(event, stop, { passive: true });
    frame = requestAnimationFrame(step);
    return stop;
}

/** How far down the page's top is covered: by the collapsed title bar, or by the player docked under it. */
function coveredTop(audio: HTMLAudioElement): number {
    const box = audio.parentElement;
    const style = box && getComputedStyle(box);
    if (box && style?.position === 'sticky') return parseFloat(style.top) + box.offsetHeight;
    const header = document.querySelector<HTMLElement>('header[data-page-header].page-header');
    return header ? collapsedBottom(header) : 0;
}

/** Whether any of it is on screen. */
function inView(range: Range): boolean {
    const { top, bottom } = range.getBoundingClientRect();
    return bottom > 0 && top < window.innerHeight;
}

/**
 * Marks in `text` what the recording at `src` is saying, and keeps it on screen. `still` marks without moving the
 * page. Returns what the player calls as it plays. Does nothing where the recording has no timings.
 */
export function useReadAlong(src: string, text?: RefObject<HTMLElement | null>, still = false) {
    const cues = useRef<Cues | null>(null);
    const request = useRef<AbortController | null>(null);
    const found = useRef<{ printed: string; passages: Passage[] } | null>(null);
    const current = useRef<Passage | undefined>(undefined);
    /** The furthest words read, which the page follows. */
    const reached = useRef<Range | null>(null);
    const glided = useRef(0);
    const self = useRef({});
    const reflow = useRef<ResizeObserver | null>(null);
    const stopGlide = useRef<(() => void) | null>(null);
    const fetching = useRef<Passage | null>(null); // the words off screen the quick glide is after
    const [playing, setPlaying] = useState(false);
    const [following, setFollowing] = useState(false);
    // Reading along, nothing touches the screen, and it would go dark.
    useWakeLock(playing && following);

    const clear = useCallback(() => {
        // Another reading may have begun, and the line is then its own.
        if (drawnBy === self.current) lines.replaceChildren();
        reflow.current?.disconnect();
        current.current = undefined;
    }, []);
    useEffect(() => () => {
        request.current?.abort();
        request.current = null;
        stopGlide.current?.();
        clear();
    }, [src, clear]);

    const follow = (audio: HTMLAudioElement, passage: Passage) => {
        const passages = found.current?.passages ?? [];
        const until = passages[passages.indexOf(passage) + 1]?.start ?? audio.duration;
        const through = Math.min(1, Math.max(0, (audio.currentTime - passage.start) / (until - passage.start || 1)));
        const box = passage.range.getBoundingClientRect();
        const covered = coveredTop(audio);
        const by = moveFor(box, through, window.innerHeight, covered);
        if (Math.abs(by) <= SLACK) return;
        const off = box.bottom < 0 || box.top > window.innerHeight - 100; // unseen: below the screen or under the tab bar
        if (stopGlide.current && (!off || fetching.current === passage)) return; // on its way
        lenis?.reset();
        stopGlide.current?.();
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            window.scrollBy({ top: by, behavior: 'instant' });
            glided.current = performance.now();
            return;
        }
        fetching.current = off ? passage : null;
        const duration = off ? Math.min(1500, 600 + 0.4 * Math.abs(by)) : (Math.abs(by) / SPEED) * 1000;
        stopGlide.current = glide(by, duration, () => {
            stopGlide.current = null;
            glided.current = performance.now();
        });
    };

    const onTime = (audio: HTMLAudioElement) => {
        const root = text?.current;
        // readyState 0: the source is being swapped for the downloaded copy, and the time means nothing.
        if (!cues.current || !root || audio.readyState === 0 || voice !== self.current) return;
        if (!(Math.abs(audio.duration - cues.current.seconds) <= SAME_LENGTH)) return;
        const printed = root.textContent ?? '';
        // The text changes under the recording: a folded Invitatório, another mode of the Mass.
        if (found.current?.printed !== printed || found.current.passages.some((p) => !p.range.startContainer.isConnected)) {
            found.current = { printed, passages: findPassages(root, cues.current) };
            clear();
            reached.current = null; // it may be in text no longer on the page
        }
        // Auto-scroll moves the page, so where we were then says nothing of the reader.
        if (still) reached.current = null;
        const passage = passageAt(found.current.passages, audio.currentTime);
        if (passage === current.current) {
            if (passage && drawnBy === self.current) underline(passage.range, root); // the text may have moved
            // A long one goes on past the screen while it is said.
            if (passage && !still && !audio.paused && reached.current === passage.range && inView(passage.range)) follow(audio, passage);
            return;
        }
        clear();
        if (!passage) return;
        current.current = passage;
        drawnBy = self.current;
        underline(passage.range, root);
        // Paused, nothing else would draw the line again where the text has moved.
        reflow.current = new ResizeObserver(() => { if (drawnBy === self.current) underline(passage.range, root); });
        reflow.current.observe(root);
        // A reader who has scrolled away from the words is left alone until they are back, or press play or seek.
        const away = !!reached.current && !inView(reached.current) && !stopGlide.current && performance.now() - glided.current > 100;
        if (away) setFollowing(false);
        else if (!passage.repeat) setFollowing(true); // a repeat does not say whether the reader is still here
        // A response said again further up is marked, but the page does not go back and forth for it.
        if (still || audio.paused || passage.repeat) return;
        reached.current = passage.range;
        if (away) return;
        follow(audio, passage);
    };

    const onPlay = () => {
        setPlaying(true);
        voice = self.current;
        if (!text) return;
        // Another reading was paused for this one; this one may have no timings to draw over its line.
        if (drawnBy !== self.current) {
            lines.replaceChildren();
            drawnBy = null;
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
        stopGlide.current?.();
        clear();
    };
    const onPause = () => {
        setPlaying(false);
        stopGlide.current?.();
        reached.current = null;
    };
    const onEnded = () => {
        onPause();
        clear();
    };
    return { onPlay, onTime, onSeeking, onPause, onEnded };
}
