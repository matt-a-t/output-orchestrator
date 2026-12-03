// What the server does for each client, whatever carries its messages (the Unix socket in server.ts, a WebSocket in
// web.ts): hello on attaching, the snapshot and then patches once it subscribes, what the core says, and an answer to
// each request, with the request's questions, forms and waits over its live channel (asker.ts).

import type { BoardCore } from '../core/core.js';
import { errorMessage } from '../errors.js';
import { Asker } from './asker.js';
import { performOp, type CommandContext } from './commands.js';
import { diffSnapshot, toWire, type Capability, type ClientMessage, type Progress, type Reply, type ServerMessage, type ServerRequest } from './wire.js';

/** One client as its transport sees it: send it a message, serialized, or hang up on it. */
export type Peer = {
	send: (line: string) => void;
	close: () => void;
};

/** A client attached to the hub: hand it what the client sent, and drop it once its transport has gone. */
export type Attached = {
	receive: (message: ClientMessage) => void;
	drop: () => void;
};

export type Hub = {
	attach: (peer: Peer) => Attached;
	/** Stop following the core and hang up on every client. */
	close: () => void;
};

/** `onShutdown` is what a client's `shutdown` request does, once it has been answered. */
export function startHub(core: BoardCore, { build, onShutdown }: { build: string; onShutdown?: () => void }): Hub {
	const peers = new Set<Peer>();
	// The clients that subscribed: each change is diffed and serialized once, and the same line goes to them all.
	const subscribers = new Set<Peer>();
	const broadcast = (message: ServerMessage) => {
		if (!subscribers.size) return;
		const line = JSON.stringify(message);
		for (const peer of subscribers) peer.send(line);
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

	return {
		attach(peer) {
			peers.add(peer);
			const send = (message: ServerMessage) => peer.send(JSON.stringify(message));
			// What it can show (its hello), and its requests' channels for their questions, by request id.
			let can: Capability[] = [];
			const askers = new Map<string, Asker>();
			let dropped = false;
			send({ type: 'hello', build, pid: process.pid });
			return {
				receive(message) {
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
						if (subscribers.has(peer)) return;
						// The snapshot as it is now: a patch still queued from before it applies to it all the same.
						send({ type: 'snapshot', snapshot: toWire(core.snapshot()) });
						subscribers.add(peer);
						return;
					}
					if (message.type === 'request') {
						// The WebSocket's messages are whatever a browser sent: one without its request is answered, not run.
						const { request } = message as { request?: { op?: unknown } };
						if (typeof request?.op !== 'string') return send({ type: 'reply', id: message.id, response: { id: message.id, ok: false, message: 'Malformed request' } });
						const progress = (update: Progress) => send({ type: 'progress', id: message.id, ...update });
						const asker = new Asker(message.id, send, () => can);
						if (dropped) asker.close();
						else askers.set(message.id, asker);
						void answer(core, message.request, message.id, message.context ?? {}, progress, asker).then(response => {
							asker.close();
							askers.delete(message.id);
							// What the request changed reaches the client before its reply does.
							flush();
							send({ type: 'reply', id: message.id, response });
							if (message.request.op === 'shutdown') onShutdown?.();
						});
					}
				},
				drop() {
					dropped = true;
					peers.delete(peer);
					subscribers.delete(peer);
					// Its questions are declined, so the commands asking them finish.
					for (const asker of askers.values()) asker.close();
					askers.clear();
				},
			};
		},
		close() {
			unsubscribe();
			unsay();
			for (const peer of peers) peer.close();
			peers.clear();
			subscribers.clear();
		},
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
	try {
		return await performOp(core, request, id, context, progress, asker);
	} catch (err) {
		return { id, ok: false, message: errorMessage(err) };
	}
}
