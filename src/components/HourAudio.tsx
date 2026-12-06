import { useEffect, useState } from "react";
import { recordingExists } from "@/lib/hourAudio";

/**
 * The player for an Hour's reading, shown only when its file exists. Give it `key={src}`.
 * `className` adds to its own, so spacing around it goes when it does.
 */
export function HourAudio({ src, label, className = "" }: { src: string; label: string; className?: string }) {
    const [available, setAvailable] = useState(false);
    useEffect(() => {
        const request = new AbortController();
        recordingExists(src, request.signal).then(found => {
            if (!request.signal.aborted) setAvailable(found);
        });
        return () => request.abort();
    }, [src]);
    if (!available) return null;
    return (
        <audio
            controls
            preload="metadata"
            src={src}
            aria-label={`Ouvir ${label}`}
            className={`w-full h-10 shrink-0 ${className}`}
        />
    );
}
