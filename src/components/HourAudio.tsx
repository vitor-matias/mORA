import { useEffect, useRef, useState, type AudioHTMLAttributes, type CSSProperties, type RefObject } from "react";
import { leavePlayback, playbackWaiting, recordingExists, takePlayback } from "@/lib/hourAudio";
import { useReadAlong } from "@/lib/useReadAlong";
import { useAppStore } from "@/store/app";

/**
 * The player for an Hour's reading, shown only when its file exists. Give it `key={src}`.
 * `className` and `style` are for the box around it, so whatever they add goes when the player does.
 * `onShown` reports whether the box is on screen, for layout that has to clear it.
 * `events` are for a page that follows the playback.
 * `text` is where the words it says are printed, to mark them as they are said; `still`, without moving the page.
 */
export function HourAudio({ src, label, className = "", style, onShown, events, text, still }: { src: string; label: string; className?: string; style?: CSSProperties; onShown?: (shown: boolean) => void; events?: Pick<AudioHTMLAttributes<HTMLAudioElement>, "onLoadedMetadata" | "onTimeUpdate" | "onPlaying" | "onEnded">; text?: RefObject<HTMLElement | null>; still?: boolean }) {
    const readAlong = useAppStore((s) => s.readAlong);
    const along = useReadAlong(src, readAlong ? text : undefined, still);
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
    // iOS stops fetching a streamed recording in the background and the player stalls, so once it is
    // played the whole file is downloaded and played from memory.
    // shortcut: locking before the download ends can still stall, download before playing if it does.
    const download = useRef<AbortController | null>(null);
    const local = useRef<string | null>(null);
    const keepLocal = async () => {
        if (download.current) return;
        const request = (download.current = new AbortController());
        try {
            // no-store: the player's own request may be cached without the CORS headers this one needs.
            const response = await fetch(src, { cache: "no-store", signal: request.signal });
            if (!response.ok) throw new Error(`${response.status}`);
            const blob = await response.blob();
            const element = audio.current;
            if (request.signal.aborted || !element) return;
            const { currentTime, playbackRate, paused } = element;
            element.src = local.current = URL.createObjectURL(blob);
            element.currentTime = currentTime;
            element.playbackRate = playbackRate;
            if (!paused) element.play().catch(() => {});
        } catch {
            // Keep streaming; the next play tries again.
            if (download.current === request) download.current = null;
        }
    };
    useEffect(() => () => {
        download.current?.abort();
        download.current = null;
        if (local.current) URL.revokeObjectURL(local.current);
    }, []);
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
                {...events}
                onPlay={() => { keepLocal(); along.onPlay(); }}
                onPause={along.onPause}
                onSeeking={along.onSeeking}
                onTimeUpdate={(e) => { along.onTime(e.currentTarget); events?.onTimeUpdate?.(e); }}
                onEnded={(e) => { along.onEnded(); events?.onEnded?.(e); }}
                aria-label={`Ouvir ${label}`}
                className="block w-full h-10"
            />
        </div>
    );
}
