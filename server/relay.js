// What the three publisher scripts share: the signing key and sending an event.
//
// `nip19` and `WebSocket` are passed in, not imported: each script installs its
// own node_modules, and an import from this folder would find neither.

/** The publisher identity. One key signs everything the app reads back. */
export function loadSecretKey(nip19) {
    const nsec = process.env.PALAVRA_NSEC;
    if (!nsec) {
        console.error('PALAVRA_NSEC is not set. Run `npm run keygen` in server/palavra and set it.');
        process.exit(1);
    }
    let decoded;
    try {
        decoded = nip19.decode(nsec);
    } catch {
        // nip19.decode throws on anything that isn't valid bech32, and a typo
        // in an env file or a secret is the likeliest way to get here.
        console.error('PALAVRA_NSEC is not a valid nsec. Run `npm run keygen` in server/palavra.');
        process.exit(1);
    }
    if (decoded.type !== 'nsec') {
        console.error('PALAVRA_NSEC is not an nsec.');
        process.exit(1);
    }
    return decoded.data;
}

/** Whether the relay at `url` accepted the event. Never rejects: silence is a no. */
export function sendTo(WebSocket, url, event, timeoutMs) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { socket.close(); } catch { /* already closing */ }
            resolve(ok);
        };
        const socket = new WebSocket(url);
        const timer = setTimeout(() => finish(false), timeoutMs);
        socket.on('open', () => socket.send(JSON.stringify(['EVENT', event])));
        socket.on('message', (raw) => {
            try {
                const msg = JSON.parse(raw.toString());
                if (msg[0] === 'OK' && msg[1] === event.id) finish(msg[2] === true);
            } catch { /* not for us */ }
        });
        socket.on('error', () => finish(false));
        socket.on('close', () => finish(false));
    });
}
