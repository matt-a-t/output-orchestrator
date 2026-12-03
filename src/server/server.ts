// The board's core served on a Unix socket (see protocol.ts), for `oo server` and, until it's a client
// itself, the terminal board.

import { chmodSync, existsSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import type { BoardCore } from '../core/core.js';
import { errorMessage } from '../errors.js';
import { PRIVATE_FILE } from '../state.js';
import { isKnownOp, unknownOp } from '../requests.js';
import { Asker } from './asker.js';
import { isCommand, performCommand, type Command, type CommandContext } from './commands.js';
import { buildId, diffSnapshot, onMessages, send, socketFile, toWire, type Capability, type ClientMessage, type Progress, type Reply, type ServerMessage, type ServerRequest } from './protocol.js';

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
	// The clients that subscribed: each change is diffed and serialized once, and the same line goes to them all.
	const subscribers = new Set<Socket>();
	const broadcast = (message: ServerMessage) => {
		if (!subscribers.size) return;
		const line = `${JSON.stringify(message)}\n`;
		for (const socket of subscribers) if (!socket.destroyed && socket.writable) socket.write(line);
	};
	let last = core.snapshot();
	// A run of changes in one tick goes as one patch.
	let queued = false;
	const flush = () => {
		if (!queued) return;
		queued = false;
		const next = core.snapshot();
		const patch = diffSnapshot(last, next);
		last = next;
		if (patch) broadcast({ type: 'patch', patch });
	};
	const unsubscribe = core.subscribe(() => {
		if (queued) return;
		queued = true;
		setImmediate(flush);
	});
	const unsay = core.onSay(text => broadcast({ type: 'say', message: text }));
	const server = createServer(socket => {
		clients.add(socket);
		// What it can show (its hello), and its requests' channels for their questions, by request id.
		let can: Capability[] = [];
		const askers = new Map<string, Asker>();
		const drop = () => {
			clients.delete(socket);
			subscribers.delete(socket);
			// Its questions are declined, so the commands asking them finish.
			for (const asker of askers.values()) asker.close();
			askers.clear();
		};
		socket.on('close', drop);
		socket.on('error', drop);
		send(socket, { type: 'hello', build, pid: process.pid });
		onMessages<ClientMessage>(socket, message => {
			if (message.type === 'hello') {
				can = Array.isArray(message.can) ? message.can : [];
				return;
			}
			if (message.type === 'answer') return askers.get(message.id)?.answer(message.askId, message.answer);
			if (message.type === 'signal') {
				const { type: _, id, ...signal } = message;
				return askers.get(id)?.signal(signal);
			}
			if (message.type === 'subscribe') {
				if (subscribers.has(socket)) return;
				// The snapshot as it is now: a patch still queued from before it applies to it all the same.
				send(socket, { type: 'snapshot', snapshot: toWire(core.snapshot()) });
				subscribers.add(socket);
				return;
			}
			if (message.type === 'request') {
				const progress = (update: Progress) => send(socket, { type: 'progress', id: message.id, ...update });
				const asker = new Asker(message.id, reply => send(socket, reply), () => can);
				if (socket.destroyed) asker.close();
				else askers.set(message.id, asker);
				void answer(core, message.request, message.id, message.context ?? {}, progress, asker).then(response => {
					asker.close();
					askers.delete(message.id);
					// What the request changed reaches the client before its reply does.
					flush();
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
				unsubscribe();
				unsay();
				for (const socket of clients) socket.destroy();
				server.close(() => {
					rmSync(file, { force: true });
					resolve();
				});
			}),
	};
}

async function answer(
	core: BoardCore,
	request: ServerRequest,
	id: string,
	context: CommandContext,
	progress: (update: Progress) => void,
	asker: Asker,
): Promise<Reply> {
	if (request.op === 'shutdown') return { id, ok: true, message: 'Stopping the oo server' };
	try {
		if (isCommand(request)) return { id, ...(await performCommand(core, request, context, progress, asker)) };
		if (!isKnownOp(request.op)) return { id, ok: false, message: unknownOp(request.op) };
		return await core.request({ ...(request as Exclude<ServerRequest, Command | { op: 'shutdown' }>), id });
	} catch (err) {
		return { id, ok: false, message: errorMessage(err) };
	}
}
