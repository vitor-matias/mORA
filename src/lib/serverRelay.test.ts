// What the publisher scripts share (server/relay.js).
import { expect, it } from 'vitest';
// @ts-expect-error no types for ws in the app project
import WebSocket, { WebSocketServer } from 'ws';
// @ts-expect-error plain JS server module, no types
import { sendTo } from '../../server/relay.js';

it.each([
    ['accepts', (id: string) => ['OK', id, true, ''], true],
    ['refuses', (id: string) => ['OK', id, false, 'blocked:'], false],
    ['answers about another event', () => ['OK', 'other', true, ''], false],
])('reports a relay that %s', async (_, answer, expected) => {
    const server = new WebSocketServer({ port: 0 });
    server.on('connection', (socket: { on: (e: string, f: (raw: object) => void) => void; send: (s: string) => void }) =>
        socket.on('message', (raw) => socket.send(JSON.stringify(answer(JSON.parse(String(raw))[1].id)))));
    try {
        expect(await sendTo(WebSocket, `ws://127.0.0.1:${server.address().port}`, { id: 'e1' }, 300)).toBe(expected);
    } finally {
        server.close();
    }
});
