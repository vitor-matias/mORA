import { describe, expect, it } from 'vitest';
import { CHAPLETS, generateChapletSequence } from './chaplets';
import { spokenRecordings } from './spokenBeads';

describe('spokenRecordings', () => {
    const all = spokenRecordings();
    const said = (id: string) => all.find((r) => r.id === id)!.steps.flatMap((s) => s.texts);

    // `npx vitest run spokenBeads -u` rewrites it after a text changes.
    it('is what scripts/audio/beads.json holds', async () => {
        await expect(`${JSON.stringify(all, null, 1)}\n`).toMatchFileSnapshot('../../scripts/audio/beads.json');
    });

    it('records the four sets of mysteries and every chaplet', () => {
        expect(all.map((r) => r.id)).toEqual(
            ['terco-gozosos', 'terco-luminosos', 'terco-dolorosos', 'terco-gloriosos', ...CHAPLETS.map((c) => c.id)]);
    });

    it('never reads an instruction or an abbreviation in place of a prayer', () => {
        for (const text of all.flatMap((r) => said(r.id))) expect(text).not.toMatch(/Avé Maria…|Rezam?-se|vezes/);
    });

    it('says every Avé Maria that is only referred to on screen', () => {
        const hailMarys = (id: string) => said(id).filter((t) => /^(Louvado[^]*)?Av[eé] Maria, cheia/.test(t)).length;
        expect(hailMarys('terco-gozosos')).toBe(53);
        expect(hailMarys('franciscana')).toBe(7 * 10 + 2 + 1);
        expect(hailMarys('sete-dores')).toBe(1 + 7 * 7 + 3);
        expect(hailMarys('doze-estrelas')).toBe(12);
    });

    it('uses the step ids of the screen, and one fingerprint per text', () => {
        const chaplet = CHAPLETS[0];
        expect(all.find((r) => r.id === chaplet.id)!.steps.map((s) => s.id)).toEqual(generateChapletSequence(chaplet).map((s) => s.id));
        expect(new Set(all.map((r) => r.fingerprint)).size).toBe(all.length);
    });

    it('tells the voice how to say "mulheres", without touching the screen', () => {
        const spoken = all.flatMap((r) => r.steps.flatMap((s) => s.texts));
        expect(spoken.some((t) => /\bmulheres\b/.test(t))).toBe(false);
        expect(spoken.filter((t) => t.includes('entre as mulhérs'))).not.toHaveLength(0);
    });

    it('repeats what is said several times', () => {
        expect(said('divina-misericordia').filter((t) => t.startsWith('Deus santo'))).toHaveLength(3);
    });
});
