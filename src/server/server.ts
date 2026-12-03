// The board's core served on a Unix socket (see protocol.ts), for `oo server` and, until it's a client
// itself, the terminal board.

import { chmodSync, existsSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import type { BoardCore } from '../core/core.js';
import { errorMessage } from '../errors.js';
import { PRIVATE_FILE } from '../state.js';
import { buildId, diffSnapshot, onMessages, send, socketFile, toWire, type ClientMessage, type ServerRequest } from './protocol.js';
import { isKnownOp, unknownOp, type Response } from '../requests.js';

export type BoardServer = {
	/** Where it listens. */
	file: string;
	/** Stop listening and drop every client. */
	close: () => Promise<void>;
};

/** Whether something is listening on `file`: false for no file, or one left by a server that died. */
export function listening(file: string): Promise<boolean> {
	return new Promise(resolve => {
		const socket = connect(file);
		socket.once('connect', () => {
			socket.destroy();
			resolve(true);
		});
		socket.once('error', () => resolve(false));
	});
}

/**
 * Serve `core` on its data directory's socket until `close`. Fails if another server is listening there.
 * `onShutdown` is what a client's `shutdown` request does, once it has been answered.
 */
export async function startServer(
	core: BoardCore,
	{ build = buildId(), onShutdown }: { build?: string; onShutdown?: () => void } = {},
): Promise<BoardServer> {
	const file = socketFile(core.dir);
	if (existsSync(file)) {
		if (await listening(file)) throw new Error(`An oo server is already listening on ${file}`);
		rmSync(file, { force: true });
	}
	const clients = new Set<Socket>();
	const server = createServer(socket => {
		clients.add(socket);
		const stops: (() => void)[] = [];
		const drop = () => {
			clients.delete(socket);
			for (const stop of stops.splice(0)) stop();
		};
		socket.on('close', drop);
		socket.on('error', drop);
		send(socket, { type: 'hello', build, pid: process.pid });
		onMessages<ClientMessage>(socket, message => {
			if (message.type === 'subscribe') {
				if (stops.length) return;
				let last = core.snapshot();
				send(socket, { type: 'snapshot', snapshot: toWire(last) });
				// A run of changes in one tick goes as one patch.
				let queued = false;
				stops.push(
					core.subscribe(() => {
						if (queued) return;
						queued = true;
						setImmediate(() => {
							queued = false;
							const next = core.snapshot();
							const patch = diffSnapshot(last, next);
							last = next;
							if (patch) send(socket, { type: 'patch', patch });
						});
					}),
					core.onSay(text => send(socket, { type: 'say', message: text })),
				);
				return;
			}
			if (message.type === 'request') {
				void answer(core, message.request, message.id).then(response => {
					send(socket, { type: 'reply', id: message.id, response });
					if (message.request.op === 'shutdown') onShutdown?.();
				});
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(file, () => {
			server.off('error', reject);
			resolve();
		});
	});
	chmodSync(file, PRIVATE_FILE);
	return {
		file,
		close: () =>
			new Promise(resolve => {
				for (const socket of clients) socket.destroy();
				server.close(() => {
					rmSync(file, { force: true });
					resolve();
				});
			}),
	};
}

async function answer(core: BoardCore, request: ServerRequest, id: string): Promise<Response> {
	if (request.op === 'shutdown') return { id, ok: true, message: 'Stopping the oo server' };
	if (!isKnownOp(request.op)) return { id, ok: false, message: unknownOp(request.op) };
	try {
		return await core.request({ ...request, id });
	} catch (err) {
		return { id, ok: false, message: errorMessage(err) };
	}
}
