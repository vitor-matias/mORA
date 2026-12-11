import { useEffect, useState, type DependencyList } from "react";

/**
 * Where the collapsed title bar ends, for a player that docks under it; measured, as its height follows the
 * text size. `deps` are what can replace the header.
 */
export function useDockTop(deps: DependencyList): number {
    const [dockTop, setDockTop] = useState(0);
    useEffect(() => {
        const header = document.querySelector<HTMLElement>('header[data-page-header]');
        if (!header) return;
        // The collapsed bar's frosted layer ends --bar-shift above the header's own box, and the text must not show in between.
        const measure = () => {
            // From xl it does not collapse; it is still watched, for a window narrowed later.
            if (!header.classList.contains('page-header')) return;
            const style = getComputedStyle(header);
            setDockTop(Math.round(parseFloat(style.top) + header.offsetHeight - (parseFloat(style.getPropertyValue('--bar-shift')) || 0)));
        };
        const watch = new ResizeObserver(measure);
        watch.observe(header);
        // The header works out --bar-shift when the window changes, which can be after its own size has.
        let frame = 0;
        const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
        window.addEventListener('resize', later);
        return () => { watch.disconnect(); window.removeEventListener('resize', later); cancelAnimationFrame(frame); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);
    return dockTop;
}
