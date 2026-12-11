import { useCallback, useEffect, useRef, useState } from "react";
import { HourAudio } from "@/components/HourAudio";
import { beadAt, beadCuesUrl, beadTrack } from "@/lib/hourAudio";
import { useDockTop } from "@/lib/useDockTop";
import type { SpokenRecording } from "@/lib/spokenTerco";

/**
 * The spoken Terço or Coroa: the beads follow the recording, and turning a bead by hand moves the recording
 * to it. Without `stepIndex` (the one-page views) it only plays. Shows nothing until both the recording and
 * its bead times exist.
 */
export function BeadAudio({ recording, label, stepIndex, onStep, onPlaying, onEnded }: {
    recording: SpokenRecording;
    label: string;
    stepIndex?: number;
    onStep?: (index: number) => void;
    onPlaying?: () => void;
    onEnded?: () => void;
}) {
    const url = beadCuesUrl(import.meta.env.VITE_AUDIO_BASE_URL, recording.id);
    const [cues, setCues] = useState<unknown>(null);
    useEffect(() => {
        if (!url) return;
        const request = new AbortController();
        fetch(url, { cache: "no-cache", signal: request.signal })
            .then((response) => (response.ok ? response.json() : null))
            .then(setCues)
            .catch(() => {}); // no recording, or offline: the beads are turned by hand
        return () => request.abort();
    }, [url]);

    const track = beadTrack(cues, recording);
    const starts = track?.starts ?? null;
    const audio = useRef<HTMLAudioElement>(null);
    const startsKey = starts?.join();
    const latest = useRef(starts);
    useEffect(() => { latest.current = starts; });
    const seek = useCallback(() => {
        if (stepIndex === undefined) return;
        const element = audio.current;
        const times = latest.current;
        const to = times?.[stepIndex]; // a saved step could be past the last bead
        if (element && times && to !== undefined && beadAt(times, element.currentTime) !== stepIndex) element.currentTime = to;
    }, [stepIndex]);
    // A bead turned by hand. One the recording turned already matches, so nothing moves.
    useEffect(seek, [seek, startsKey]);

    const dockTop = useDockTop([]);

    if (!url || !track || !starts) return null;
    const src = url.replace(/[^/]+$/, track.audio);
    return (
        <HourAudio
            src={src}
            label={label}
            // Docked under the title bar below lg, as in the Liturgia das Horas.
            className="max-lg:sticky max-lg:z-20 -mx-6 px-6 py-2 mb-2 bg-[rgb(var(--app-bg))]"
            style={{ top: dockTop }}
            events={{
                onLoadedMetadata: (e) => {
                    audio.current = e.currentTarget;
                    seek();
                },
                onTimeUpdate: (e) => {
                    // readyState 0: the source is being swapped for the downloaded copy, and the time means nothing.
                    if (stepIndex === undefined || e.currentTarget.readyState === 0 || e.currentTarget.seeking) return;
                    const index = beadAt(starts, e.currentTarget.currentTime);
                    if (index !== stepIndex) onStep?.(index);
                },
                onPlaying,
                onEnded,
            }}
        />
    );
}
