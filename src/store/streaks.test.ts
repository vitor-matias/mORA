import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { completedDates, emptyStreaks, mergeStreaks, streaksEqual, useAppStore } from './app';

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 28, 12)); // Wed 28 Oct 2026
    useAppStore.setState({ streaks: emptyStreaks() });
});
afterEach(() => vi.useRealTimers());

describe('completedDates', () => {
    it('infers the unbroken run from a snapshot with no history', () => {
        expect(completedDates({ days: 3, lastCompletedDate: '2026-10-27' }))
            .toEqual(['2026-10-25', '2026-10-26', '2026-10-27']);
    });

    it('drops malformed and future dates', () => {
        expect(completedDates({ days: 0, lastCompletedDate: null, history: ['x', '2026-10-30', '2026-10-01'] }))
            .toEqual(['2026-10-01']);
    });
});

describe('incrementStreak history', () => {
    it('keeps a broken earlier run alongside today', () => {
        useAppStore.setState({ streaks: { ...emptyStreaks(), liturgy: { days: 2, lastCompletedDate: '2026-10-25' } } });
        useAppStore.getState().incrementStreak('liturgy');
        const s = useAppStore.getState().streaks.liturgy;
        expect(s.days).toBe(1);
        expect(s.history).toEqual(['2026-10-24', '2026-10-25', '2026-10-28']);
    });
});

describe('incrementStreak for a given day', () => {
    const pray = (date?: string) => {
        useAppStore.getState().incrementStreak('hour_completas', date);
        return useAppStore.getState().streaks.hour_completas;
    };
    const start = (days: number, lastCompletedDate: string, history?: string[]) =>
        useAppStore.setState({ streaks: { ...emptyStreaks(), hour_completas: { days, lastCompletedDate, history } } });

    it("keeps the run when Completas is prayed after midnight, and leaves tonight's to pray", () => {
        start(2, '2026-10-26');
        vi.setSystemTime(new Date(2026, 9, 28, 0, 30));
        expect(pray('2026-10-27')).toMatchObject({ days: 3, lastCompletedDate: '2026-10-27' });
        vi.setSystemTime(new Date(2026, 9, 28, 22));
        expect(pray()).toMatchObject({ days: 4, lastCompletedDate: '2026-10-28' });
    });

    it('fills in yesterday without moving the last day back', () => {
        start(1, '2026-10-28', ['2026-10-25', '2026-10-26', '2026-10-28']);
        expect(pray('2026-10-27')).toMatchObject({ days: 4, lastCompletedDate: '2026-10-28' });
        expect(pray('2026-10-27').days).toBe(4);
    });

    it('joins the runs either side of a day filled in later', () => {
        start(2, '2026-10-28', ['2026-10-23', '2026-10-24']);
        expect(pray('2026-10-26')).toMatchObject({ days: 3, lastCompletedDate: '2026-10-28' });
        expect(pray('2026-10-25')).toMatchObject({ days: 6, lastCompletedDate: '2026-10-28' });
    });

    it('does not count a day twice after flying west over midnight', () => {
        start(3, '2026-10-29');
        expect(pray()).toMatchObject({ days: 3, lastCompletedDate: '2026-10-29' });
    });

    it('recovers from a clock that was far ahead', () => {
        start(1, '2027-05-01');
        expect(pray()).toMatchObject({ days: 1, lastCompletedDate: '2026-10-28' });
    });

    it('counts past the days history keeps', () => {
        start(400, '2026-10-27');
        expect(pray().days).toBe(401);
    });
});

describe('unsetPrayed', () => {
    const rosary = () => useAppStore.getState().streaks.rosary;
    const start = (days: number, lastCompletedDate: string) =>
        useAppStore.setState({ streaks: { ...emptyStreaks(), rosary: { days, lastCompletedDate } } });
    const { unsetPrayed, incrementStreak } = useAppStore.getState();

    it('shortens the run from either end or the middle', () => {
        start(300, '2026-10-28');
        unsetPrayed('rosary', '2026-10-28');
        expect(rosary()).toMatchObject({ days: 299, lastCompletedDate: '2026-10-27' });
        unsetPrayed('rosary', '2026-10-25');
        expect(rosary()).toMatchObject({ days: 2, lastCompletedDate: '2026-10-27' });
        expect(completedDates(rosary())).not.toContain('2026-10-25');
    });

    it('empties an entry whose only day is taken out', () => {
        start(1, '2026-10-28');
        unsetPrayed('rosary', '2026-10-28');
        expect(rosary()).toMatchObject({ days: 0, lastCompletedDate: null, history: [] });
    });

    it('is not undone by a device that still has the day, until it is ticked again', () => {
        start(3, '2026-10-28');
        const other = structuredClone(useAppStore.getState().streaks);
        unsetPrayed('rosary', '2026-10-28');
        for (const merged of [mergeStreaks(useAppStore.getState().streaks, other), mergeStreaks(other, useAppStore.getState().streaks)]) {
            expect(merged.rosary).toMatchObject({ days: 2, lastCompletedDate: '2026-10-27' });
            expect(streaksEqual(mergeStreaks(merged, other), merged)).toBe(true);
        }
        expect(streaksEqual(useAppStore.getState().streaks, other)).toBe(false);
        const taken = structuredClone(useAppStore.getState().streaks);
        vi.advanceTimersByTime(1000);
        incrementStreak('rosary');
        expect(mergeStreaks(taken, useAppStore.getState().streaks).rosary).toMatchObject({ days: 3, lastCompletedDate: '2026-10-28' });
    });

    it('ignores edits off a relay that are not a log', () => {
        start(2, '2026-10-28');
        const merged = mergeStreaks(useAppStore.getState().streaks, { rosary: { days: 1, lastCompletedDate: '2026-10-28', edits: 'x' } });
        expect(merged.rosary.days).toBe(2);
        const odd = mergeStreaks(useAppStore.getState().streaks, { rosary: { days: 1, lastCompletedDate: '2026-10-28', edits: { '2026-10': { at: 1, on: false } } } });
        expect(odd.rosary).toMatchObject({ days: 2, lastCompletedDate: '2026-10-28' });
    });
});

describe('mergeStreaks count', () => {
    it('joins runs prayed on two devices that had not synced', () => {
        const phone = { ...emptyStreaks(), rosary: { days: 3, lastCompletedDate: '2026-10-26' } };
        const tablet = { rosary: { days: 2, lastCompletedDate: '2026-10-28' } };
        const merged = mergeStreaks(phone, tablet);
        expect(merged.rosary).toMatchObject({ days: 5, lastCompletedDate: '2026-10-28' });
        expect(streaksEqual(mergeStreaks(merged, tablet), merged)).toBe(true);
    });

    it('joins alternate days that end on the same one', () => {
        const phone = { ...emptyStreaks(), rosary: { days: 1, lastCompletedDate: '2026-10-28', history: ['2026-10-26', '2026-10-28'] } };
        const tablet = { rosary: { days: 2, lastCompletedDate: '2026-10-28' } };
        expect(mergeStreaks(phone, tablet).rosary.days).toBe(3);
    });
});

describe('mergeStreaks history', () => {
    it('unions the days each device saw', () => {
        const local = { ...emptyStreaks(), liturgy_hours: { days: 1, lastCompletedDate: '2026-10-28', history: ['2026-10-20', '2026-10-28'] } };
        const remote = { liturgy_hours: { days: 1, lastCompletedDate: '2026-10-26', history: ['2026-10-22', '2026-10-26'] } };
        const merged = mergeStreaks(local, remote);
        expect(merged.liturgy_hours.history).toEqual(['2026-10-20', '2026-10-22', '2026-10-26', '2026-10-28']);
        expect(streaksEqual(merged, local)).toBe(false);
        expect(streaksEqual(mergeStreaks(merged, remote), merged)).toBe(true);
    });
});

describe('weekly summary', () => {
    it('counts the week, per Hour, from Sunday', async () => {
        const { weekSummary } = await import('@/lib/week');
        const streaks = {
            ...emptyStreaks(),
            liturgy: { days: 2, lastCompletedDate: '2026-10-27', history: ['2026-10-24'] }, // Sat before is last week
            liturgy_hours: { days: 4, lastCompletedDate: '2026-10-28' },
            hour_laudes: { days: 4, lastCompletedDate: '2026-10-28' },
            hour_completas: { days: 1, lastCompletedDate: '2026-10-26' },
        };
        expect(weekSummary(streaks, new Date())).toBe(
            'Missa: 2 de 7 dias. Horas: 4 de 7 dias (Laudes 4, Completas 1). 🔥 4 dias seguidos.');
    });
});

describe('prayer across the three', () => {
    const streaks = {
        ...emptyStreaks(),
        liturgy: { days: 1, lastCompletedDate: '2026-10-27', history: ['2026-10-20', '2026-10-21', '2026-10-22'] },
        liturgy_hours: { days: 1, lastCompletedDate: '2026-10-26' },
        rosary: { days: 2, lastCompletedDate: '2026-10-27' },
    };
    it('counts each day, and a run kept by a different prayer each day', async () => {
        const { prayersByDay, prayerRun } = await import('@/lib/week');
        expect(prayersByDay(streaks).get('2026-10-26')).toBe(2);
        expect(prayersByDay(streaks).get('2026-10-25')).toBeUndefined();
        const mixed = { ...streaks, rosary: { days: 1, lastCompletedDate: '2026-10-25' } };
        expect(prayerRun(mixed, '2026-10-28')).toBe(3);
        expect(prayerRun(mixed, '2026-10-29')).toBe(0);
    });
    it('remembers the best run after it broke', async () => {
        const { bestRun, weekSummary } = await import('@/lib/week');
        expect(bestRun(streaks.liturgy)).toBe(3);
        expect(bestRun({ days: 0, lastCompletedDate: null })).toBe(0);
        expect(weekSummary(streaks, new Date())).toContain('Terço: 2 de 7 dias.');
    });
    it('names what a run completes, on that day only', async () => {
        const { milestone } = await import('@/lib/week');
        expect([0, 8, 9, 10].map(milestone)).toEqual([undefined, undefined, 'Uma novena de oração', undefined]);
    });
});

describe('setWeekGoal', () => {
    it('stays between one day and seven', () => {
        const { setWeekGoal } = useAppStore.getState();
        setWeekGoal('rosary', 8);
        expect(useAppStore.getState().weekGoals.rosary).toBe(7);
        setWeekGoal('rosary', 0);
        expect(useAppStore.getState().weekGoals.rosary).toBe(1);
    });
});

describe('matchReminder weekday', () => {
    it('ignores a weekly entry on other days', async () => {
        const { matchReminder } = await import('@/lib/reminderSchedule');
        const entry = { time: '22:00', weekday: 6, title: 't', body: 'b' };
        expect(matchReminder([entry], new Date(2026, 9, 30, 22, 5))).toBeNull();
        expect(matchReminder([entry], new Date(2026, 9, 31, 22, 5))).toBe(entry);
    });
});

describe('matchReminder shown', () => {
    it('gives the second of two simultaneous pushes the other entry', async () => {
        const { matchReminder, reminderMark } = await import('@/lib/reminderSchedule');
        const daily = { time: '22:00', title: 'd', body: 'd' };
        const weekly = { time: '22:00', weekday: 6, title: 'w', body: 'w' };
        const at = new Date(2026, 9, 31, 22, 3);
        expect(matchReminder([daily, weekly], at)).toBe(daily);
        expect(matchReminder([daily, weekly], at, undefined, new Set([reminderMark(daily, at)]))).toBe(weekly);
        expect(reminderMark(weekly, at)).toBe('2026-10-31 6@22:00');
    });
});
