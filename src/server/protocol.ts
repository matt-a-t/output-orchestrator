// The server's Unix socket (see wire.ts for what's said on it): where it is, which build is serving, and one JSON
// message per line, each way.

import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import { DATA_DIR, privateDir } from '../state.js';
import type { ClientMessage, ServerMessage } from './wire.js';

export * from './wire.js';

/** Where the server listens. */
export const socketFile = (dir = DATA_DIR) => join(privateDir(dir), 'oo.sock');
/** Where servers listened before the private dir, for stopping one still running from then. */
export const oldSocketFile = (dir = DATA_DIR) => join(dir, 'oo.sock');

/** Which build of oo this is, so a client can tell a server started before the last rebuild: when its entry script was written. */
export function buildId(script = process.argv[1]): string {
	try {
		return String(Math.round(statSync(script!).mtimeMs));
	} catch {
		return '';
	}
}

/** Send one message on the socket, if it's still open. */
export function send(socket: Socket, message: ClientMessage | ServerMessage): void {
	if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(message)}\n`);
}

/** Call `onMessage` with each line the socket receives, parsed; a line that isn't JSON is skipped. */
export function onMessages<T>(socket: Socket, onMessage: (message: T) => void): void {
	let buffered = '';
	socket.setEncoding('utf8');
	socket.on('data', (chunk: string) => {
		buffered += chunk;
		let end: number;
		while ((end = buffered.indexOf('\n')) !== -1) {
			const line = buffered.slice(0, end);
			buffered = buffered.slice(end + 1);
			if (!line.trim()) continue;
			let message: T;
			try {
				message = JSON.parse(line) as T;
			} catch {
				continue;
			}
			onMessage(message);
		}
	});
}
