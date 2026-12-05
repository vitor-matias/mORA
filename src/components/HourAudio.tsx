import { useState } from "react";

/**
 * The player for an Hour's reading. It stays invisible until the browser has
 * read the file, so a day without audio shows nothing. Give it `key={src}`.
 */
export function HourAudio({ src, label }: { src: string; label: string }) {
    const [available, setAvailable] = useState(false);
    return (
        <audio
            controls
            preload="metadata"
            src={src}
            aria-label={`Ouvir ${label}`}
            onLoadedMetadata={() => setAvailable(true)}
            onError={() => setAvailable(false)}
            className={available ? "w-full h-10 shrink-0" : "hidden"}
        />
    );
}
