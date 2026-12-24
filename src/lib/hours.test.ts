import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatISODate } from './format';
import { getDefaultHoursDate, getHourForTime, parseHourParam, prayedDay } from './hours';

describe('getDefaultHoursDate', () => {
    // Saturday night's Completas belongs to Saturday, even at 00:30 on Sunday.
    it('stays on yesterday while Completas is still on offer', () => {
        const at = new Date(2026, 10, 8, 0, 30);
        expect(getHourForTime(at).id).toBe('completas');
        expect(formatISODate(getDefaultHoursDate(at))).toBe('2026-11-07');
    });

    it('moves to the calendar day at 02:00', () => {
        expect(formatISODate(getDefaultHoursDate(new Date(2026, 10, 8, 2, 0)))).toBe('2026-11-08');
        expect(formatISODate(getDefaultHoursDate(new Date(2026, 10, 8, 21, 30)))).toBe('2026-11-08');
    });

    it('crosses a month boundary', () => {
        expect(formatISODate(getDefaultHoursDate(new Date(2026, 11, 1, 1, 0)))).toBe('2026-11-30');
    });
});

describe('prayedDay', () => {
    afterEach(() => vi.useRealTimers());
    it('keeps a Terço begun before midnight on its own day, but not one left open overnight', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 10, 8, 0, 10));
        expect(prayedDay('2026-11-07')).toBe('2026-11-07');
        expect(prayedDay('2026-11-08')).toBe('2026-11-08');
        vi.setSystemTime(new Date(2026, 10, 8, 9));
        expect(prayedDay('2026-11-07')).toBe('2026-11-08');
    });
});

describe('parseHourParam', () => {
    it('reads the first Vespers as Vespers with that choice', () => {
        expect(parseHourParam('vesperas-i')).toEqual({ hour: 'vesperas', subHour: 'Vésperas I' });
        expect(parseHourParam('laudes')).toEqual({ hour: 'laudes', subHour: null });
    });
});
