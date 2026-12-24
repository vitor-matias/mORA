// The prayed week, shared by Resumo da Semana and the Saturday-night summary.
import { completedDates, emptyStreak, runEnding, type StreakData, type StreakItem, type Streaks } from '@/store/app';
import { CANONICAL_HOURS } from '@/lib/hours';
import { daysApart, formatISODate } from '@/lib/format';

/** The weekly summary goes out on Saturdays, at the time the user picked. */
export const WEEKLY_SUMMARY_WEEKDAY = 6;

/** The stored count only moves when someone prays, so a streak last extended
    three days ago still reads as its old number. Today or yesterday keeps it
    alive; anything older has broken. */
export function liveStreak(streak: StreakData, today: string): number {
    if (!streak.lastCompletedDate) return 0;
    return daysApart(streak.lastCompletedDate, today) <= 1 ? streak.days : 0;
}

/** What a day of prayer is counted in: the Mass readings, any Hour, the Terço. */
const DAILY_PRAYERS: readonly StreakItem[] = ['liturgy', 'liturgy_hours', 'rosary'];

/** How many of the three each day had. Days with none are absent. */
export function prayersByDay(streaks: Streaks): Map<string, number> {
    const days = new Map<string, number>();
    for (const item of DAILY_PRAYERS) {
        for (const date of completedDates(streaks[item] ?? emptyStreak())) days.set(date, (days.get(date) ?? 0) + 1);
    }
    return days;
}

/** Days in a row, up to today or yesterday, with any of the three. */
export function prayerRun(streaks: Streaks, today: string): number {
    const dates = [...prayersByDay(streaks).keys()].sort();
    const last = dates.at(-1);
    const run = last && daysApart(last, today) <= 1 ? runEnding(dates, last) : 0;
    return Math.max(run, ...DAILY_PRAYERS.map((item) => liveStreak(streaks[item] ?? emptyStreak(), today)));
}

const MILESTONES = [
    { days: 3, done: 'Um tríduo de oração' },
    { days: 9, done: 'Uma novena de oração' },
    { days: 30, done: 'Um mês de oração' },
    { days: 40, done: 'Quarenta dias de oração' },
    { days: 100, done: 'Cem dias de oração' },
    { days: 365, done: 'Um ano de oração' },
];

/** What a run of exactly this length completes. */
export function milestone(run: number): string | undefined {
    return MILESTONES.find(({ days }) => days === run)?.done;
}

/** The longest run known. shortcut: only the half-year history keeps, store a record if older ones should last. */
export function bestRun(streak: StreakData): number {
    const dates = completedDates(streak);
    return Math.max(streak.days, ...dates.map((date) => runEnding(dates, date)));
}

/** Sunday to Saturday around `now`, as the liturgical week (and the psalter) runs. */
export function weekDates(now: Date): string[] {
    return Array.from({ length: 7 }, (_, i) =>
        formatISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + i)));
}

/** Days of `now`'s week that `item` was prayed. */
export function daysThisWeek(streaks: Streaks, item: StreakItem, now: Date): number {
    const done = new Set(completedDates(streaks[item] ?? emptyStreak()));
    return weekDates(now).filter((d) => done.has(d)).length;
}

/** One line for the notification: the Mass, the Hours, which Hours, and the Terço if prayed. */
export function weekSummary(streaks: Streaks, now: Date): string {
    const mass = daysThisWeek(streaks, 'liturgy', now);
    const hours = daysThisWeek(streaks, 'liturgy_hours', now);
    const terco = daysThisWeek(streaks, 'rosary', now);
    const perHour = CANONICAL_HOURS
        .map((h) => [h.label, daysThisWeek(streaks, `hour_${h.id}` as StreakItem, now)] as const)
        .filter(([, n]) => n > 0)
        .map(([label, n]) => `${label} ${n}`);
    const run = liveStreak(streaks.liturgy_hours ?? emptyStreak(), formatISODate(now));
    return [
        `Missa: ${mass} de 7 dias.`,
        `Horas: ${hours} de 7 dias${perHour.length ? ` (${perHour.join(', ')})` : ''}.`,
        terco > 0 ? `Terço: ${terco} de 7 dias.` : '',
        run > 1 ? `🔥 ${run} dias seguidos.` : '',
    ].filter(Boolean).join(' ');
}
