import { useEffect, useRef, useState } from "react";
import { leavePlayback, recordingExists, takePlayback } from "@/lib/hourAudio";

/**
 * The player for an Hour's reading, shown only when its file exists. Give it `key={src}`.
 * `className` adds to its own, so spacing around it goes when it does.
 */
export function HourAudio({ src, label, className = "" }: { src: string; label: string; className?: string }) {
    const [available, setAvailable] = useState(false);
    const audio = useRef<HTMLAudioElement>(null);
    useEffect(() => {
        const request = new AbortController();
        recordingExists(src, request.signal).then(found => {
            if (!request.signal.aborted) setAvailable(found);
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
    if (!available) return null;
    return (
        <audio
            ref={audio}
            controls
            preload="metadata"
            src={src}
            aria-label={`Ouvir ${label}`}
            className={`w-full h-10 shrink-0 ${className}`}
        />
    );
}
