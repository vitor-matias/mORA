import { useState, useEffect, useRef } from "react";
import { currentPubkey, useAuthStore, localNsec, localPrivkeyHex } from "@/store/auth";
import type { BunkerLogin } from "@/lib/signer";
import { useAppStore, CONTENT_FONT_SCALE, type ThemeMode, type FontSize, type FontFamily } from "@/store/app";
import { sharesResults, usePalavraStore } from "@/store/palavra";
import type { RosaryBeadMode } from "@/lib/rosary";
import { CalendarDays, Settings, Moon, Sun, Monitor, Bell, Type, User, Save, Clock, Upload, Copy, Check, Eye, EyeOff, TriangleAlert, Smartphone, QrCode, Lock, LockOpen } from "lucide-react";
import { nip19 } from "nostr-tools";
import { QRCodeSVG } from "qrcode.react";
import { fileToAvatarDataUrl } from "@/lib/image";
import { passkeysAvailable } from "@/lib/keyVault";
import { CANONICAL_HOURS } from "@/lib/hours";
import { PageHeader } from "@/components/layout/PageHeader";
import { MyBadges } from "@/components/palavra/MyBadges";
import { RelayStatus } from "@/components/RelayStatus";
import { useTranslations } from "@/lib/i18n";
import { fetchNostrProfile, publishNostrProfile } from "@/lib/nostr";
import { isPushConfigured, enablePushReminder, disablePushReminder, enqueuePushSync } from "@/lib/push";
import { pushTimes } from "@/lib/useNotifications";
import { syncNostrNow } from "@/lib/useNostrSync";

/** Long enough to cover picking an hour then a minute, short enough that the
    registration still feels immediate. */
const REMINDER_SYNC_DEBOUNCE_MS = 600;

/** Where the Terço reminder starts when switched on: after Vésperas, before Completas. */
const ROSARY_DEFAULT_TIME = "21:00";

/** Switching on seeds the default time; switching off clears the reminder. */
function ReminderRow({ label, time, defaultTime, onChange }: {
    label: string;
    time: string | null | undefined;
    defaultTime: string;
    onChange: (time: string | null) => void;
}) {
    const enabled = Boolean(time);
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={`Lembrete: ${label}`}
                onClick={() => onChange(enabled ? null : defaultTime)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 focus:ring-offset-2 ${enabled ? 'bg-liturgy-600' : 'bg-zinc-200 dark:bg-zinc-700'}`}
            >
                <span
                    aria-hidden="true"
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${enabled ? 'translate-x-5' : 'translate-x-0'}`}
                />
            </button>
            <span className="text-sm flex-1 min-w-0 truncate">{label}</span>
            <input
                type="time"
                value={time ?? defaultTime}
                disabled={!enabled}
                aria-label={`Hora do lembrete: ${label}`}
                onChange={(e) => onChange(e.target.value || null)}
                className="bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg px-2 py-1 min-h-8 text-sm text-zinc-900 dark:text-zinc-100 disabled:opacity-40 focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 outline-hidden"
            />
        </div>
    );
}

export default function Profile() {
    const { login, lockedPubkey, protectedKey, isLocked, autoUnlock, setAutoUnlock, setProtectedKey, unlockWithKey, signIn, loginWithNip07, loginWithPrivateKey, generateLocalKey, logout, profile, setProfile } = useAuthStore();
    // One login record replaces the old pubkey/privkey/isNip07/bunker
    // quadruple; everything the page used to branch on is its `type`.
    const pubkey = login?.pubkey ?? lockedPubkey;
    const isNip07 = login?.type === 'extension';
    const bunker = login?.type === 'bunker';
    // Only a locally held key has an nsec to show — NIP-07 and remote
    // signers never hand the secret to the page. The login record already
    // stores it in the bech32 form other clients ask for.
    const nsec = useAuthStore(localNsec) ?? "";
    // The passkey vault predates the login record and speaks hex.
    const privkeyHex = useAuthStore(localPrivkeyHex);
    const { theme, setTheme, notificationTime, setNotificationTime, hourReminders, setHourReminder, weeklySummary, setWeeklySummary, weeklySummaryTime, setWeeklySummaryTime, pushSubscribed, rosaryMode, setRosaryMode, fontSize, setFontSize, fontFamily, setFontFamily, shareStreaks, setShareStreaks, readAlong, setReadAlong } = useAppStore();
    const tPalavra = useTranslations().palavra;
    // Per identity: the toggle reflects and sets this pubkey's own choice,
    // so a second account on the same browser starts from its own answer.
    const palavraPubkey = useAuthStore((s) => s.login?.pubkey ?? s.lockedPubkey ?? null);
    const sharePalavraResults = usePalavraStore((s) => sharesResults(s, palavraPubkey));
    const setSharePalavraResults = usePalavraStore((s) => s.setSharePalavraResults);
    const t = useTranslations().profile;

    const [isEditingProfile, setIsEditingProfile] = useState(false);
    // Only what was typed, and for whom: the rest shows the published profile,
    // and saving sends nothing the user didn't change. Keyed by identity, so
    // one account's edits can't be shown or published under the next.
    const [typed, setTyped] = useState<{ pubkey: string | null; name?: string; picture?: string } | null>(null);
    const edits = typed?.pubkey === pubkey ? typed : null;
    const edit = (change: { name?: string; picture?: string }) =>
        setTyped((prev) => ({ ...(prev?.pubkey === pubkey ? prev : null), ...change, pubkey }));
    const profileName = edits?.name ?? (profile?.name || profile?.display_name || "");
    const profilePicture = edits?.picture ?? (profile?.picture || "");
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState(false);

    const [pictureError, setPictureError] = useState("");
    const [isProcessingPicture, setIsProcessingPicture] = useState(false);
    const pictureInputRef = useRef<HTMLInputElement>(null);

    // Custom key input
    const [customKey, setCustomKey] = useState("");
    const [keyError, setKeyError] = useState("");

    // NIP-07 extensions inject window.nostr asynchronously, so an absence at
    // first render doesn't mean there is none — poll briefly before concluding.
    const [hasNip07, setHasNip07] = useState(() => typeof window !== 'undefined' && !!window.nostr);
    const [nip07Error, setNip07Error] = useState("");
    useEffect(() => {
        if (hasNip07) return;
        const startedAt = Date.now();
        const id = window.setInterval(() => {
            if (window.nostr) {
                setHasNip07(true);
                window.clearInterval(id);
            } else if (Date.now() - startedAt > 3000) {
                window.clearInterval(id);
            }
        }, 200);
        return () => window.clearInterval(id);
    }, [hasNip07]);

    // Installed to the home screen (Android WebAPK / iOS standalone), where
    // extensions don't reach the page.
    const isInstalledApp = typeof window !== 'undefined' && (
        window.matchMedia?.('(display-mode: standalone)').matches
        || (window.navigator as Navigator & { standalone?: boolean }).standalone === true
    );

    // The store action rethrows; as a bare onClick that became an unhandled
    // rejection and the tap looked like it did nothing at all.
    const handleNip07Login = async () => {
        setNip07Error("");
        try {
            await loginWithNip07();
        } catch (error) {
            setNip07Error(error instanceof Error && error.message !== 'Nostr extension not found'
                ? `${t.nip07Failed} ${error.message}`
                : t.nip07Failed);
        }
    };

    // NIP-46 remote signer (Amber and friends)
    const [signerPending, setSignerPending] = useState(false);
    const [signerError, setSignerError] = useState("");
    const [signerHint, setSignerHint] = useState("");
    const [waitToken, setWaitToken] = useState(0);
    const [bunkerUri, setBunkerUri] = useState("");
    /** The pending `nostrconnect://` request, when it is being shown as a QR
        code — i.e. only for the signer-on-another-device path. */
    const [connectUri, setConnectUri] = useState("");

    // Waiting in silence is the worst version of this: the signer may be
    // asking for approval through a notification the user never sees. Say so
    // while there is still time to act on it, not only once it has failed.
    useEffect(() => {
        if (!signerPending) return;
        let cancelled = false;
        let timer: number | undefined;
        import('@/lib/signer')
            .then(({ SIGNER_APPROVAL_HINT, SIGNER_HINT_DELAY_MS }) => {
                if (cancelled) return;
                timer = window.setTimeout(() => setSignerHint(SIGNER_APPROVAL_HINT), SIGNER_HINT_DELAY_MS);
            })
            .catch(() => {});
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [signerPending, waitToken]);

    // Identifies the attempt currently on screen. Cancelling or re-arming bumps
    // it, so a wait that was already in flight can't sign the user in after
    // they cancelled, or flip the pending state back for an attempt nobody is
    // watching any more.
    const signerAttempt = useRef(0);

    const awaitSigner = async (connected: Promise<BunkerLogin>) => {
        const attempt = ++signerAttempt.current;
        setSignerHint("");
        // The hint timer keys on this, so a re-armed wait (a resume while one
        // is already pending) restarts it. Without that the hint is cleared
        // above and never scheduled again, hiding the warning exactly when
        // the user is still waiting for an approval.
        setWaitToken(attempt);
        const isCurrent = () => attempt === signerAttempt.current;
        setSignerPending(true);
        try {
            const bunkerLogin = await connected;
            if (!isCurrent()) return;
            signIn(bunkerLogin);
        } catch (error) {
            if (!isCurrent()) return;
            setSignerError(error instanceof Error ? error.message : 'Não foi possível ligar ao assinador.');
            // The secret in it is single-use, so a failed request can never be
            // answered — leaving its QR on screen would only invite a scan
            // that goes nowhere.
            setConnectUri("");
            const { clearPendingConnection } = await import('@/lib/signer');
            clearPendingConnection();
        } finally {
            if (isCurrent()) setSignerPending(false);
        }
    };

    /**
     * Both signer paths make the same request; they differ only in how it
     * reaches the signer. `app` hands it to a signer on this device as a deep
     * link, `qr` puts it on screen for one running somewhere else.
     *
     * Either way the reply comes back as an ephemeral event on a live
     * subscription, so it only lands while this page is listening — hence the
     * resume below.
     */
    const handleSignerConnect = async (mode: 'app' | 'qr') => {
        setSignerError("");
        try {
            const { startBunkerConnection } = await import('@/lib/signer');
            const { uri, connected } = startBunkerConnection({ qr: mode === 'qr' });
            // Cleared first, not just set for `qr`: a code left over from an
            // earlier attempt carries a secret this request doesn't use, so
            // showing it during the app flow would invite a scan that can
            // never be answered.
            setConnectUri(mode === 'qr' ? uri : "");
            const waiting = awaitSigner(connected);
            if (mode === 'app') window.location.href = uri;
            await waiting;
        } catch (error) {
            // A failed chunk load or a throw before the wait even starts would
            // otherwise be an unhandled rejection with nothing on screen.
            signerAttempt.current++;
            setSignerPending(false);
            setConnectUri("");
            setSignerError(error instanceof Error ? error.message : 'Não foi possível ligar ao assinador.');
            const { clearPendingConnection } = await import('@/lib/signer').catch(() => ({ clearPendingConnection: () => {} }));
            clearPendingConnection();
        }
    };

    const handleCancelSigner = async () => {
        // Bump first: any wait already in flight is now stale and must not be
        // able to complete a login behind the user's back.
        signerAttempt.current++;
        setSignerPending(false);
        setConnectUri("");
        setSignerError("");
        const { clearPendingConnection } = await import('@/lib/signer').catch(() => ({ clearPendingConnection: () => {} }));
        clearPendingConnection();
    };

    // Opening the signer app can freeze this page or drop its relay socket.
    // On the way back, pick the attempt up again rather than leaving a button
    // spinning against a subscription that is no longer listening.
    useEffect(() => {
        if (pubkey) return;
        let cancelled = false;

        const resume = async () => {
            try {
                const { readPendingConnection, resumeBunkerConnection } = await import('@/lib/signer');
                if (cancelled || !readPendingConnection()) return;
                const resumed = resumeBunkerConnection();
                // Re-arming supersedes whatever was waiting: awaitSigner bumps
                // the attempt id, so the old wait's result is ignored rather
                // than racing this one.
                if (resumed) {
                    // Same request as before the reload: if it was on screen as
                    // a QR, it still is — the code is only stale once the
                    // attempt itself is.
                    if (resumed.qr) setConnectUri(resumed.uri);
                    awaitSigner(resumed.connected);
                }
            } catch {
                // Nothing is awaiting this; a failure here just means no resume.
            }
        };

        resume();
        const onVisible = () => { if (document.visibilityState === 'visible') resume(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            cancelled = true;
            document.removeEventListener('visibilitychange', onVisible);
        };
        // Runs for the signed-out page only; awaitSigner is stable enough here.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pubkey]);

    const handleBunkerUriLogin = async () => {
        const input = bunkerUri.trim();
        if (!input) {
            setSignerError('Cola o endereço do teu assinador.');
            return;
        }
        setSignerError("");
        try {
            const { connectWithBunkerUri } = await import('@/lib/signer');
            // Supersedes any QR attempt: that code carries a single-use
            // secret belonging to a request this one replaces, so it has to
            // leave the screen rather than invite a scan nothing can answer.
            setConnectUri("");
            // Through awaitSigner like the deep link, so Cancelar invalidates
            // this wait too — otherwise cancelling still ended in a login when
            // the signer eventually answered.
            await awaitSigner(connectWithBunkerUri(input));
        } catch (error) {
            signerAttempt.current++;
            setSignerPending(false);
            setSignerError(error instanceof Error ? error.message : 'Não foi possível ligar ao assinador.');
        }
    };

    // ── Passkey protection for a locally stored key ──────────────────────
    const [vaultBusy, setVaultBusy] = useState(false);
    const [vaultError, setVaultError] = useState("");
    // A local key is the only thing worth protecting: NIP-07 and remote
    // signers never hand this device the secret in the first place.
    const hasLocalKey = Boolean(nsec || protectedKey);
    const canOfferPasskey = hasLocalKey && !isNip07 && !bunker && passkeysAvailable();

    const runVaultAction = async (action: () => Promise<void>) => {
        setVaultError("");
        setVaultBusy(true);
        try {
            await action();
        } catch (error) {
            // A cancelled prompt is a NotAllowedError, not a failure worth
            // shouting about — everything else gets its message shown.
            if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
                setVaultError(error instanceof Error ? error.message : 'Não foi possível concluir a operação.');
            }
        } finally {
            setVaultBusy(false);
        }
    };

    const handleProtectKey = () => runVaultAction(async () => {
        if (!privkeyHex) throw new Error('A chave tem de estar desbloqueada.');
        const { protectKey } = await import('@/lib/keyVault');
        const stored = await protectKey(privkeyHex, profileName || 'Oremus');
        // The login stays usable for this session; persistence drops it.
        setProtectedKey(stored);
    });

    const handleUnlockKey = () => runVaultAction(async () => {
        if (!protectedKey) return;
        const { unlockKey } = await import('@/lib/keyVault');
        unlockWithKey(await unlockKey(protectedKey));
    });

    const handleRemoveProtection = () => runVaultAction(async () => {
        if (!nsec) throw new Error('Desbloqueia a chave primeiro.');
        setProtectedKey(null);
    });

    // Keys shown in their bech32 form (NIP-19) — that is what other Nostr
    // clients ask for, and what the user can carry to another device.
    const npub = pubkey ? nip19.npubEncode(pubkey) : "";
    const [nsecRevealed, setNsecRevealed] = useState(false);
    const [copied, setCopied] = useState<'npub' | 'nsec' | null>(null);

    // Revealing is per-visit: leaving the page re-hides the secret.
    useEffect(() => () => setNsecRevealed(false), []);

    const copyKey = async (which: 'npub' | 'nsec', value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(which);
            window.setTimeout(() => setCopied(null), 2000);
        } catch {
            // Clipboard denied (insecure context, permissions) — the key is
            // on screen to copy by hand.
        }
    };

    const handlePictureFile = async (file: File | undefined) => {
        if (!file) return;
        setPictureError("");
        setIsProcessingPicture(true);
        try {
            edit({ picture: await fileToAvatarDataUrl(file) });
        } catch (error) {
            setPictureError(error instanceof Error ? error.message : 'Não foi possível usar esta imagem.');
        } finally {
            setIsProcessingPicture(false);
            // Let the same file be picked again after an error.
            if (pictureInputRef.current) pictureInputRef.current.value = "";
        }
    };

    // New-identity name
    const [newIdentityName, setNewIdentityName] = useState("");
    const [isCreatingIdentity, setIsCreatingIdentity] = useState(false);

    // A new identity publishes its display name straight away — without one the
    // account shows up as a bare public key everywhere, including the
    // Palavra leaderboards.
    const handleCreateIdentity = async () => {
        const name = newIdentityName.trim();
        setIsCreatingIdentity(true);
        try {
            generateLocalKey();
            if (!name) return;
            const profile = { name, display_name: name };
            setProfile(profile);
            try {
                // Generated on this device seconds ago, so there is nothing
                // published to merge with — and nothing to lose if the relays
                // can't be read.
                await publishNostrProfile(profile, { isNewIdentity: true });
            } catch (e) {
                // The identity exists either way; the name can be re-published
                // later from "Editar Perfil".
                console.warn('Identity created, but publishing the name failed:', e);
            }
        } finally {
            setIsCreatingIdentity(false);
        }
    };

    useEffect(() => {
        if (!pubkey) return;
        let cancelled = false;
        fetchNostrProfile(pubkey).then(p => {
            if (!cancelled && p) setProfile(p);
        });
        return () => { cancelled = true; };
    }, [pubkey, setProfile]);

    const closeProfileForm = () => {
        setTyped(null);
        setSaveError(false);
        setPictureError("");
        setIsEditingProfile(false);
    };

    const handleSaveProfile = async () => {
        if (edits?.name === undefined && edits?.picture === undefined) return closeProfileForm();
        setIsSaving(true);
        setSaveError(false);
        try {
            // Both name fields from the one box the form shows. Clients
            // differ on which they read, and leaving `display_name` at its old
            // value would rename you in some apps and not others.
            //
            // The merged profile comes back from the publish, so this device
            // keeps the fields the form doesn't show instead of forgetting
            // them until the next fetch.
            const saved = await publishNostrProfile({ name: edits.name, display_name: edits.name, picture: edits.picture });
            if (currentPubkey() !== pubkey) return;
            setProfile(saved);
            closeProfileForm();
        } catch (e) {
            console.error(e);
            setSaveError(true);
        } finally {
            setIsSaving(false);
        }
    };

    // A push subscription carries every time this device wants reminding at,
    // so any change — rosary time or an Hour — re-registers the whole set.
    // With a push server configured the reminders arrive with the app closed;
    // otherwise they fall back to the in-app timer.
    //
    // <input type="time"> fires a change per component (hour, then minute, and
    // repeatedly while stepping), and each registration is a permission prompt,
    // a pushManager.subscribe and a POST. So: debounce until the value settles,
    // then run registrations one at a time, dropping any that a newer edit has
    // already superseded — otherwise two in-flight POSTs can land out of order
    // and the server keeps the older schedule.
    const syncTimerRef = useRef<number | undefined>(undefined);
    const syncSeqRef = useRef(0);

    useEffect(() => () => window.clearTimeout(syncTimerRef.current), []);

    const syncReminders = (nextTime: string | null, nextHours: Record<string, string>, nextWeekly: string | null = weeklySummary ? weeklySummaryTime : null) => {
        const times = pushTimes(nextTime, nextHours, nextWeekly);

        window.clearTimeout(syncTimerRef.current);
        const seq = ++syncSeqRef.current;
        syncTimerRef.current = window.setTimeout(() => {
            enqueuePushSync(async () => {
                if (seq !== syncSeqRef.current) return;
                if (times.length === 0) {
                    await disablePushReminder();
                } else if (isPushConfigured()) {
                    await enablePushReminder(times);
                } else if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
                    await Notification.requestPermission();
                }
            });
        }, REMINDER_SYNC_DEBOUNCE_MS);
    };

    const setRosaryTime = (time: string | null) => {
        setNotificationTime(time);
        syncReminders(time, hourReminders);
    };

    const setHourTime = (hourId: string, time: string | null) => {
        const nextHours = { ...hourReminders };
        if (time) nextHours[hourId] = time; else delete nextHours[hourId];
        setHourReminder(hourId, time);
        syncReminders(notificationTime, nextHours);
    };

    return (
        <div className="flex-1 w-full flex flex-col">
            <PageHeader title={t.title} subtitle={t.subtitle} />
            <div className="p-6 max-w-md lg:max-w-5xl 2xl:max-w-6xl mx-auto flex-1 w-full">
            {/* Desktop: settings and identity side by side */}
            <div className="space-y-8 lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-8 lg:items-start">

            {/* Application Settings Section */}
            <section className="surface rounded-3xl p-6">
                <div className="flex items-center gap-2 mb-6">
                    <Settings className="text-zinc-500 dark:text-zinc-400" size={20} />
                    <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 wrap-anywhere">{t.settings}</h2>
                </div>

                <div className="space-y-6">
                    {/* Theme Preference */}
                    <div>
                        <p className="text-sm font-medium mb-3">{t.theme}</p>
                        <div className="flex flex-wrap gap-2">
                            {(['light', 'dark', 'system'] as ThemeMode[]).map((tMode) => (
                                <button
                                    key={tMode}
                                    onClick={() => setTheme(tMode)}
                                    className={`flex-1 py-2 px-3 rounded-xl flex flex-col items-center gap-1 transition-colors ${theme === tMode
                                        ? 'bg-liturgy-50 dark:bg-liturgy-900/30 text-liturgy-700 dark:text-liturgy-400 border border-liturgy-200 dark:border-liturgy-800'
                                        : 'bg-zinc-50 dark:bg-zinc-800/50 text-zinc-600 dark:text-zinc-400 border border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                        }`}
                                >
                                    {tMode === 'light' ? <Sun size={18} /> : tMode === 'dark' ? <Moon size={18} /> : <Monitor size={18} />}
                                    <span className="text-xs font-medium">
                                        {tMode === 'light' ? t.light : tMode === 'dark' ? t.dark : t.system}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Font Family */}
                    <div>
                        <div className="flex items-center gap-2 mb-3">
                            <Type className="text-zinc-500 dark:text-zinc-400" size={16} />
                            <p className="text-sm font-medium">Tipo de Letra</p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {([['serif', 'Serifada'], ['sans', 'Sem Serifa']] as [FontFamily, string][]).map(([fam, label]) => (
                                <button
                                    key={fam}
                                    onClick={() => setFontFamily(fam)}
                                    className={`flex-1 py-2 px-3 rounded-xl text-center transition-colors ${fontFamily === fam
                                        ? 'bg-liturgy-50 dark:bg-liturgy-900/30 text-liturgy-700 dark:text-liturgy-400 border border-liturgy-200 dark:border-liturgy-800'
                                        : 'bg-zinc-50 dark:bg-zinc-800/50 text-zinc-600 dark:text-zinc-400 border border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                        }`}
                                >
                                    {/* Each label in its own face, so the choice is visible before it is made. */}
                                    <span className={`text-xs font-medium ${fam === 'serif' ? 'font-reading' : 'font-ui [font-feature-settings:"cv05"]'}`}>{label}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Font Size */}
                    <div>
                        <p className="text-sm font-medium mb-3">Tamanho do Texto</p>
                        <div className="flex gap-2 items-stretch">
                            {(Object.keys(CONTENT_FONT_SCALE) as FontSize[]).map((sz) => (
                                <button
                                    key={sz}
                                    onClick={() => setFontSize(sz)}
                                    aria-label={`Tamanho ${CONTENT_FONT_SCALE[sz].label}`}
                                    aria-pressed={fontSize === sz}
                                    className={`flex-1 min-w-0 py-3 px-1 rounded-xl flex items-center justify-center transition-colors ${fontSize === sz
                                        ? 'bg-liturgy-50 dark:bg-liturgy-900/30 text-liturgy-700 dark:text-liturgy-400 border border-liturgy-200 dark:border-liturgy-800'
                                        : 'bg-zinc-50 dark:bg-zinc-800/50 text-zinc-600 dark:text-zinc-400 border border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                        }`}
                                >
                                    <span className="font-semibold leading-none" style={{ fontSize: CONTENT_FONT_SCALE[sz].size }}>A</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex items-center justify-between gap-4">
                        <div>
                            <p className="text-sm font-medium">Acompanhar a leitura</p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                Sublinha o que o áudio está a dizer. Desligado, só ouves.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={() => setReadAlong(!readAlong)}
                            role="switch"
                            aria-checked={readAlong}
                            aria-label="Acompanhar a leitura"
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 focus:ring-offset-2 ${readAlong ? 'bg-liturgy-600' : 'bg-zinc-200 dark:bg-zinc-700'}`}
                        >
                            <span
                                aria-hidden="true"
                                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${readAlong ? 'translate-x-5' : 'translate-x-0'}`}
                            />
                        </button>
                    </div>

                    {/* Rosary Mode — segmented so both options are always visible */}
                    <div>
                        <p className="text-sm font-medium mb-3">{t.rosaryMode}</p>
                        <div role="group" aria-label={t.rosaryMode} className="flex flex-wrap gap-2">
                            {([['beginner', 'Guiado', 'Todas as orações, conta a conta'], ['advanced', 'Só mistérios', 'Reza as contas ao teu ritmo']] as [RosaryBeadMode, string, string][]).map(([mode, label, desc]) => (
                                <button
                                    key={mode}
                                    onClick={() => setRosaryMode(mode)}
                                    aria-pressed={rosaryMode === mode}
                                    className={`flex-1 py-2 px-3 rounded-xl text-center transition-colors ${rosaryMode === mode
                                        ? 'bg-liturgy-50 dark:bg-liturgy-900/30 text-liturgy-700 dark:text-liturgy-400 border border-liturgy-200 dark:border-liturgy-800'
                                        : 'bg-zinc-50 dark:bg-zinc-800/50 text-zinc-600 dark:text-zinc-400 border border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                        }`}
                                >
                                    <span className="text-xs font-semibold block">{label}</span>
                                    <span className="text-[0.65rem] block mt-0.5 opacity-70">{desc}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Notification Preference */}
                    <div>
                        <div className="flex items-center gap-2 mb-3">
                            <Bell className="text-zinc-500 dark:text-zinc-400" size={16} />
                            <p className="text-sm font-medium">{t.notifications}</p>
                        </div>
                        <ReminderRow label="Terço" time={notificationTime} defaultTime={ROSARY_DEFAULT_TIME} onChange={setRosaryTime} />
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-2">
                            {pushSubscribed
                                ? 'Lembrete ativo: chega mesmo com a aplicação fechada.'
                                : 'Por agora, o lembrete só aparece com a aplicação aberta.'}
                        </p>
                    </div>

                    {/* Liturgy of the Hours reminders — one per canonical Hour */}
                    <div>
                        <div className="flex items-center gap-2 mb-1">
                            <Clock className="text-zinc-500 dark:text-zinc-400" size={16} />
                            <p className="text-sm font-medium">Liturgia das Horas</p>
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-3">
                            Escolhe as Horas que queres rezar. Cada uma avisa à hora que definires.
                        </p>
                        <div className="space-y-2">
                            {CANONICAL_HOURS.map((hour) => (
                                <ReminderRow
                                    key={hour.id}
                                    label={hour.label}
                                    time={hourReminders[hour.id]}
                                    defaultTime={hour.defaultTime}
                                    onChange={(time) => setHourTime(hour.id, time)}
                                />
                            ))}
                        </div>
                    </div>

                    {/* Weekly summary — opt-in, on Saturdays, what Resumo da Semana shows. */}
                    <div>
                        <div className="flex items-center gap-2 mb-1">
                            <CalendarDays className="text-zinc-500 dark:text-zinc-400" size={16} />
                            <p className="text-sm font-medium">Notificação Semanal</p>
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-3">
                            Ao sábado, quantos dias rezaste a Missa e cada uma das Horas.
                        </p>
                        <ReminderRow
                            label="Resumo da Semana"
                            time={weeklySummary ? weeklySummaryTime : null}
                            defaultTime={weeklySummaryTime}
                            onChange={(time) => {
                                setWeeklySummary(time !== null);
                                if (time) setWeeklySummaryTime(time);
                                syncReminders(notificationTime, hourReminders, time);
                            }}
                        />
                    </div>
                </div>
            </section>
            {/* Nostr Identity Section */}
            {pubkey ? (
                <section className="surface rounded-3xl p-6">
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 wrap-anywhere">{t.identity}</h2>
                        {!isEditingProfile && (
                            <button onClick={() => setIsEditingProfile(true)} className="text-xs text-liturgy-700 dark:text-liturgy-400 hover:text-liturgy-800 font-medium flex items-center gap-1">
                                Editar Perfil
                            </button>
                        )}
                    </div>

                    {/* Profile Header */}
                    <div className="flex items-center gap-4 mb-6">
                        {profilePicture ? (
                            <img src={profilePicture} alt="Profile" className="w-16 h-16 rounded-full object-cover border border-zinc-200 dark:border-zinc-700" />
                        ) : (
                            <div className="w-16 h-16 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-500 dark:text-zinc-400">
                                <User size={24} />
                            </div>
                        )}
                        <div>
                            <h3 className="font-bold text-lg dark:text-zinc-100">{profileName || 'Anónimo'}</h3>
                            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span>
                                {t.authenticated} {bunker ? 'Assinador remoto' : isNip07 ? 'NIP-07' : 'Chave Local'}
                            </div>
                        </div>
                    </div>

                    {isEditingProfile ? (
                        <div className="space-y-4 mb-6 pb-6 border-b border-zinc-100 dark:border-zinc-800">
                            <div>
                                <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1 block">Nome</label>
                                <input
                                    type="text"
                                    value={profileName}
                                    onChange={e => edit({ name: e.target.value })}
                                    placeholder="O teu nome..."
                                    className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl px-4 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 outline-hidden"
                                />
                            </div>
                            <div>
                                <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1 block">Imagem de Perfil</label>
                                <div className="flex items-center gap-3">
                                    {profilePicture ? (
                                        <img src={profilePicture} alt="" className="w-12 h-12 rounded-full object-cover border border-zinc-200 dark:border-zinc-700 shrink-0" />
                                    ) : (
                                        <div className="w-12 h-12 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-500 dark:text-zinc-400 shrink-0">
                                            <User size={20} />
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => pictureInputRef.current?.click()}
                                        disabled={isProcessingPicture}
                                        className="flex items-center gap-2 px-3 py-2 rounded-xl bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-sm font-medium text-zinc-700 dark:text-zinc-200 transition-colors disabled:opacity-50"
                                    >
                                        {isProcessingPicture ? (
                                            <div className="w-4 h-4 border-2 border-zinc-400/40 border-t-zinc-500 rounded-full animate-spin" />
                                        ) : (
                                            <Upload size={15} aria-hidden="true" />
                                        )}
                                        Carregar imagem
                                    </button>
                                    {profilePicture && (
                                        <button
                                            type="button"
                                            onClick={() => { edit({ picture: "" }); setPictureError(""); }}
                                            className="text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
                                        >
                                            Remover
                                        </button>
                                    )}
                                </div>
                                <input
                                    ref={pictureInputRef}
                                    type="file"
                                    accept="image/*"
                                    onChange={e => handlePictureFile(e.target.files?.[0])}
                                    className="hidden"
                                />
                                {pictureError && (
                                    <p className="text-xs text-red-600 dark:text-red-400 mt-2">{pictureError}</p>
                                )}
                                <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400 mt-3 mb-1 block">ou um endereço (URL)</label>
                                <input
                                    type="url"
                                    value={profilePicture.startsWith('data:') ? '' : profilePicture}
                                    onChange={e => edit({ picture: e.target.value })}
                                    placeholder={profilePicture.startsWith('data:') ? 'A usar a imagem carregada' : 'https://'}
                                    className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl px-4 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 outline-hidden"
                                />
                            </div>
                            {saveError && (
                                <p role="alert" className="text-xs text-red-600 dark:text-red-400">Não foi possível guardar o perfil. Tenta outra vez.</p>
                            )}
                            <div className="flex gap-2 pt-2">
                                <button
                                    onClick={closeProfileForm}
                                    className="flex-1 py-2 px-4 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 rounded-xl text-sm font-medium transition-colors"
                                    disabled={isSaving}
                                >
                                    Cancelar
                                </button>
                                <button
                                    onClick={handleSaveProfile}
                                    className="flex-1 py-2 px-4 cta-primary rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2"
                                    disabled={isSaving}
                                >
                                    {isSaving ? (
                                        <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                                    ) : (
                                        <Save size={16} />
                                    )}
                                    Guardar
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            <div>
                                <div className="flex items-center justify-between gap-2 mb-1">
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{t.pubkey}</p>
                                    <button
                                        type="button"
                                        onClick={() => copyKey('npub', npub)}
                                        className="text-xs text-liturgy-700 dark:text-liturgy-400 hover:text-liturgy-800 font-medium flex items-center gap-1"
                                    >
                                        {copied === 'npub'
                                            ? <><Check size={12} aria-hidden="true" /> Copiado</>
                                            : <><Copy size={12} aria-hidden="true" /> Copiar</>}
                                    </button>
                                </div>
                                <code className="text-xs break-all bg-zinc-100 dark:bg-zinc-950 p-2 rounded-lg block">
                                    {npub}
                                </code>
                            </div>

                            {/* Passkey protection for the stored key. */}
                            {canOfferPasskey && (
                                <div className="rounded-xl bg-zinc-50 dark:bg-zinc-900/60 p-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <div>
                                            <p className="text-sm font-medium flex items-center gap-1.5">
                                                {protectedKey ? <Lock size={13} aria-hidden="true" /> : <LockOpen size={13} aria-hidden="true" />}
                                                {protectedKey ? 'Chave protegida' : 'Chave guardada sem proteção'}
                                            </p>
                                            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                                {protectedKey
                                                    ? (isLocked
                                                        ? 'Desbloqueia para sincronizar e ver a chave. As orações continuam a contar neste dispositivo.'
                                                        : 'Encriptada neste dispositivo, desbloqueada nesta sessão.')
                                                    : 'Encripta a chave com a biometria do dispositivo. Fica ilegível para quem aceda ao armazenamento do navegador.'}
                                            </p>
                                        </div>
                                        {protectedKey && !isLocked && (
                                            <span className="shrink-0 text-[0.65rem] font-bold uppercase tracking-widest text-liturgy-700 dark:text-liturgy-400">
                                                Ativa
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex gap-2 mt-3">
                                        {!protectedKey && (
                                            <button
                                                type="button"
                                                onClick={handleProtectKey}
                                                disabled={vaultBusy || !nsec}
                                                className="flex-1 py-2 px-3 rounded-lg bg-liturgy-700 hover:bg-liturgy-800 dark:bg-liturgy-400 dark:hover:bg-liturgy-300 text-white dark:text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50"
                                            >
                                                Proteger com biometria
                                            </button>
                                        )}
                                        {protectedKey && isLocked && (
                                            <button
                                                type="button"
                                                onClick={handleUnlockKey}
                                                disabled={vaultBusy}
                                                className="flex-1 py-2 px-3 rounded-lg bg-liturgy-700 hover:bg-liturgy-800 dark:bg-liturgy-400 dark:hover:bg-liturgy-300 text-white dark:text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50"
                                            >
                                                Desbloquear
                                            </button>
                                        )}
                                        {protectedKey && !isLocked && (
                                            <button
                                                type="button"
                                                onClick={handleRemoveProtection}
                                                disabled={vaultBusy}
                                                className="py-2 px-3 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-xs font-medium transition-colors disabled:opacity-50"
                                            >
                                                Remover proteção
                                            </button>
                                        )}
                                    </div>
                                    {protectedKey && (
                                        <div className="flex items-center justify-between gap-4 mt-3">
                                            <div>
                                                <p className="text-sm font-medium">Desbloquear ao abrir</p>
                                                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                                    Pede a biometria assim que a aplicação abre.
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setAutoUnlock(!autoUnlock)}
                                                role="switch"
                                                aria-checked={autoUnlock}
                                                aria-label="Desbloquear ao abrir"
                                                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 focus:ring-offset-2 ${autoUnlock ? 'bg-liturgy-600' : 'bg-zinc-200 dark:bg-zinc-700'}`}
                                            >
                                                <span
                                                    aria-hidden="true"
                                                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${autoUnlock ? 'translate-x-5' : 'translate-x-0'}`}
                                                />
                                            </button>
                                        </div>
                                    )}
                                    {vaultError && <p className="text-red-500 text-xs mt-2">{vaultError}</p>}
                                </div>
                            )}

                            {/* The secret key exists only for locally generated
                                identities — with NIP-07 the extension keeps it.
                                It is the only way to carry this identity (and
                                its streaks) to another device, so it has to be
                                reachable, but never on screen by default. */}
                            {protectedKey && isLocked && (
                                <div>
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-1">Chave privada</p>
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                        Protegida. Desbloqueia acima para a ver ou copiar.
                                    </p>
                                </div>
                            )}
                            {nsec && (
                                <div>
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                        <p className="text-xs text-zinc-500 dark:text-zinc-400">Chave privada</p>
                                        <div className="flex items-center gap-3">
                                            {nsecRevealed && (
                                                <button
                                                    type="button"
                                                    onClick={() => copyKey('nsec', nsec)}
                                                    className="text-xs text-liturgy-700 dark:text-liturgy-400 hover:text-liturgy-800 font-medium flex items-center gap-1"
                                                >
                                                    {copied === 'nsec'
                                                        ? <><Check size={12} aria-hidden="true" /> Copiado</>
                                                        : <><Copy size={12} aria-hidden="true" /> Copiar</>}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => setNsecRevealed(v => !v)}
                                                aria-pressed={nsecRevealed}
                                                className="text-xs text-liturgy-700 dark:text-liturgy-400 hover:text-liturgy-800 font-medium flex items-center gap-1"
                                            >
                                                {nsecRevealed
                                                    ? <><EyeOff size={12} aria-hidden="true" /> Ocultar</>
                                                    : <><Eye size={12} aria-hidden="true" /> Mostrar</>}
                                            </button>
                                        </div>
                                    </div>
                                    {nsecRevealed ? (
                                        <>
                                            <code className="text-xs break-all bg-zinc-100 dark:bg-zinc-950 p-2 rounded-lg block">
                                                {nsec}
                                            </code>
                                            <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500 mt-2">
                                                <TriangleAlert size={13} className="shrink-0 mt-0.5" aria-hidden="true" />
                                                Quem tiver esta chave assume a tua identidade. Guarda-a num sítio seguro e nunca a partilhes.
                                            </p>
                                        </>
                                    ) : (
                                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                            Usa-a para entrar na mesma conta noutro dispositivo, para manter os teus dados.
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Streak + favourites + settings sync — opt-in, encrypted before leaving
                        the device. Only the reader-level preferences travel; the ones that
                        answer to the screen (tema, tamanho do texto, velocidade) stay where
                        they were set. */}
                    <div className="flex items-center justify-between gap-4 mt-6 pt-6 border-t border-zinc-100 dark:border-zinc-800">
                        <div>
                            <p className="text-sm font-medium">Sincronizar entre dispositivos</p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                Guarda sequências, favoritos e preferências de leitura na rede, encriptados —
                                só os teus dispositivos os conseguem ler.
                            </p>
                        </div>
                        <button
                            onClick={() => setShareStreaks(!shareStreaks)}
                            role="switch"
                            aria-checked={shareStreaks}
                            aria-label="Sincronizar entre dispositivos"
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 focus:ring-offset-2 ${shareStreaks ? 'bg-liturgy-600' : 'bg-zinc-200 dark:bg-zinc-700'}`}
                        >
                            <span
                                aria-hidden="true"
                                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${shareStreaks ? 'translate-x-5' : 'translate-x-0'}`}
                            />
                        </button>
                    </div>

                    {/* Publishing a public result is a different decision from the
                        encrypted sync above: that one backs your progress up to
                        yourself, this one tells everyone you played. Off until asked
                        for, and separate so turning on sync never turns on sharing. */}
                    <div className="flex items-center justify-between gap-4 mt-6 pt-6 border-t border-zinc-100 dark:border-zinc-800">
                        <div>
                            <p className="text-sm font-medium">{tPalavra.shareToggle}</p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                {tPalavra.shareToggleHelp}
                            </p>
                        </div>
                        <button
                            onClick={() => {
                                setSharePalavraResults(palavraPubkey, !sharePalavraResults);
                                // Now, so the other devices follow it.
                                syncNostrNow();
                            }}
                            role="switch"
                            aria-checked={sharePalavraResults}
                            aria-label={tPalavra.shareToggle}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 focus:ring-offset-2 ${sharePalavraResults ? 'bg-liturgy-600' : 'bg-zinc-200 dark:bg-zinc-700'}`}
                        >
                            <span
                                aria-hidden="true"
                                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${sharePalavraResults ? 'translate-x-5' : 'translate-x-0'}`}
                            />
                        </button>
                    </div>

                    {/* Renders nothing at all until this identity has won
                        something, so a profile page isn't given a section
                        about an empty shelf. */}
                    {palavraPubkey && <MyBadges pubkey={palavraPubkey} />}

                    <button
                        onClick={logout}
                        className="mt-6 w-full py-2 px-4 bg-red-50 hover:bg-red-100 dark:bg-red-950/30 dark:hover:bg-red-950/50 text-red-600 rounded-xl font-medium transition-colors"
                    >
                        {t.logout}
                    </button>
                </section>
            ) : (
                <section className="surface rounded-3xl p-6">
                    <div className="space-y-4">
                        <p className="text-sm text-zinc-600 dark:text-zinc-400">
                            {t.loginPrompt}
                        </p>

                        <div className="space-y-2">
                            <input
                                type="text"
                                value={newIdentityName}
                                onChange={(e) => setNewIdentityName(e.target.value)}
                                maxLength={24}
                                placeholder="O teu nome (opcional)"
                                className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl px-4 py-3 text-sm text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 outline-hidden placeholder:text-zinc-400"
                            />
                            <button
                                type="button"
                                onClick={handleCreateIdentity}
                                disabled={isCreatingIdentity}
                                className="w-full py-3 px-4 cta-primary rounded-xl font-medium transition-colors disabled:opacity-60"
                            >
                                {isCreatingIdentity ? 'A criar…' : t.createKey}
                            </button>
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 text-center">
                            {t.keyDisclaimer} O nome fica público e é o que os outros veem se publicares os teus resultados da Palavra. Podes mudá-lo ou deixá-lo em branco.
                        </p>

                        <div className="relative">
                            <div className="absolute inset-0 flex items-center">
                                <div className="w-full border-t border-zinc-200 dark:border-zinc-800"></div>
                            </div>
                            <div className="relative flex justify-center text-xs">
                                <span className="surface-bg px-2 text-zinc-500 dark:text-zinc-400">{t.or}</span>
                            </div>
                        </div>

                        {/* Custom Key Login */}
                        <div className="space-y-2">
                            <input
                                type="password"
                                value={customKey}
                                onChange={e => {
                                    setCustomKey(e.target.value);
                                    setKeyError("");
                                }}
                                placeholder="Colar chave secreta (nsec ou hex)"
                                className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl px-4 py-3 text-sm text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 outline-hidden placeholder:text-zinc-400"
                            />
                            {keyError && <p className="text-red-500 text-xs px-1">{keyError}</p>}
                            <button
                                onClick={() => {
                                    if (!customKey.trim()) {
                                        setKeyError("Por favor, introduz uma chave");
                                        return;
                                    }
                                    try {
                                        loginWithPrivateKey(customKey.trim());
                                    } catch (e) {
                                        setKeyError(e instanceof Error ? e.message : "Chave inválida");
                                    }
                                }}
                                className="w-full py-3 px-4 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 rounded-xl font-medium transition-colors box-border"
                            >
                                Entrar com Chave Privada
                            </button>
                        </div>

                        <div className="relative pt-2">
                            <div className="absolute inset-0 flex flex-col justify-center">
                                <div className="w-full border-t border-zinc-200 dark:border-zinc-800"></div>
                            </div>
                            <div className="relative flex justify-center text-xs">
                                <span className="surface-bg px-2 text-zinc-500 dark:text-zinc-400">{t.or}</span>
                            </div>
                        </div>

                        {/* Signer apps are the phone's answer — they are not
                            extensions and never inject window.nostr. Three
                            ways in, in order of how little the user has to do:
                            open the app on this device, scan a code with a
                            signer on another one, or paste an address. */}
                        <div className="space-y-2">
                            <p className="text-sm font-medium flex items-center gap-1.5">
                                <Smartphone size={15} aria-hidden="true" />
                                Entrar com assinador
                            </p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                Abre a tua aplicação de assinatura para aprovar a ligação. A chave nunca sai de lá.
                            </p>
                            <button
                                type="button"
                                onClick={() => handleSignerConnect('app')}
                                disabled={signerPending}
                                className="w-full py-3 px-4 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 rounded-xl font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
                            >
                                {signerPending && <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />}
                                Abrir aplicação de assinatura
                            </button>

                            {/* For a signer that isn't on this device: the same
                                request, in a form another device can read. */}
                            <button
                                type="button"
                                onClick={() => handleSignerConnect('qr')}
                                disabled={signerPending}
                                className="w-full py-2 px-4 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
                            >
                                <QrCode size={15} aria-hidden="true" />
                                O assinador está noutro dispositivo
                            </button>

                            {/* Opens on failure: after a lost approval this is
                                the way through, and the request that was just
                                approved cannot be retried. */}
                            <details className="px-1" open={!!signerError}>
                                <summary className="text-xs text-liturgy-700 dark:text-liturgy-400 cursor-pointer">
                                    Não resultou? Colar o endereço do assinador
                                </summary>
                                <div className="space-y-2 mt-2">
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                        No Amber (ou outro assinador): adiciona uma aplicação, copia o endereço
                                        <span className="font-mono"> bunker://</span> e cola-o aqui — também aceita
                                        um identificador NIP-05 (nome@dominio). Ligar por aqui não depende de
                                        apanhar a resposta enquanto o navegador está suspenso.
                                    </p>
                                    <input
                                        type="text"
                                        value={bunkerUri}
                                        onChange={e => { setBunkerUri(e.target.value); setSignerError(""); }}
                                        placeholder="bunker://... ou nome@dominio"
                                        className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl px-4 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-liturgy-700 dark:focus:ring-liturgy-400 outline-hidden placeholder:text-zinc-400"
                                    />
                                    <button
                                        type="button"
                                        onClick={handleBunkerUriLogin}
                                        disabled={signerPending}
                                        className="w-full py-2 px-4 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 rounded-xl text-sm font-medium transition-colors disabled:opacity-60"
                                    >
                                        Ligar ao assinador
                                    </button>
                                </div>
                            </details>

                            {/* Announced: the hint exists for someone with no
                                other signal that anything is wrong, so it has
                                to reach a screen reader that isn't re-scanning
                                the page. */}
                            {signerPending && (
                                <div aria-live="polite">
                                    <div className="flex items-center justify-between gap-2 px-1">
                                        <p className="text-xs text-zinc-500 dark:text-zinc-400">A ligar ao assinador...</p>
                                        <button
                                            type="button"
                                            onClick={handleCancelSigner}
                                            className="text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300 shrink-0"
                                        >
                                            Cancelar
                                        </button>
                                    </div>

                                    {/* The same request as the deep link, in a
                                        form a signer on another device can
                                        take. White surround whatever the
                                        theme: a QR inverted by dark mode is
                                        one many scanners refuse. */}
                                    {connectUri && (
                                        <div className="mt-3 space-y-2">
                                            <p className="text-xs text-zinc-500 dark:text-zinc-400 px-1">
                                                Lê este código com a aplicação de assinatura do outro dispositivo:
                                            </p>
                                            <div className="bg-white p-3 rounded-xl w-fit mx-auto">
                                                <QRCodeSVG
                                                    value={connectUri}
                                                    size={176}
                                                    marginSize={0}
                                                    title="Código de ligação ao assinador"
                                                />
                                            </div>
                                        </div>
                                    )}
                                    {signerHint && (
                                        <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500 px-1 mt-1">
                                            <TriangleAlert size={13} className="shrink-0 mt-0.5" aria-hidden="true" />
                                            {signerHint}
                                        </p>
                                    )}
                                </div>
                            )}
                            {signerError && <p role="alert" className="text-red-500 text-xs px-1">{signerError}</p>}
                        </div>

                        <div className="space-y-2">
                            <button
                                onClick={handleNip07Login}
                                disabled={!hasNip07}
                                className="w-full py-3 px-4 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 rounded-xl font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                {t.loginNip07}
                            </button>
                            {!hasNip07 && (
                                <p className="text-xs text-zinc-500 dark:text-zinc-400 px-1">
                                    {isInstalledApp ? t.nip07MissingInApp : t.nip07Missing}
                                </p>
                            )}
                            {nip07Error && <p className="text-red-500 text-xs px-1">{nip07Error}</p>}
                        </div>
                    </div>
                </section>
            )}

            </div>
            <RelayStatus />
            </div>
        </div>
    );
}
