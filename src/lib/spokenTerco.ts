import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { generateRosarySequence, mysteries, MYSTERY_LABELS, type MysteryDay } from './rosary';

/**
 * What a recording of the Terço or of a Coroa (spokenBeads.ts) says, bead by bead. Step ids are those of the
 * on-screen sequence, so the beads can follow the recording. Apart from the Coroas, whose texts the Terço
 * page, part of the first load, must not pull in.
 */
export interface SpokenRecording {
    id: string;
    /** Changes with any word said. The timing file carries it, so audio of older texts is not played. */
    fingerprint: string;
    steps: { id: string; texts: string[] }[];
}

const ORDINALS = ['Primeiro', 'Segundo', 'Terceiro', 'Quarto', 'Quinto'];

/** Words the voice reads badly, as it is told to say them. Only the recording changes; the screen keeps the spelling. */
const SAID_AS: [RegExp, string][] = [[/\bmulheres\b/g, 'mulhérs']];

/** One bead's text, a paragraph apart. The pauses are the audio pipeline's. */
export function step(id: string, texts: string[]) {
    return {
        id,
        texts: texts.flatMap((text) => text.split('\n\n')).map((text) => SAID_AS.reduce((said, [word, as]) => said.replace(word, as), text)),
    };
}

export function recording(id: string, steps: SpokenRecording['steps']): SpokenRecording {
    return { id, fingerprint: bytesToHex(sha256(utf8ToBytes(JSON.stringify(steps)))).slice(0, 16), steps };
}

export function tercoRecording(day: MysteryDay): SpokenRecording {
    return recording(`terco-${day}`, generateRosarySequence(day, 'beginner').map((s) => {
            if (s.type !== 'misterio') return step(s.id, [s.content]);
            const mystery = mysteries[day][s.decadeIndex! - 1];
            // "Primeiro mistério gozoso": the label is the plural.
            const kind = MYSTERY_LABELS[day].toLowerCase().replace(/s$/, '');
            return step(s.id, [
                `${ORDINALS[s.decadeIndex! - 1]} mistério ${kind}: ${mystery.title}.`,
                mystery.description,
                `Fruto: ${mystery.fruit}.`,
            ]);
    }));
}
