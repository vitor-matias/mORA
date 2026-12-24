import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronRight, RotateCcw, Undo2 } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { StickyActions } from "@/components/layout/StickyActions";
import { PrayerText } from "@/components/PrayerText";
import { prepareBell } from "@/lib/bell";
import { dayMasses } from "@/lib/dayMasses";
import { getPrayer } from "@/lib/devotional";
import { formatISODate, parseDateParam } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import { fetchDailyLiturgy, getDefaultMassDate } from "@/lib/liturgy";
import { extractGospel, type Gospel } from "@/lib/readingHtml";
import { lenis } from "@/lib/smoothScroll";
import { useWakeLock } from "@/lib/useWakeLock";
import { useAppStore } from "@/store/app";

// The same every day, so that they become a habit rather than a quiz.
const QUESTIONS = [
    'Que palavra ou que gesto nos ficou?',
    'O que nos diz Deus hoje através desta palavra?',
    'Que passo nos pede?',
];
const SILENCES = [2, 5, 10];

/**
 * Rezar o Evangelho: the day's Gospel prayed in the old way of the lectio
 * divina (read, meditate, pray, contemplate), closing with the Pai Nosso.
 * Opened from under the Gospel on the Missa page, for the day being read there.
 * Nothing is asked for in writing, and nothing is kept.
 */
export default function Evangelho() {
    const [searchParams] = useSearchParams();
    const dateParam = searchParams.get('date');
    // Another day in the address is another prayer, from its first step.
    const massParam = searchParams.get('missa');
    return <DayGospel key={`${dateParam} ${massParam}`} dateParam={dateParam} massParam={massParam} />;
}

function DayGospel({ dateParam, massParam }: { dateParam: string | null; massParam: string | null }) {
    // Settled once: midnight must not change the Gospel under someone praying.
    const [date] = useState(() => formatISODate(parseDateParam(dateParam) ?? getDefaultMassDate()));
    const n = Number(massParam) || 1;
    const backTo = `/liturgia?date=${date}&missa=${n}`;

    // undefined: loading; null: the day has no Mass, or its Gospel cannot be told apart.
    const [gospel, setGospel] = useState<Gospel | null | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let current = true;
        fetchDailyLiturgy(date).then(
            (liturgy) => {
                const mass = liturgy && dayMasses(liturgy).find((m) => m.n === n);
                if (current) setGospel(mass ? extractGospel(mass.html) : null);
            },
            () => { if (current) setFailed(true); },
        );
        return () => { current = false; };
    }, [date, n, attempt]);

    return (
        <div className="flex-1 w-full flex flex-col">
            <PageHeader title="Rezar o Evangelho" subtitle={gospel?.reference} backTo={backTo} />
            {gospel ? <GospelPrayer gospel={gospel} backTo={backTo} /> : (
                <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center text-sm text-zinc-600 dark:text-zinc-400">
                    {gospel === null ? <p role="status">Não foi possível encontrar o Evangelho deste dia.</p>
                        : !failed ? <p role="status">A abrir o Evangelho…</p> : (
                        <>
                            <p role="alert">Não foi possível abrir o Evangelho deste dia. Verifica a tua ligação à internet.</p>
                            <button
                                type="button"
                                onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}
                                className="pressable cta-primary rounded-xl px-4 py-2.5 font-semibold flex items-center gap-2"
                            >
                                <RotateCcw size={15} aria-hidden="true" />
                                Tentar novamente
                            </button>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

function GospelPrayer({ gospel, backTo }: { gospel: Gospel; backTo: string }) {
    const setBottomBarYielded = useAppStore((s) => s.setBottomBarYielded);
    const [stepIndex, setStepIndex] = useState(0);
    const [direction, setDirection] = useState<'next' | 'prev' | null>(null);
    const gospelHtml = useMemo(() => ({ __html: gospel.html }), [gospel]);

    const steps: { title: string; guide: string; body?: ReactNode }[] = [
        {
            title: 'Ler',
            guide: 'Vamos ler devagar, como quem escuta. Se uma palavra nos tocar, paramos nela.',
            body: (
                <>
                    {gospel.title && <p className="content-text italic text-liturgy-800 dark:text-liturgy-200 mb-4">{gospel.title}</p>}
                    {/* Sanitized by extractGospel. */}
                    <div className="content-text text-zinc-800 dark:text-zinc-200" dangerouslySetInnerHTML={gospelHtml} />
                </>
            ),
        },
        {
            title: 'Meditar',
            guide: 'Voltamos à palavra que nos tocou e deixamos que nos fale.',
            body: (
                <ol className="content-text list-none space-y-5 text-zinc-800 dark:text-zinc-200">
                    {QUESTIONS.map((question) => <li key={question}>{question}</li>)}
                </ol>
            ),
        },
        {
            title: 'Orar',
            guide: 'Agora falamos nós. Com as nossas palavras, dizemos ao Senhor o que este Evangelho despertou em nós: um agradecimento, um pedido, um perdão, um louvor.',
        },
        {
            title: 'Contemplar',
            guide: 'Ficamos em silêncio diante de Deus, sem precisar de dizer nada. Se nos distrairmos, voltamos à palavra que nos ficou.',
            body: <Silence />,
        },
        {
            title: 'Pai Nosso',
            guide: 'Terminamos com a oração que o Senhor nos ensinou.',
            body: <PrayerText text={getPrayer('pai-nosso')!.text} className="content-text text-zinc-800 dark:text-zinc-200 font-medium" />,
        },
    ];
    const step = steps[stepIndex];
    const atStart = stepIndex === 0;
    const atEnd = stepIndex === steps.length - 1;

    // As in the Terço: once praying has started, the tab bar stands down.
    useEffect(() => { setBottomBarYielded(!atStart); }, [atStart, setBottomBarYielded]);
    useEffect(() => () => setBottomBarYielded(false), [setBottomBarYielded]);

    // Each step starts at the top, and is announced to a screen reader.
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => {
        if (direction === null) return;
        lenis?.reset();
        window.scrollTo(0, 0);
        heading.current?.focus({ preventScroll: true });
    }, [stepIndex, direction]);

    const go = (way: 'next' | 'prev') => {
        haptic(way === 'next' ? 'group' : 'bead');
        setDirection(way);
        setStepIndex((i) => i + (way === 'next' ? 1 : -1));
    };

    return (
        <div className="p-6 pb-0 flex-1 w-full flex flex-col max-w-md lg:max-w-2xl mx-auto">
            <section
                key={stepIndex}
                aria-labelledby="passo"
                className={`surface rounded-3xl p-6 mb-8 ${direction ? `step-enter-${direction}` : ''}`}
            >
                <div className="flex items-center justify-between gap-3 mb-4">
                    <h2
                        id="passo"
                        ref={heading}
                        tabIndex={-1}
                        className="px-3 py-1 bg-liturgy-50 dark:bg-liturgy-900/30 text-liturgy-700 dark:text-liturgy-400 text-xs font-bold uppercase tracking-widest rounded-xl outline-hidden"
                    >
                        {step.title}
                    </h2>
                    <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        <span className="sr-only">Passo </span>{stepIndex + 1} de {steps.length}
                    </p>
                </div>
                <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">{step.guide}</p>
                {step.body && <div className="mt-6">{step.body}</div>}
            </section>

            {/* Not a wrapper round the buttons: they stick within their parent. */}
            <div className="flex-1" />
            <StickyActions clearsBottomBar={atStart}>
                {!atStart && (
                    <button
                        type="button"
                        onClick={() => go('prev')}
                        aria-label="Passo anterior"
                        className="pressable w-16 shrink-0 bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700 rounded-2xl flex items-center justify-center"
                    >
                        <Undo2 size={22} />
                    </button>
                )}
                {atEnd ? (
                    <Link to={backTo} onClick={() => haptic('complete')} className="pressable flex-1 h-20 cta-primary rounded-2xl font-bold text-lg flex items-center justify-center">
                        Terminar
                    </Link>
                ) : (
                    <button
                        type="button"
                        onClick={() => go('next')}
                        className="pressable flex-1 h-20 cta-primary rounded-2xl font-bold text-lg flex items-center justify-center gap-3"
                    >
                        Continuar <ChevronRight size={24} aria-hidden="true" />
                    </button>
                )}
            </StickyActions>
        </div>
    );
}

/** A timed silence. It ends with a bell, so nobody has to watch the clock. */
function Silence() {
    const [silence, setSilence] = useState<{ minutes: number } | null>(null);
    const [left, setLeft] = useState(0);
    const bell = useRef<ReturnType<typeof prepareBell> | null>(null);
    const running = silence !== null && left > 0;
    useWakeLock(running);
    useEffect(() => () => bell.current?.close(), []);

    const start = (minutes: number) => {
        bell.current?.close();
        bell.current = prepareBell();
        setSilence({ minutes });
        setLeft(minutes * 60);
    };

    // Counted from the clock: a page in the background ticks late, or not at all.
    useEffect(() => {
        if (!silence) return;
        const endsAt = Date.now() + silence.minutes * 60_000;
        const timer = window.setInterval(() => {
            const ms = endsAt - Date.now();
            setLeft(Math.max(0, Math.ceil(ms / 1000)));
            if (ms > 0) return;
            window.clearInterval(timer);
            // Back from a locked phone long after the end, a bell would only startle.
            if (ms > -5000) {
                haptic('complete');
                bell.current?.ring(endsAt + 5000);
            }
        }, 1000);
        return () => window.clearInterval(timer);
    }, [silence]);

    if (running) {
        const minutes = Math.ceil(left / 60);
        return (
            <div className="py-6">
                <p role="timer" className="text-center text-sm text-zinc-600 dark:text-zinc-400">
                    {minutes === 1 ? 'Falta 1 minuto' : `Faltam ${minutes} minutos`}
                </p>
                <div aria-hidden="true" className="mt-4 h-1 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                        className="h-full origin-left bg-liturgy-700 dark:bg-liturgy-400"
                        style={{ transform: `scaleX(${1 - left / (silence.minutes * 60)})` }}
                    />
                </div>
            </div>
        );
    }
    return (
        <div>
            {silence && <p role="status" className="content-text mb-5 text-zinc-800 dark:text-zinc-200">O silêncio terminou.</p>}
            <div role="group" aria-label="Duração do silêncio" className="grid grid-cols-3 gap-2">
                {SILENCES.map((minutes) => (
                    <button
                        key={minutes}
                        type="button"
                        onClick={() => start(minutes)}
                        className="pressable surface rounded-2xl min-h-[64px] text-sm font-semibold"
                    >
                        <span className="block text-xl font-bold">{minutes}</span> minutos
                    </button>
                ))}
            </div>
            <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
                No fim toca um sino, se o telemóvel não estiver em silêncio.
            </p>
        </div>
    );
}
