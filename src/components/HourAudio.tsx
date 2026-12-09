import { useEffect, useRef, useState, type CSSProperties } from "react";
import { leavePlayback, playbackWaiting, recordingExists, takePlayback } from "@/lib/hourAudio";

/**
 * The player for an Hour's reading, shown only when its file exists. Give it `key={src}`.
 * `className` and `style` are for the box around it, so whatever they add goes when the player does.
 * `onShown` reports whether the box is on screen, for layout that has to clear it.
 */
export function HourAudio({ src, label, className = "", style, onShown }: { src: string; label: string; className?: string; style?: CSSProperties; onShown?: (shown: boolean) => void }) {
    const [available, setAvailable] = useState(false);
    const audio = useRef<HTMLAudioElement>(null);
    useEffect(() => {
        const request = new AbortController();
        // A player that has just been replaced already proved the file exists, so there is no need to ask again
        // and keep the sound waiting. (Its cleanup has run by now: unmounts come before mounts.)
        const found = playbackWaiting(src) ? Promise.resolve(true) : recordingExists(src, request.signal);
        found.then(exists => {
            if (!request.signal.aborted) setAvailable(exists);
        });
        return () => request.abort();
    }, [src]);
    // Carry on from the player this one replaces, or hand over to the one that replaces it.
    useEffect(() => {
        const element = audio.current;
        if (!available || !element) return;
        const before = takePlayback(src);
        if (before) {
            element.currentTime = before.time;
            // Refused where playing needs a tap on this very element (iOS): it then waits, in place.
            if (before.playing) element.play().catch(() => {});
        }
        return () => leavePlayback(src, element.currentTime, !element.paused && !element.ended);
    }, [available, src]);
    useEffect(() => {
        onShown?.(available);
        return () => onShown?.(false);
    }, [available, onShown]);
    if (!available) return null;
    return (
        <div className={className} style={style}>
            <audio
                ref={audio}
                controls
                preload="metadata"
                src={src}
                aria-label={`Ouvir ${label}`}
                className="block w-full h-10"
            />
        </div>
    );
}
