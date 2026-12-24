import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Check, BookOpen, Clock, ChevronDown, ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { Rosary } from "@/components/icons";
import { PageHeader } from "@/components/layout/PageHeader";
import { Sheet, type SheetHandle } from "@/components/Sheet";
import { useAppStore, completedDates, emptyStreak, isCompletedOn, STREAK_ITEMS, type StreakItem, type Streaks } from "@/store/app";
import { useAuthStore } from "@/store/auth";
import { CANONICAL_HOURS, getDefaultHoursDate, getHourForTime } from "@/lib/hours";
import { daysInARow, formatDisplayDate, formatISODate } from "@/lib/format";
import { bestRun, liveStreak, milestone, prayerRun, prayersByDay, weekDates } from "@/lib/week";

const WEEKDAYS = ["D", "S", "T", "Q", "Q", "S", "S"];

function DayDots({ week, today, done, label, size = "h-9 w-9" }: { week: string[]; today: string; done: Set<string>; label: string; size?: string }) {
    return (
        <ol className="grid grid-cols-7 gap-1.5">
            {week.map((date) => {
                const prayed = done.has(date);
                const future = date > today;
                return (
                    <li key={date} className="flex justify-center">
                        <span
                            className={`${size} rounded-full flex items-center justify-center ${
                                prayed
                                    ? "bg-liturgy-600 text-white"
                                    : future
                                        ? "border border-dashed border-zinc-200 dark:border-zinc-800"
                                        : "border border-zinc-200 dark:border-zinc-700"
                            } ${date === today ? "ring-2 ring-liturgy-600/40 ring-offset-2 ring-offset-transparent" : ""}`}
                        >
                            {prayed && <Check size={14} strokeWidth={3} aria-hidden="true" />}
                            <span className="sr-only">
                                {label}, {new Date(date + "T12:00").toLocaleDateString("pt-PT", { weekday: "long", day: "numeric" })}: {prayed ? "rezado" : future ? "por vir" : "por rezar"}
                            </span>
                        </span>
                    </li>
                );
            })}
        </ol>
    );
}

function WeekdayHeader({ week, today }: { week: string[]; today: string }) {
    return (
        <div className="grid grid-cols-7 gap-1.5 mb-1.5" aria-hidden="true">
            {week.map((date, i) => (
                <span key={date} className={`text-center text-[0.7rem] ${date === today ? "font-bold text-liturgy-700 dark:text-liturgy-300" : "text-zinc-400 dark:text-zinc-500"}`}>
                    {WEEKDAYS[i]}
                </span>
            ))}
        </div>
    );
}

/** "Esta semana", "Semana passada", or the span: "11 – 17 out." */
function weekLabel(week: string[], offset: number): string {
    if (offset === 0) return "Esta semana";
    if (offset === -1) return "Semana passada";
    const day = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso + "T12:00").toLocaleDateString("pt-PT", opts);
    return `${day(week[0], { day: "numeric" })} – ${day(week[6], { day: "numeric", month: "short" })}`;
}

function WeekNav({ label, onPrev, onNext, canPrev, canNext }: { label: string; onPrev: () => void; onNext: () => void; canPrev: boolean; canNext: boolean }) {
    const button = "pressable pressable-small p-2.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 disabled:pointer-events-none";
    return (
        <div className="flex items-center justify-between gap-1">
            <button type="button" onClick={onPrev} disabled={!canPrev} aria-label="Semana anterior" className={button}>
                <ChevronLeft size={18} />
            </button>
            <span className="text-sm font-semibold text-zinc-700 dark:text-zinc-200" aria-live="polite">{label}</span>
            <button type="button" onClick={onNext} disabled={!canNext} aria-label="Semana seguinte" className={button}>
                <ChevronRight size={18} />
            </button>
        </div>
    );
}

// By how many of the three (Missa, Horas, Terço) the day had.
const DAY_SHADES = [
    "border border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400",
    "bg-liturgy-100 text-liturgy-800 dark:bg-liturgy-900 dark:text-liturgy-100",
    "bg-liturgy-300 text-liturgy-950 dark:bg-liturgy-700 dark:text-white",
    "bg-liturgy-700 text-white dark:bg-liturgy-300 dark:text-liturgy-950",
];

/** Tappable days, shaded by how much was prayed. */
function DayGrid({ dates, today, prayers, onPick }: { dates: string[]; today: string; prayers: Map<string, number>; onPick: (date: string) => void }) {
    return (
        <ol className="grid grid-cols-7 gap-1.5">
            {dates.map((date) => {
                const count = prayers.get(date) ?? 0;
                const day = new Date(date + "T12:00");
                return (
                    <li key={date}>
                        <button
                            type="button"
                            disabled={date > today}
                            onClick={() => onPick(date)}
                            aria-label={`${formatDisplayDate(day)}: ${count} de 3`}
                            className={`pressable pressable-small w-full h-11 rounded-xl text-sm font-semibold tabular-nums disabled:opacity-40 ${DAY_SHADES[count]} ${date === today ? "ring-2 ring-liturgy-600/50" : ""}`}
                        >
                            {day.getDate()}
                        </button>
                    </li>
                );
            })}
        </ol>
    );
}

/** One line until opened. `goal` is null on a past week, which is not aiming for anything. */
function Row({ icon: Icon, label, item, count, goal, run, best, pray, children }: {
    icon: typeof Clock; label: string; item: StreakItem; count: number; goal: number | null; run: number | null; best: number;
    /** Where to pray it, while it is still to pray today. */
    pray: { to: string; label: string } | null; children: ReactNode;
}) {
    const setWeekGoal = useAppStore((s) => s.setWeekGoal);
    const step = "pressable pressable-small h-11 w-11 rounded-xl flex items-center justify-center text-zinc-600 dark:text-zinc-300 disabled:opacity-30";
    return (
        <details className="group">
            <summary className="flex items-center gap-3 px-4 min-h-14 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <Icon size={18} strokeWidth={2.2} className="shrink-0 text-liturgy-700 dark:text-liturgy-300" aria-hidden="true" />
                <span className="flex-1 min-w-0 font-semibold">{label}</span>
                {goal !== null && count >= goal && (
                    <>
                        <Check size={16} strokeWidth={3} className="shrink-0 text-liturgy-700 dark:text-liturgy-300" aria-hidden="true" />
                        <span className="sr-only">Objetivo cumprido</span>
                    </>
                )}
                <span className="text-sm text-zinc-500 dark:text-zinc-400 tabular-nums">{goal !== null && count > goal ? `${count} dias` : `${count} de ${goal ?? 7}`}</span>
                <ChevronDown size={16} className="shrink-0 text-zinc-400 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="px-4 pt-1 pb-4">
                {children}
                <p className="mt-3 text-xs text-zinc-500">
                    {run !== null && `Agora: ${daysInARow(run)} · `}Melhor: {daysInARow(best)}
                </p>
                {goal !== null && (
                    <div className="mt-2 flex items-center justify-between text-sm" role="group" aria-label={`Objetivo da semana: ${label}`}>
                        <span>Objetivo da semana</span>
                        <span className="flex items-center">
                            <button type="button" className={step} disabled={goal <= 1} onClick={() => setWeekGoal(item, goal - 1)} aria-label="Menos um dia"><Minus size={16} /></button>
                            <span className="w-14 text-center font-semibold tabular-nums" aria-live="polite">{goal} {goal === 1 ? "dia" : "dias"}</span>
                            <button type="button" className={step} disabled={goal >= 7} onClick={() => setWeekGoal(item, goal + 1)} aria-label="Mais um dia"><Plus size={16} /></button>
                        </span>
                    </div>
                )}
                {pray && (
                    <Link to={pray.to} className="pressable mt-2 cta-primary rounded-xl min-h-11 px-4 flex items-center justify-center text-sm font-semibold">{pray.label}</Link>
                )}
            </div>
        </details>
    );
}

const DAY_ITEMS: { item: StreakItem; label: string }[] = [
    { item: "liturgy", label: "Leituras da Missa" },
    { item: "rosary", label: "Terço" },
    ...CANONICAL_HOURS.map((hour) => ({ item: `hour_${hour.id}` as StreakItem, label: hour.label })),
];

const isHour = (item: StreakItem) => item.startsWith("hour_");

/** What was prayed on a day, to correct or to add what was prayed away from the app. */
function DaySheet({ date, streaks, onClose }: { date: string; streaks: Streaks; onClose: () => void }) {
    const incrementStreak = useAppStore((s) => s.incrementStreak);
    const setBottomBarYielded = useAppStore((s) => s.setBottomBarYielded);
    // The tab bar would sit over the button.
    useEffect(() => {
        setBottomBarYielded(true);
        return () => setBottomBarYielded(false);
    }, [setBottomBarYielded]);
    const sheet = useRef<SheetHandle>(null);
    const unsetPrayed = useAppStore((s) => s.unsetPrayed);
    const [{ items, before }] = useState(() => {
        const prayed = (item: StreakItem) => isCompletedOn(streaks[item] ?? emptyStreak(), date);
        // Days from before each Hour was recorded only know that some Hour was prayed.
        const items = prayed("liturgy_hours") && !DAY_ITEMS.some(({ item }) => isHour(item) && prayed(item))
            ? [...DAY_ITEMS, { item: "liturgy_hours" as StreakItem, label: "Liturgia das Horas" }]
            : DAY_ITEMS;
        return { items, before: items.map(({ item }) => item).filter(prayed) };
    });
    const [ticked, setTicked] = useState(before);
    const changed = items.map(({ item }) => item).filter((item) => ticked.includes(item) !== before.includes(item));

    const save = () => {
        const put = (item: StreakItem, on: boolean) => on ? incrementStreak(item, date) : unsetPrayed(item, date);
        changed.forEach((item) => put(item, ticked.includes(item)));
        // The Hours' own day follows: any one keeps it.
        if (changed.some(isHour)) put("liturgy_hours", ticked.some((item) => isHour(item) || item === "liturgy_hours"));
        sheet.current?.close();
        // Best-effort, as where praying itself is recorded.
        import("@/lib/nostr").then(({ publishStreakToNostr }) => publishStreakToNostr())
            .catch((error) => console.warn("Streak sync skipped:", error));
    };

    return (
        <Sheet ref={sheet} labelledBy="dia-titulo" className="space-y-4" onClose={onClose}>
            <h2 id="dia-titulo" className="text-lg font-bold page-title">{formatDisplayDate(new Date(date + "T12:00"))}</h2>
            <ul>
                {items.map(({ item, label }) => (
                    <li key={item}>
                        <label className="flex items-center justify-between gap-3 min-h-11">
                            {label}
                            <input
                                type="checkbox"
                                className="h-5 w-5 accent-liturgy-600"
                                checked={ticked.includes(item)}
                                onChange={(e) => setTicked(e.target.checked ? [...ticked, item] : ticked.filter((i) => i !== item))}
                            />
                        </label>
                    </li>
                ))}
            </ul>
            <button
                type="button"
                onClick={changed.length > 0 ? save : () => sheet.current?.close()}
                className="pressable w-full py-3 px-6 cta-primary rounded-xl font-semibold"
            >
                {changed.length > 0 ? "Guardar" : "Fechar"}
            </button>
        </Sheet>
    );
}

/** The streak across everything prayed. */
function RunCard({ run, prayedToday }: { run: number; prayedToday: boolean }) {
    const line = run > 0 && !prayedToday ? "Reza hoje para continuar" : milestone(run);
    return (
        <section className="p-5 surface rounded-2xl text-center">
            <p className="text-2xl font-reading font-semibold">{run > 0 ? `🔥 ${daysInARow(run)}` : "Hoje é um bom dia para recomeçar"}</p>
            {line && <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{line}</p>}
        </section>
    );
}

/**
 * Resumo da Semana (titled "A Semana", which fits a phone header): the running
 * streak, the week, and each prayer's detail one tap away. Everything feeds from
 * the streaks the Missa, Terço and Horas pages record, so the Nostr sync that
 * already carries those carries this.
 */
export default function Semana() {
    const streaks = useAppStore((s) => s.streaks);
    const shareStreaks = useAppStore((s) => s.shareStreaks);
    const weekGoals = useAppStore((s) => s.weekGoals);
    const signedIn = useAuthStore((s) => !!(s.login?.pubkey ?? s.lockedPubkey));

    // 0 is this week, -1 last week, and so on.
    const [offset, setOffset] = useState(0);
    const now = new Date();
    const today = formatISODate(now);
    const week = weekDates(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset * 7));
    // Persisted state from before the per-hour items lacks them.
    const streak = (item: StreakItem) => streaks[item] ?? emptyStreak();
    const daysOf = (item: StreakItem) => new Set(completedDates(streak(item)));
    const inWeek = (done: Set<string>) => week.filter((d) => done.has(d)).length;
    // Back as far as the oldest day anything was prayed; before that every week is empty.
    const oldest = STREAK_ITEMS.map((item) => completedDates(streak(item))[0]).filter(Boolean).sort()[0];
    const canPrev = !!oldest && oldest < week[0];
    // A streak is about today, so it only shows on this week.
    const live = (item: StreakItem) => offset === 0 ? liveStreak(streak(item), today) : null;

    const mass = daysOf("liturgy");
    const hours = daysOf("liturgy_hours");
    const rosary = daysOf("rosary");
    const prayers = prayersByDay(streaks);
    const [picked, setPicked] = useState<string | null>(null);
    const hourNow = getHourForTime(now);
    const prayedNow = (item: StreakItem, date = today) => isCompletedOn(streak(item), date);
    const row = (item: StreakItem, done: Set<string>, prayed: boolean, to: string, label: string) => ({
        item, count: inWeek(done), run: live(item), best: bestRun(streak(item)),
        goal: offset === 0 ? weekGoals[item] ?? 7 : null,
        pray: offset === 0 && !prayed ? { to, label } : null,
    });

    return (
        <div className="flex-1 w-full flex flex-col">
            <PageHeader title="A Semana" backTo="/" />
            <div className="p-6 pb-8 w-full max-w-md mx-auto space-y-4">
                {offset === 0 && <RunCard run={prayerRun(streaks, today)} prayedToday={prayers.has(today)} />}

                <section className="p-3 surface rounded-2xl">
                    <WeekNav label={weekLabel(week, offset)} onPrev={() => setOffset(offset - 1)} onNext={() => setOffset(offset + 1)} canPrev={canPrev} canNext={offset < 0} />
                    <div className="px-1 pt-2 pb-1">
                        <WeekdayHeader week={week} today={today} />
                        <DayGrid dates={week} today={today} prayers={prayers} onPick={setPicked} />
                    </div>
                </section>

                <section className="surface rounded-2xl divide-y divide-zinc-200 dark:divide-zinc-800">
                    <Row icon={BookOpen} label="Leituras da Missa" {...row("liturgy", mass, prayedNow("liturgy"), "/liturgia", "Ler as leituras de hoje")}>
                        <DayDots week={week} today={today} done={mass} label="Leituras da Missa" />
                    </Row>
                    <Row icon={Rosary} label="Terço" {...row("rosary", rosary, prayedNow("rosary"), "/terco", "Rezar o Terço")}>
                        <DayDots week={week} today={today} done={rosary} label="Terço" />
                    </Row>
                    <Row
                        icon={Clock}
                        label="Liturgia das Horas"
                        {...row("liturgy_hours", hours, prayedNow(`hour_${hourNow.id}` as StreakItem, formatISODate(getDefaultHoursDate(now))), "/liturgia-horas", `Rezar ${hourNow.label}`)}
                    >
                        <div className="space-y-3">
                            {CANONICAL_HOURS.map((hour) => (
                                <div key={hour.id}>
                                    <p className="mb-1.5 text-xs font-medium">{hour.label}</p>
                                    <DayDots week={week} today={today} done={daysOf(`hour_${hour.id}` as StreakItem)} label={hour.label} size="h-7 w-7" />
                                </div>
                            ))}
                        </div>
                    </Row>
                </section>

                {!(signedIn && shareStreaks) && (
                    <p className="text-xs text-zinc-500 leading-relaxed text-balance text-center">
                        <Link to="/perfil" className="underline">Sincronizar entre dispositivos</Link>
                    </p>
                )}
            </div>
            {picked && <DaySheet date={picked} streaks={streaks} onClose={() => setPicked(null)} />}
        </div>
    );
}
