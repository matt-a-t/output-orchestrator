// A client of the board's server (see server.ts): `oo thread`, which only sends requests, and clients that
// subscribe to the board, which keep a copy of its snapshot up to date.

import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import type { Snapshot } from '../core/core.js';
import { DATA_DIR } from '../state.js';
import type { Command, CommandContext, Needs } from './commands.js';
import { applyPatch, fromWire, onMessages, send, socketFile, type Reply, type ServerMessage, type ServerRequest } from './protocol.js';

/** How a command is going: its busy line (null once it's done) or a message. */
export type Progress = { busy?: string | null; message?: string };

export class ServerConnection {
	/** The server's build and pid, from its hello. */
	hello: { build: string; pid: number } | undefined;
	#snapshot: Snapshot | undefined;
	readonly #listeners = new Set<() => void>();
	readonly #sayListeners = new Set<(message: string) => void>();
	readonly #waiting = new Map<string, { resolve: (reply: Reply) => void; onProgress?: (update: Progress) => void }>();
	readonly #closeListeners = new Set<() => void>();
	#closed = false;

	constructor(private readonly socket: Socket) {
		onMessages<ServerMessage>(socket, message => this.#receive(message));
		const closed = () => {
			if (this.#closed) return;
			this.#closed = true;
			for (const [id, { resolve }] of this.#waiting) resolve({ id, ok: false, message: 'The board closed before answering' });
			this.#waiting.clear();
			for (const listener of this.#closeListeners) listener();
		};
		socket.on('close', closed);
		socket.on('error', closed);
	}

	get closed(): boolean {
		return this.#closed;
	}

	/**
	 * Send `request` and wait for its reply, giving up after `timeoutMs` (none: wait as long as it takes). A command
	 * goes with `context`, and says how it's going to `onProgress` meanwhile.
	 */
	request(
		request: ServerRequest,
		{ timeoutMs = 30_000, context, onProgress }: { timeoutMs?: number | null; context?: CommandContext; onProgress?: (update: Progress) => void } = {},
	): Promise<Reply> {
		const id = randomUUID();
		if (this.#closed) return Promise.resolve({ id, ok: false, message: 'The board closed before answering' });
		return new Promise(resolve => {
			const timer =
				timeoutMs === null
					? undefined
					: setTimeout(() => {
							this.#waiting.delete(id);
							// The board applies requests one at a time, so this one may be queued behind a slow pr, local or hook.
							resolve({ id, ok: false, message: `The board didn't answer within ${timeoutMs / 1000}s; it may be busy with another request and still apply this one` });
						}, timeoutMs);
			this.#waiting.set(id, {
				resolve: reply => {
					clearTimeout(timer);
					resolve(reply);
				},
				onProgress,
			});
			send(this.socket, { type: 'request', id, request, ...(context && { context }) });
		});
	}

	/**
	 * Run a command, asking (`ask`) each question it stops at and sending it again with the answer, until it's done
	 * or a question goes unanswered (null: cancelled).
	 */
	async command(
		command: Command,
		{ context = {}, ask, onProgress }: { context?: CommandContext; ask: (needs: Needs) => Promise<'y' | 'n' | null>; onProgress?: (update: Progress) => void },
	): Promise<Reply> {
		const answers = { ...context.answers };
		for (;;) {
			const reply = await this.request(command, { timeoutMs: null, context: { ...context, answers }, onProgress });
			if (!reply.needs) return reply;
			const answer = await ask(reply.needs);
			if (!answer) return { id: reply.id, ok: true, message: 'Cancelled' };
			answers[reply.needs.question] = answer;
		}
	}

	/** Ask for the board's snapshot and its changes; resolves once the first snapshot has come. */
	subscribe(): Promise<Snapshot> {
		if (this.#snapshot) return Promise.resolve(this.#snapshot);
		return new Promise((resolve, reject) => {
			const stop = this.onChange(() => {
				stop();
				stopClose();
				resolve(this.#snapshot!);
			});
			const stopClose = this.onClose(() => reject(new Error('The board closed before sending its snapshot')));
			send(this.socket, { type: 'subscribe' });
		});
	}

	/** The latest snapshot, once subscribed. */
	snapshot = (): Snapshot => {
		if (!this.#snapshot) throw new Error('Not subscribed to the board');
		return this.#snapshot;
	};

	/** Call `listener` after every change to the snapshot, until the returned function is called. */
	onChange = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	};

	/** Call `listener` with everything the core says, until the returned function is called. */
	onSay = (listener: (message: string) => void): (() => void) => {
		this.#sayListeners.add(listener);
		return () => void this.#sayListeners.delete(listener);
	};

	/** Call `listener` once the connection closes (the server stopped), until the returned function is called. */
	onClose = (listener: () => void): (() => void) => {
		this.#closeListeners.add(listener);
		return () => void this.#closeListeners.delete(listener);
	};

	close(): void {
		this.socket.destroy();
	}

	#receive(message: ServerMessage) {
		switch (message.type) {
			case 'hello':
				this.hello = { build: message.build, pid: message.pid };
				return;
			case 'snapshot':
				this.#snapshot = fromWire(message.snapshot);
				return this.#changed();
			case 'patch':
				if (!this.#snapshot) return;
				this.#snapshot = applyPatch(this.#snapshot, message.patch);
				return this.#changed();
			case 'say':
				for (const listener of this.#sayListeners) listener(message.message);
				return;
			case 'progress': {
				const { id, type: _, ...update } = message;
				this.#waiting.get(id)?.onProgress?.(update);
				return;
			}
			case 'reply': {
				const waiting = this.#waiting.get(message.id);
				this.#waiting.delete(message.id);
				waiting?.resolve(message.response);
			}
		}
	}

	#changed() {
		for (const listener of this.#listeners) listener();
	}
}

/**
 * Connect to the server in `dir`, once it has said hello; null if none is listening there (or the socket can't
 * be reached, e.g. from a thread's container).
 */
export function connectServer(dir = DATA_DIR, { timeoutMs = 2000 } = {}): Promise<ServerConnection | null> {
	return new Promise(resolve => {
		const socket = connect(socketFile(dir));
		const fail = () => {
			clearTimeout(timer);
			socket.destroy();
			resolve(null);
		};
		const timer = setTimeout(fail, timeoutMs);
		socket.once('error', fail);
		socket.once('connect', () => {
			const connection = new ServerConnection(socket);
			socket.off('error', fail);
			// The hello is the first thing the server sends.
			socket.once('data', () => {
				clearTimeout(timer);
				resolve(connection);
			});
		});
	});
}
