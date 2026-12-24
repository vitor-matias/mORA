import { describe, expect, it } from 'vitest';
import { dayMasses, defaultMass } from './dayMasses';

// Invented text, in the markup the feed uses on the days named.
const body = (id: string) => `<p><strong>Antífona de entrada</strong><br />${id}</p><p><strong>LEITURA I</strong> Is 1</p><p><strong>EVANGELHO</strong> Lc 1</p>`;
const day = (title: string, htmlContent: string, ...others: [string, string][]) =>
    dayMasses({ saintOfDay: title, htmlContent, otherMasses: others.map(([t, text]) => ({ title: t, text })) });
const labels = (masses: { n: number; label: string }[]) => masses.map((m) => `${m.n} ${m.label}`);

describe('dayMasses', () => {
    it('offers one Mass on an ordinary day, and on an old cached one', () => {
        expect(labels(day('Terça-feira', body('a')))).toEqual(['1 Dia']);
        expect(dayMasses({ saintOfDay: 'Terça-feira', htmlContent: body('a') })).toHaveLength(1);
    });

    it('puts the separate Masses of Christmas in the order of the day, keeping their numbers', () => {
        const masses = day('NATAL DO SENHOR', `<p><b>MISSA DO DIA</b></p>${body('dia')}`,
            ['Missa da Noite', body('noite')], ['Missa da Aurora', body('aurora')]);
        expect(labels(masses)).toEqual(['2 Noite', '3 Aurora', '1 Dia']);
        expect(masses[0].html).toContain('noite');
    });

    it('cuts a text that holds the morning Mass and the vigil', () => {
        const masses = day('24 de dezembro – Missa matutina e Missa da Vigília',
            `<h1>Missa matutina</h1>${body('manha')}<h1><strong>MISSA DA VIGÍLIA</strong></h1>${body('vigilia')}`);
        expect(labels(masses)).toEqual(['1 Manhã', '2 Vigília']);
        expect(masses[0].html).not.toContain('vigilia');
        expect(masses[1].html).not.toContain('manha');
    });

    it('cuts the three Masses of All Souls', () => {
        expect(labels(day('Fiéis Defuntos', `<h2><b>Primeira Missa</b></h2>${body('a')}<h1>Segunda Missa</h1>${body('b')}<h1>Terceira Missa</h1>${body('c')}`)))
            .toEqual(['1 1.ª Missa', '2 2.ª Missa', '3 3.ª Missa']);
    });

    it('does not cut at headings before the readings, nor name the day after the vigil in its title', () => {
        expect(labels(day('Domingo XIII – Santos Pedro e Paulo (Missa da Vigília)', body('domingo'),
            ['Santos Pedro e Paulo (Missa da Vigília)', `<h3>Solenidade</h3><h2>Missa da vigília</h2>${body('v')}`])))
            .toEqual(['1 Dia', '2 Vigília']);
    });

    it('leaves out a Mass with no text, without renumbering the others', () => {
        const masses = day('NATAL DO SENHOR', '', ['Missa da Noite', body('noite')], ['Missa da Aurora', body('aurora')]);
        expect(labels(masses)).toEqual(['2 Noite', '3 Aurora']);
        expect(defaultMass(masses, '2026-12-25', new Date('2026-12-25T12:00'))).toBe(2);
        expect(day('Terça-feira', '')).toEqual([]);
    });

    it('never gives two Masses the same name', () => {
        expect(labels(day('Dia', body('a'), ['Missa ritual', body('b')]))).toEqual(['1 Dia', '2 Missa 2']);
    });
});

describe('defaultMass', () => {
    const eve = day('24', `<h1>Missa matutina</h1>${body('m')}<h1>Missa da vigília</h1>${body('v')}`);
    const christmas = day('NATAL', `<p>MISSA DO DIA</p>${body('d')}`, ['Missa da Noite', body('n')], ['Missa da Aurora', body('a')]);
    const inOneText = day('NATAL', ['DA NOITE', 'DA AURORA', 'DO DIA'].map((name) => `<h1>MISSA ${name}</h1>${body(name)}`).join(''));
    const thursday = day('Quinta-feira', `<p>MISSA VESPERTINA DA CEIA DO SENHOR</p>${body('c')}`, ['MISSA CRISMAL', body('k')]);
    const opens = (masses: ReturnType<typeof day>, date: string, now: string) =>
        masses.find((m) => m.n === defaultMass(masses, date, new Date(now)))?.label;

    it.each([
        [eve, '2026-12-24', '2026-12-24T15:59', 'Manhã'],
        [eve, '2026-12-24', '2026-12-24T16:00', 'Vigília'],
        [christmas, '2026-12-25', '2026-12-24T18:00', 'Dia'], // only looking ahead
        [christmas, '2026-12-25', '2026-12-24T21:00', 'Noite'],
        [christmas, '2026-12-25', '2026-12-25T00:30', 'Noite'],
        [christmas, '2026-12-25', '2026-12-25T07:00', 'Aurora'],
        [christmas, '2026-12-25', '2026-12-25T11:00', 'Dia'],
        [inOneText, '2026-12-25', '2026-12-25T11:00', 'Dia'],
        [christmas, '2026-12-25', '2026-12-27T07:00', 'Dia'], // looking back
        [thursday, '2026-04-02', '2026-04-02T10:00', 'Crismal'],
        [thursday, '2026-04-02', '2026-04-02T18:00', 'Ceia do Senhor'],
        [day('Terça-feira', body('a')), '2026-12-29', '2026-12-29T18:00', 'Dia'],
    ])('case %#', (masses, date, now, label) => {
        expect(opens(masses, date, now)).toBe(label);
    });
});
