import Lenis from 'lenis';
import 'lenis/dist/lenis.css';

/**
 * Smooths wheel scrolling of the page. Null on touch-first devices: Lenis
 * leaves touch scrolling native, but its non-passive touch listeners would
 * still make every swipe wait on the main thread.
 *
 * While a glide is running Lenis writes its own position every frame, so call
 * `lenis?.reset()` before scrolling the page from code.
 */
export const lenis = window.matchMedia('(hover: hover) and (pointer: fine)').matches
    ? new Lenis({ autoRaf: true, allowNestedScroll: true })
    : null;
