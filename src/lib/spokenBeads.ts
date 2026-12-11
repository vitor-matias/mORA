import { CHAPLETS, generateChapletSequence, type Chaplet } from './chaplets';
import { mysteries, type MysteryDay } from './rosary';
import { recording, step, tercoRecording, type SpokenRecording } from './spokenTerco';

export function coroaRecording(chaplet: Chaplet): SpokenRecording {
    const prayers = { abertura: chaplet.opening, final: chaplet.ending };
    return recording(chaplet.id, generateChapletSequence(chaplet).map((s) => {
            if (s.kind === 'anuncio') {
                return step(s.id, [`${chaplet.groups[s.groupIndex! - 1].title}.`, s.content]);
            }
            if (s.kind === 'abertura' || s.kind === 'final') {
                const prayer = prayers[s.kind][Number(s.id.split('-')[1])];
                return step(s.id, prayer.spoken ?? Array<string>(prayer.repeat ?? 1).fill(prayer.text));
            }
            if (s.kind === 'remate') {
                const prayer = chaplet.afterEachGroup!;
                return step(s.id, Array<string>(prayer.repeat ?? 1).fill(prayer.text));
            }
            // The Doze Estrelas print only the incipit after each praise.
            return step(s.id, [s.content.replace('Avé Maria…', chaplet.smallBead.text)]);
    }));
}

/** Everything scripts/audio/beads.py records, kept in scripts/audio/beads.json by the test. */
export function spokenRecordings(): SpokenRecording[] {
    return [...(Object.keys(mysteries) as MysteryDay[]).map(tercoRecording), ...CHAPLETS.map(coroaRecording)];
}
