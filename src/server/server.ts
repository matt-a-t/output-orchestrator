// The board's core served on a Unix socket (see protocol.ts) for `oo server`: a thin transport on the hub (hub.ts).

import { chmodSync, existsSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { BoardCore } from '../core/core.js';
import { ensurePrivateDir, PRIVATE_FILE } from '../state.js';
import { startHub, type Hub } from './hub.js';
import { buildId, onMessages, socketFile, type ClientMessage } from './protocol.js';

export type BoardServer = {
	/** Where it listens. */
	file: string;
	/** What serves its clients, for another transport to attach its own to. */
	hub: Hub;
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
	ensurePrivateDir(core.dir);
	if (existsSync(file)) {
		if (await listening(file)) throw new Error(`An oo server is already listening on ${file}`);
		rmSync(file, { force: true });
	}
	const hub = startHub(core, { build, onShutdown });
	const server = createServer(socket => {
		const client = hub.attach({
			send: line => {
				if (!socket.destroyed && socket.writable) socket.write(`${line}\n`);
			},
			close: () => socket.destroy(),
		});
		socket.on('close', client.drop);
		socket.on('error', client.drop);
		onMessages<ClientMessage>(socket, client.receive);
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', err => {
			hub.close();
			reject(err);
		});
		server.listen(file, () => {
			server.removeAllListeners('error');
			resolve();
		});
	});
	chmodSync(file, PRIVATE_FILE);
	return {
		file,
		hub,
		close: () =>
			new Promise(resolve => {
				hub.close();
				server.close(() => {
					rmSync(file, { force: true });
					resolve();
				});
			}),
	};
}
