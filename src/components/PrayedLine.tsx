import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import { daysInARow, formatISODate } from "@/lib/format";
import { milestone, prayerRun } from "@/lib/week";
import { useAppStore } from "@/store/app";

/** The run of days with prayer, in one phrase: its length, or what it completes today. */
export function PrayedRun() {
    const run = prayerRun(useAppStore((s) => s.streaks), formatISODate(new Date()));
    return milestone(run) ?? daysInARow(run);
}

/** Closes a reading that counted as prayed. Opens A Semana. */
export function PrayedLine() {
    return (
        <Link to="/semana" className="mt-6 min-h-11 flex items-center justify-center gap-1.5 text-sm text-zinc-500 dark:text-zinc-400">
            <Check size={15} aria-hidden="true" />
            <span>Rezado hoje · <PrayedRun /></span>
        </Link>
    );
}
