// The podcast's bell for Completas: a real one, CC0 (see scripts/audio/config.yaml).
import bellUrl from '../../scripts/audio/assets/bell-completas.mp3';

/**
 * A bell to ring later, without a tap: iOS lets sound out only from an audio
 * context opened during one, so call this from the tap that starts the wait.
 * It does not ring after `until`, if the sound was that slow to arrive.
 * Web Audio rather than an <audio>, so an iPhone switched to silent stays silent.
 */
export function prepareBell(): { ring: (until: number) => void; close: () => void } {
    if (typeof AudioContext === 'undefined') return { ring: () => {}, close: () => {} };
    const context = new AudioContext();
    context.resume().catch(() => {});
    let ringing = false;
    const sound = fetch(bellUrl)
        .then((res) => res.arrayBuffer())
        .then((data) => context.decodeAudioData(data));
    // Without the bell the silence still ends on screen.
    sound.catch(() => {});
    return {
        ring: (until) => {
            sound.then(async (buffer) => {
                await context.resume();
                if (Date.now() > until) return context.close();
                const source = context.createBufferSource();
                source.buffer = buffer;
                source.connect(context.destination);
                source.onended = () => { context.close().catch(() => {}); };
                source.start();
                ringing = true;
            }).catch(() => {});
        },
        // A bell already ringing dies away by itself.
        close: () => { if (!ringing) context.close().catch(() => {}); },
    };
}
