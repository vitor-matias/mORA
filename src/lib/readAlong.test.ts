// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { findPassages, passageAt, readCues, moveFor } from './readAlong';

// As scripts/audio/daily.py makes it; its test has the same expected values for the same words.
function fingerprint(text: string) {
    const letters = [...text.normalize('NFD').toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
    return { letters: letters.length, sum: letters.reduce((sum, c) => (Math.imul(sum, 31) + c.codePointAt(0)!) >>> 0, 0) };
}

function marked(html: string, said: string[]) {
    const root = document.createElement('div');
    root.innerHTML = html;
    const pieces = said.map((text, i) => ({ ...fingerprint(text), start: i * 10, end: i * 10 + 8 }));
    return findPassages(root, { seconds: said.length * 10, pieces })
        .map(({ start, range, repeat }) => [start, range.toString().replace(/\s+/g, ' '), ...(repeat ? ['again'] : [])]);
}

const RED = (text: string) => `<span style="color: #ff0000;">${text}</span>`;

describe('fingerprint', () => {
    it('is the one the recordings are made with', () => {
        expect(fingerprint('Glória ao Pai,\n1 só Deus!')).toEqual({ letters: 18, sum: 23807586 });
    });
});

describe('findPassages', () => {
    it('finds half-verses across accents, marks, line breaks and markup, with their punctuation', () => {
        expect(marked(`<p>${RED('Ant. 1')} Vinde, <b>S</b>enhor.</p><p>O Senhor é meu pastor: ${RED('*')}<br>nada me falta.</p>`,
            ['Vinde, Senhor.', 'O Senhor é meu pastor:', 'nada me falta.']))
            .toEqual([[0, 'Vinde, Senhor.'], [10, 'O Senhor é meu pastor:'], [20, 'nada me falta.']]);
    });

    it('marks nothing for words that are not printed, and does not find them inside others', () => {
        expect(marked('<p>Vinde, adoremos o Senhor.</p><p>Deus eterno.</p>', ['Vinde, adoremos o Senhor.', 'Oremos.', 'Deus eterno.', 'Amen.']))
            .toEqual([[0, 'Vinde, adoremos o Senhor.'], [20, 'Deus eterno.']]);
    });

    it('goes back for a response printed once, and on from where it was', () => {
        expect(marked('<p>Oremos ao Pai: <em>Ouvi-nos, Senhor.</em></p><p>Pela Igreja santa.</p><p>Pelos pobres.</p>',
            ['Pela Igreja santa.', 'Ouvi-nos, Senhor.', 'Pelos pobres.', 'Ouvi-nos, Senhor.']))
            .toEqual([[0, 'Pela Igreja santa.'], [10, 'Ouvi-nos, Senhor.', 'again'], [20, 'Pelos pobres.'], [30, 'Ouvi-nos, Senhor.', 'again']]);
    });

    it('goes back to the refrain, not to a verse with the same words', () => {
        expect(marked('<h3>Refrão: Mostrai-me os caminhos.</h3><p>Mostrai-me os caminhos,<br>ensinai-me as veredas.</p>',
            ['Mostrai-me os caminhos.', 'Mostrai-me os caminhos,', 'ensinai-me as veredas.', 'Mostrai-me os caminhos.']).at(-1))
            .toEqual([30, 'Mostrai-me os caminhos.', 'again']);
    });

    it('is not led astray by an unread passage that opens like the one read', () => {
        const comment = 'Um comentário que não se lê. '.repeat(100);
        expect(marked(`<p>Louvai o Senhor.</p><p>${comment}</p><p>Louvai o Senhor.</p><p>Todos os povos, aclamai.</p>`,
            ['Louvai o Senhor.', 'Todos os povos, aclamai.']).at(-1)).toEqual([10, 'Todos os povos, aclamai.']);
        expect(marked(`<p>Salmo santo.</p><p>${comment}</p><p>Amen.</p>`, ['Salmo santo.', 'Amen.'])).toEqual([[0, 'Salmo santo.']]);
    });

    it('follows a long piece by sentence, each at its share of the time', () => {
        const [a, b] = [`Naquele tempo ${'disse Jesus '.repeat(6)}aos discípulos.`, `Em verdade ${'vos digo '.repeat(9)}isto.`];
        const found = marked(`<p>${a} ${b}</p>`, [`${a} ${b}`]);
        expect(found.map(([, text]) => String(text).trim())).toEqual([a, b]);
        expect(found[1][0]).toBeCloseTo(8 * fingerprint(a).letters / fingerprint(a + b).letters);
    });

    it('passes over what is in brackets, which is not said, also across paragraphs', () => {
        expect(marked('<p>Deus amou o mundo (cf. Jo 3, 16) e deu-nos o Filho.</p><p>Assim fala o Senhor (aos que ouvem:</p><p>vinde a mim) e vivei.</p>',
            ['Deus amou o mundo e deu-nos o Filho.', 'Assim fala o Senhor e vivei.']).map(([, text]) => text))
            .toEqual(['Deus amou o mundo (cf. Jo 3, 16) e deu-nos o Filho.', 'Assim fala o Senhor (aos que ouvem:vinde a mim) e vivei.']);
    });

    it('does not let a bracket left open hide the text up to a distant closer', () => {
        const long = 'Bendito seja Deus. '.repeat(30);
        expect(marked(`<p>Assim (diz o Senhor.</p><p>${long}</p><p>Vinde a mim) todos.</p>`,
            ['Assim (diz o Senhor.', 'Vinde a mim) todos.']).map(([, text]) => text))
            .toEqual(['Assim (diz o Senhor.', 'Vinde a mim) todos.']);
    });

    it('marks nothing in a reading’s title, which is not read, however like the Alleluia verse', () => {
        expect(marked('<p class="reading-section-header" id="evangelho">EVANGELHO <span class="reading-title">«Luz para se revelar às nações»</span></p><p>Luz para se revelar às nações.</p>',
            ['Luz para se revelar às nações']).map(([, text]) => text))
            .toEqual(['Luz para se revelar às nações.']);
    });

    it('reads the guided Mass’s Alleluia or Lent acclamation, printed in its header', () => {
        expect(marked('<p class="reading-section-header" id="aclamacao-antes-do-evangelho"><span class="reading-title">Luz para se revelar às nações</span></p><p class="reading-section-header" id="evangelho">EVANGELHO <span class="reading-title">«Luz para se revelar às nações»</span></p>',
            ['Luz para se revelar às nações'])).toHaveLength(1);
    });

    it('passes over a long aside closed in its paragraph, and is not confused by one left open before it', () => {
        const aside = `Antes (${'uma nota '.repeat(45)}) e depois.`;
        expect(marked(`<p>${aside}</p>`, ['Antes e depois.'])).toHaveLength(1);
        expect(marked('<p>Assim (diz o Senhor.</p><p>Pai (nota) do céu.</p>', ['Assim (diz o Senhor.', 'Pai do céu.']))
            .toHaveLength(2);
    });

    it('closes a bracket only with its own kind, as the recording does', () => {
        expect(marked('<p>Pai [ver (cf. Jo) e mais] do céu.</p>', ['Pai do céu.']).map(([, text]) => text))
            .toEqual(['Pai [ver (cf. Jo) e mais] do céu.']);
    });

    it('finds nothing in another text or an empty one', () => {
        expect(marked('<p>Outro texto.</p>', ['Louvai o Senhor.'])).toEqual([]);
        expect(marked('', ['Louvai o Senhor.'])).toEqual([]);
    });
});

describe('passageAt', () => {
    it('keeps the last words begun until the next ones', () => {
        const [a, b] = [0, 5].map((start) => ({ start, range: document.createRange(), repeat: false }));
        expect([0, 4, 4.8, 90].map((time) => passageAt([a, b], time))).toEqual([a, a, b, b]);
        expect(passageAt([b], 1)).toBeUndefined();
    });
});

describe('readCues', () => {
    it('takes only a manifest with timings', () => {
        const track = { hash: 'x', start: 0, end: 1, letters: 4, sum: 9 };
        expect(readCues({ seconds: 2, tracks: [track] })).toEqual({ seconds: 2, pieces: [track] });
        for (const old of [null, 'x', {}, { tracks: [track] }, { seconds: 2, tracks: [{ hash: 'x' }] }]) expect(readCues(old)).toBeNull();
    });
});

describe('moveFor', () => {
    it('leaves the page be while the words are within the reading area', () => {
        expect(moveFor({ top: 300, bottom: 360 }, 0, 800)).toBe(0);
        expect(moveFor({ top: 560, bottom: 620 }, 0, 800)).toBe(0);
    });

    it('brings them to its top once they are not', () => {
        expect(moveFor({ top: 620, bottom: 680 }, 0, 800)).toBe(500);
        expect(moveFor({ top: -40, bottom: 20 }, 0, 800)).toBe(-160);
    });

    it('goes by the line being said in words taller than the area', () => {
        expect(moveFor({ top: 200, bottom: 1200 }, 0.2, 800)).toBe(0);
        expect(moveFor({ top: 200, bottom: 1200 }, 0.6, 800)).toBe(680);
    });

    it('keeps them below what covers the top of the page', () => {
        // The docked player under a phone's notch: words behind it are moved out, and others brought just below it.
        expect(moveFor({ top: 140, bottom: 170 }, 0, 912, 185)).toBe(-61);
        expect(moveFor({ top: 800, bottom: 860 }, 0, 912, 185)).toBe(599);
    });
});
