// A client of the board's server (see server.ts): `oo thread`, which only sends requests, and clients that
// subscribe to the board, which keep a copy of its snapshot up to date.

import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import type { Snapshot } from '../core/core.js';
import { CLOSED_BEFORE_ANSWERING, noAnswerWithin } from '../requests.js';
import { DATA_DIR } from '../state.js';
import type { YesNo } from './asker.js';
import type { CommandContext } from './commands.js';
import type { FormKind } from '../tmux.js';
import {
	applyPatch,
	fromWire,
	onMessages,
	send,
	socketFile,
	type Capability,
	type Progress,
	type Reply,
	type ServerMessage,
	type ServerRequest,
	type Signal,
	type Wait,
} from './protocol.js';

/**
 * What a request's caller does as it goes: shows its progress, asks the user its questions and has them fill in
 * its forms (none: declined), and shows its waits, sending back the user's signals during them.
 */
export type RequestHandlers = {
	onProgress?: (update: Progress) => void;
	/** Ask `question` (`no`: n does something too), resolving with the answer or null for declined. */
	onAsk?: (question: string, no: boolean) => Promise<YesNo>;
	/** Edit `text` in `form` in the request's popup (titled `title`), resolving with the edited text or null for closed. */
	onEdit?: (title: string, form: FormKind, text: string) => Promise<string | null>;
	/** Show a wait in the request's popup, or (null) close it; `signal` sends q, s or a back. */
	onWait?: (wait: Wait | null, signal: (signal: Signal) => void) => void;
};

export class ServerConnection {
	/** The server's build and pid, from its hello. */
	hello: { build: string; pid: number } | undefined;
	#snapshot: Snapshot | undefined;
	readonly #listeners = new Set<() => void>();
	readonly #sayListeners = new Set<(message: string) => void>();
	readonly #waiting = new Map<string, { resolve: (reply: Reply) => void } & RequestHandlers>();
	readonly #closeListeners = new Set<() => void>();
	#closed = false;

	constructor(private readonly socket: Socket) {
		onMessages<ServerMessage>(socket, message => this.#receive(message));
		const closed = () => {
			if (this.#closed) return;
			this.#closed = true;
			for (const [id, { resolve }] of this.#waiting) resolve({ id, ok: false, message: CLOSED_BEFORE_ANSWERING });
			this.#waiting.clear();
			for (const listener of this.#closeListeners) listener();
		};
		socket.on('close', closed);
		socket.on('error', closed);
	}

	get closed(): boolean {
		return this.#closed;
	}

	/** Tell the server what this client can show its user (see Capability), for the requests it sends after. */
	declare(can: Capability[]): void {
		send(this.socket, { type: 'hello', can });
	}

	/**
	 * Send `request` and wait for its reply, giving up after `timeoutMs` (none: wait as long as it takes). A command
	 * goes with `context`, says how it's going to `onProgress` meanwhile, and asks its questions with `onAsk`.
	 */
	request(
		request: ServerRequest,
		{ timeoutMs = 30_000, context, onProgress, onAsk, onEdit, onWait }: { timeoutMs?: number | null; context?: CommandContext } & RequestHandlers = {},
	): Promise<Reply> {
		const id = randomUUID();
		if (this.#closed) return Promise.resolve({ id, ok: false, message: CLOSED_BEFORE_ANSWERING });
		return new Promise(resolve => {
			const timer =
				timeoutMs === null
					? undefined
					: setTimeout(() => {
							this.#waiting.delete(id);
							resolve({ id, ok: false, message: noAnswerWithin(timeoutMs) });
						}, timeoutMs);
			this.#waiting.set(id, {
				resolve: reply => {
					clearTimeout(timer);
					resolve(reply);
				},
				onProgress,
				onAsk,
				onEdit,
				onWait,
			});
			send(this.socket, { type: 'request', id, request, ...(context && { context }) });
		});
	}

	/**
	 * Ask for the board's snapshot and its changes, saying what this client can show its user (see declare);
	 * resolves once the first snapshot has come.
	 */
	subscribe({ can = [] }: { can?: Capability[] } = {}): Promise<Snapshot> {
		if (this.#snapshot) return Promise.resolve(this.#snapshot);
		return new Promise((resolve, reject) => {
			const stop = this.onChange(() => {
				stop();
				stopClose();
				resolve(this.#snapshot!);
			});
			const stopClose = this.onClose(() => reject(new Error('The board closed before sending its snapshot')));
			if (can.length) this.declare(can);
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
			case 'ask':
			case 'input': {
				const { id, askId } = message;
				const waiting = this.#waiting.get(id);
				const asked =
					message.type === 'ask'
						? waiting?.onAsk?.(message.question, message.no)
						: waiting?.onEdit?.(message.title, message.form, message.text);
				void (asked ?? Promise.resolve(null)).catch(() => null).then(answer => send(this.socket, { type: 'answer', id, askId, answer }));
				return;
			}
			case 'wait': {
				const { id } = message;
				this.#waiting.get(id)?.onWait?.(message.wait, signal => send(this.socket, { type: 'signal', id, ...signal }));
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
 * be reached, e.g. from a thread's container). `file` is its socket, if not where this build's servers listen.
 */
export function connectServer(dir = DATA_DIR, { timeoutMs = 2000, file = socketFile(dir) } = {}): Promise<ServerConnection | null> {
	return new Promise(resolve => {
		const socket = connect(file);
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
