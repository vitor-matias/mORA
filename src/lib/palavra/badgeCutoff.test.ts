// @vitest-environment node
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS server module, no types
import { sentInTime } from '../../../server/palavra/badges.js';

describe('sentInTime', () => {
    // Old app builds still send late games, and the job retries for weeks: a
    // podium that moved between runs could hand one player two medals.
    it('counts nothing sent after the month ended', () => {
        const at = (iso: string) => ({ created_at: Date.parse(iso) / 1000 });
        expect(sentInTime(at('2026-12-31T23:59:59Z'), '2026-12')).toBe(true);
        expect(sentInTime(at('2027-01-01T00:00:00Z'), '2026-12')).toBe(false);
    });
});
