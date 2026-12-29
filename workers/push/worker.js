// mORA push reminder Worker.
//
// HTTP API (called by the app, src/lib/push.ts):
//   POST   /subscriptions  { subscription, times: ["HH:MM" | "D@HH:MM"], tz: "Europe/Lisbon" }
//   ("6@22:00" is due only on Saturdays, local time; 0 is Sunday.)
//   DELETE /subscriptions  { endpoint }
//
// A cron trigger (every 5 min, wrangler.toml) walks the KV-stored
// subscriptions and delivers a payload-less push to everyone whose local
// time has just passed their chosen reminder time. Payload-less pushes need
// no RFC 8291 encryption — only a VAPID JWT — and the service worker
// (src/sw.ts) supplies the notification text.
//
// Bindings/secrets (see README.md): SUBSCRIPTIONS (KV), WRITE_LIMIT,
// VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY_JWK, VAPID_SUBJECT.

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
};

// How long after the chosen minute a reminder may still fire. Covers cron
// jitter and the 5-minute schedule without ever double-sending (the per-time
// lastSent marks guard that). Mirrored by DELIVERY_WINDOW_MIN in
// src/lib/reminderSchedule.ts, which derives both the service worker's label
// matching and the in-app fallback's catch-up window from it — change both.
const DELIVERY_WINDOW_MIN = 15;

// Rosary reminder + the five canonical Hours + the weekly summary, with room to spare.
const MAX_TIMES_PER_SUBSCRIPTION = 12;

// Real values are ~200 / ~90 / ~25 characters. Capped so one anonymous POST
// can't store a record big enough to stall the cron for everyone after it.
const MAX_ENDPOINT_LENGTH = 1024;
const MAX_KEY_LENGTH = 256;

// Known Web Push service hosts. Restricting endpoints to these prevents the
// worker from being abused as a credentialed requester to arbitrary servers
// (SSRF) or as an oracle for VAPID JWTs with attacker-chosen `aud` values.
const PUSH_HOST_SUFFIXES = [
    'fcm.googleapis.com',            // Chrome / Chromium
    '.push.services.mozilla.com',    // Firefox
    '.push.apple.com',               // Safari (web.push.apple.com + regions)
    '.notify.windows.com',           // Edge (WNS)
    '.push.samsungosp.com',          // Samsung Internet
];

function isAllowedPushEndpoint(endpoint) {
    try {
        const { protocol, hostname } = new URL(endpoint);
        if (protocol !== 'https:') return false;
        return PUSH_HOST_SUFFIXES.some((h) =>
            h.startsWith('.') ? hostname === h.slice(1) || hostname.endsWith(h) : hostname === h
        );
    } catch {
        return false;
    }
}

const json = (status, body) =>
    new Response(body ? JSON.stringify(body) : null, {
        status,
        headers: { 'Content-Type': 'application/json', ...CORS },
    });

async function endpointKey(endpoint) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const b64url = (bytes) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Imported once per tick, not once per push.
let signingKey;
function vapidKey(env) {
    signingKey ??= crypto.subtle.importKey(
        'jwk',
        JSON.parse(env.VAPID_PRIVATE_KEY_JWK),
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign']
    ).catch((error) => {
        signingKey = undefined;
        throw error;
    });
    return signingKey;
}

async function vapidHeaders(endpoint, env) {
    const { origin } = new URL(endpoint);
    const encoder = new TextEncoder();

    const header = b64url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const claims = b64url(encoder.encode(JSON.stringify({
        aud: origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: env.VAPID_SUBJECT,
    })));

    const key = await vapidKey(env);
    // WebCrypto ECDSA signatures are already the raw r||s form JWT wants.
    const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        encoder.encode(`${header}.${claims}`)
    );

    return {
        Authorization: `vapid t=${header}.${claims}.${b64url(signature)}, k=${env.VAPID_PUBLIC_KEY}`,
        // An hour: a phone switched on much later has missed the prayer, and
        // the text would no longer name it (see DELIVERY_WINDOW_MIN).
        TTL: '3600',
        Urgency: 'normal',
    };
}

/** @returns {'sent' | 'gone' | 'failed'} */
async function sendPush(subscription, env) {
    try {
        const res = await fetch(subscription.endpoint, {
            method: 'POST',
            headers: await vapidHeaders(subscription.endpoint, env),
        });
        if (res.status === 404 || res.status === 410) return 'gone';
        if (res.ok || res.status === 201) return 'sent';
        // Visible in `wrangler tail`: a push service's refusal says why (bad
        // VAPID token, bad subject…), and 'failed' is otherwise silent.
        console.error(`Push refused: ${res.status} ${new URL(subscription.endpoint).host} ${await res.text().catch(() => '')}`);
        return 'failed';
    } catch (error) {
        console.error('Push request threw:', error);
        return 'failed';
    }
}

/** The local calendar day before `isoDate` ("YYYY-MM-DD"). */
function previousDate(isoDate) {
    const d = new Date(`${isoDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

/**
 * Writes a record with its schedule copied into KV metadata, which `list()`
 * returns for free: a tick can then see who is due without a `get` per user.
 */
function putRecord(env, key, { subscription, tz, times, lastSent }) {
    return env.SUBSCRIPTIONS.put(
        key,
        JSON.stringify({ subscription, tz, times, lastSent }),
        { metadata: { tz, times, lastSent } },
    );
}

/** The times in `times` due now and not yet sent, each with the local date its send mark belongs to. */
function dueTimes({ tz, times, lastSent }, now) {
    const local = localParts(tz, now);
    if (!local) return [];
    const due = [];
    for (const time of times) {
        if (typeof time !== 'string') continue;
        const [weekday, clock] = time.includes('@') ? time.split('@') : [null, time];
        const [h, m] = clock.split(':').map(Number);
        const target = h * 60 + m;

        // Completas sits near midnight, so the delivery window has to wrap: a
        // 23:55 reminder is still due at 00:05. It belongs to the previous
        // local date — key the send mark that way, or tonight's send looks
        // already done.
        let delta = local.minutes - target;
        let dueDate = local.date;
        if (delta < 0 && delta + 1440 < DELIVERY_WINDOW_MIN) {
            delta += 1440;
            dueDate = previousDate(local.date);
        }
        if (delta < 0 || delta >= DELIVERY_WINDOW_MIN) continue;
        if (weekday !== null && new Date(`${dueDate}T00:00:00Z`).getUTCDay() !== Number(weekday)) continue;
        if (lastSent[time] === dueDate) continue;
        due.push({ time, dueDate });
    }
    return due;
}

/** Old records carry a single `time`/`lastSentDate`; read them as a one-entry schedule. */
function schedule(rec) {
    return {
        tz: rec.tz,
        times: Array.isArray(rec.times) ? rec.times : [rec.time],
        lastSent: rec.lastSent ?? (rec.lastSentDate ? { [rec.time]: rec.lastSentDate } : {}),
    };
}

/** Sends whatever is due for one subscription and records the send marks. */
async function deliver(env, key, meta, now) {
    // Records written before the schedule moved into metadata have none: the
    // first tick reads them in full and rewrites them in the current shape.
    if (meta && dueTimes(meta, now).length === 0) return;

    const raw = await env.SUBSCRIPTIONS.get(key);
    if (!raw) return;
    let rec;
    try {
        rec = JSON.parse(raw);
    } catch {
        await env.SUBSCRIPTIONS.delete(key);
        return;
    }
    const { tz, times, lastSent } = schedule(rec);
    const due = dueTimes({ tz, times, lastSent }, now);

    let dirty = !meta;
    for (const { time, dueDate } of due) {
        const outcome = await sendPush(rec.subscription, env);
        if (outcome === 'gone') {
            await env.SUBSCRIPTIONS.delete(key);
            return;
        }
        if (outcome === 'sent') {
            lastSent[time] = dueDate;
            dirty = true;
        }
        // 'failed' → retried on the next cron tick within the window
    }
    if (!dirty) return;
    // Drop marks for times no longer scheduled, so the map can't grow without
    // bound as the user edits reminders.
    for (const t of Object.keys(lastSent)) {
        if (!times.includes(t)) delete lastSent[t];
    }
    await putRecord(env, key, { subscription: rec.subscription, tz, times, lastSent });
}

function localParts(tz, now) {
    try {
        const fmt = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        });
        const p = Object.fromEntries(fmt.formatToParts(now).map(({ type, value }) => [type, value]));
        return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
    } catch {
        return null; // unknown timezone — subscription is skipped
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

        // The calendar used to be proxied here too. It now reaches the app
        // over Nostr instead (server/agenda), which needs no proxy and no
        // deployed Worker — so this is back to being only about push.
        if (url.pathname !== '/subscriptions') return json(404, { error: 'not found' });

        // shortcut: per IP and per Cloudflare location, so it stops a burst but
        // not a patient script spreading the day's 1,000 free KV writes over
        // hours; count per day in a Durable Object if that ever happens.
        const { success } = await env.WRITE_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') ?? '' });
        if (!success) return json(429, { error: 'too many requests' });

        let body;
        try {
            body = await request.json();
        } catch {
            return json(400, { error: 'invalid JSON' });
        }

        if (request.method === 'POST') {
            const { subscription, time, times, tz } = body ?? {};
            const endpoint = subscription?.endpoint;
            // `times` is the current field (rosary reminder + each enabled
            // Hour); `time` is the pre-Hours single-reminder field, still
            // accepted so an older app build keeps working.
            const wanted = Array.isArray(times) ? times : [time];
            const p256dh = subscription?.keys?.p256dh;
            const auth = subscription?.keys?.auth;
            if (
                typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT_LENGTH ||
                !isAllowedPushEndpoint(endpoint) ||
                typeof p256dh !== 'string' || p256dh.length > MAX_KEY_LENGTH ||
                typeof auth !== 'string' || auth.length > MAX_KEY_LENGTH ||
                wanted.length === 0 || wanted.length > MAX_TIMES_PER_SUBSCRIPTION ||
                !wanted.every((t) => typeof t === 'string' && /^(?:[0-6]@)?([01]\d|2[0-3]):[0-5]\d$/.test(t)) ||
                typeof tz !== 'string' || tz.length > 64 || !localParts(tz, new Date())
            ) {
                return json(400, { error: 'invalid subscription payload' });
            }
            const key = await endpointKey(endpoint);
            const scheduled = [...new Set(wanted)].sort();

            // Carry forward send marks for times that are still scheduled. Every
            // reminder edit re-registers the whole set, so clearing them here
            // would let a reminder that already fired today fire again on the
            // next tick inside its delivery window.
            const lastSent = {};
            const existingRaw = await env.SUBSCRIPTIONS.get(key);
            if (existingRaw) {
                try {
                    const prev = JSON.parse(existingRaw);
                    const prevSent = prev.lastSent
                        ?? (prev.lastSentDate ? { [prev.time]: prev.lastSentDate } : {});
                    for (const t of scheduled) {
                        if (typeof prevSent[t] === 'string') lastSent[t] = prevSent[t];
                    }
                } catch {
                    // Corrupt record — start with a clean slate.
                }
            }

            // Only the fields a push needs: anything else in the body is
            // the client's to send, not ours to store.
            const record = {
                subscription: { endpoint, keys: { p256dh, auth } },
                tz, times: scheduled, lastSent,
            };
            // Registering the same thing again costs no write.
            if (JSON.stringify(record) !== existingRaw) await putRecord(env, key, record);
            // The count is the app's proof that this Worker understands
            // `times` — an older one stores only `time` and omits this, which
            // is how the app knows to keep its in-app fallback running.
            return json(201, { ok: true, times: scheduled.length });
        }

        if (request.method === 'DELETE') {
            const { endpoint } = body ?? {};
            if (typeof endpoint !== 'string') return json(400, { error: 'endpoint required' });
            await env.SUBSCRIPTIONS.delete(await endpointKey(endpoint));
            return json(200, { ok: true });
        }

        return json(405, { error: 'method not allowed' });
    },

    // Each tick lists the keys with their schedule in metadata and reads in
    // full only the records with a reminder due right now.
    async scheduled(_event, env, ctx) {
        ctx.waitUntil((async () => {
            const now = new Date();
            let cursor;
            do {
                const page = await env.SUBSCRIPTIONS.list({ cursor });
                cursor = page.list_complete ? undefined : page.cursor;
                for (const { name: key, metadata } of page.keys) {
                    // One bad record must not cost everyone listed after it
                    // their reminder.
                    try {
                        await deliver(env, key, metadata, now);
                    } catch (error) {
                        console.error(`Reminder delivery failed for ${key}:`, error);
                    }
                }
            } while (cursor);
        })());
    },
};
