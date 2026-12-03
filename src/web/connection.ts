// The page's connection to `oo server` over its WebSocket (server/web.ts), speaking what wire.ts describes: the
// snapshot and its patches, what the core says, and requests with their progress and reply.
//
// A request's questions, forms and waits come over the same socket while it runs (the live channel, asker.ts).
// They all go to one ChannelUi, the page's sheets, so every request is asked the same way; this is the only place
// they're routed.

import type { Snapshot } from '../core/core.js';
import type { YesNo } from '../server/asker.js';
import type { CommandContext } from '../server/commands.js';
import type { FormKind } from '../tmux.js';
import { applyPatch, fromWire, type Capability, type ClientMessage, type Progress, type Reply, type ServerMessage, type ServerRequest, type Signal, type Wait } from '../server/wire.js';

/** How the page shows a request's questions, forms and waits (see RequestHandlers in server/client.ts). */
export type ChannelUi = {
	/** What the page can show: the server declines the rest without sending them. */
	can: Capability[];
	ask: (question: string, no: boolean) => Promise<YesNo>;
	edit: (title: string, form: FormKind, text: string) => Promise<string | null>;
	/** Show a wait, or (null) close it; `signal` sends cancel, skip or accept back. */
	wait: (wait: Wait | null, signal: (signal: Signal) => void) => void;
	/**
	 * The connection's gone: close every question, form and wait still open, answering them null. The server has
	 * declined them already (a request ends with the connection it came on), so nothing they'd send could reach it.
	 */
	reset: () => void;
};

export type ConnectionState = 'connecting' | 'open' | 'closed' | 'unauthorized';

const LOST = 'Lost the connection to oo before it answered';
const MIN_RETRY = 1000;
const MAX_RETRY = 30_000;

export class Connection {
	snapshot: Snapshot | undefined;
	state: ConnectionState = 'connecting';
	/** The server's build, from its first hello: a later one that differs means oo was rebuilt, so the page reloads. */
	build: string | undefined;
	#ws: WebSocket | undefined;
	#retry = MIN_RETRY;
	#timer: ReturnType<typeof setTimeout> | undefined;
	readonly #listeners = new Set<() => void>();
	readonly #sayListeners = new Set<(message: string) => void>();
	readonly #waiting = new Map<string, { resolve: (reply: Reply) => void; onProgress?: (update: Progress) => void }>();
	#next = 0;

	constructor(
		private readonly ui: ChannelUi,
		private readonly url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
	) {
		// A phone suspends the page's socket; coming back to it shouldn't wait out the backoff. (No document in tests.)
		globalThis.document?.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible' && this.state === 'closed') this.connect();
		});
	}

	connect(): void {
		clearTimeout(this.#timer);
		this.#ws?.close();
		this.#setState('connecting');
		const ws = new WebSocket(this.url);
		this.#ws = ws;
		let opened = false;
		ws.onopen = () => {
			opened = true;
			this.#retry = MIN_RETRY;
			this.#send({ type: 'hello', can: this.ui.can });
			this.#send({ type: 'subscribe' });
		};
		ws.onmessage = event => {
			let message: ServerMessage;
			try {
				message = JSON.parse(String(event.data)) as ServerMessage;
			} catch {
				return;
			}
			this.#receive(message);
		};
		ws.onclose = () => {
			if (this.#ws !== ws) return;
			this.#ws = undefined;
			this.#failWaiting();
			if (opened) return this.#retryLater();
			// Refused before it opened: signed out (the token was rotated), or oo isn't running.
			void fetch(new URL('/', this.url.replace(/^ws/, 'http')), { method: 'HEAD', cache: 'no-store' })
				.then(response => (response.status === 401 ? this.#setState('unauthorized') : this.#retryLater()))
				.catch(() => this.#retryLater());
		};
	}

	/** Hang up, and don't reconnect. */
	close(): void {
		clearTimeout(this.#timer);
		const ws = this.#ws;
		this.#ws = undefined;
		ws?.close();
		this.#failWaiting();
		this.#setState('closed');
	}

	/** Send `request` and wait for its reply; its questions go to the ChannelUi, its progress to `onProgress`. */
	request(request: ServerRequest, { context, onProgress }: { context?: CommandContext; onProgress?: (update: Progress) => void } = {}): Promise<Reply> {
		const id = `w${Date.now().toString(36)}-${++this.#next}`;
		if (this.state !== 'open') return Promise.resolve({ id, ok: false, message: 'Not connected to oo' });
		return new Promise(resolve => {
			this.#waiting.set(id, { resolve, onProgress });
			this.#send({ type: 'request', id, request, ...(context && { context }) });
		});
	}

	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	}

	onSay(listener: (message: string) => void): () => void {
		this.#sayListeners.add(listener);
		return () => void this.#sayListeners.delete(listener);
	}

	/** The requests still waiting can't be answered now: they get LOST, and what they're asking is closed. */
	#failWaiting() {
		for (const [id, { resolve }] of this.#waiting) resolve({ id, ok: false, message: LOST });
		this.#waiting.clear();
		this.ui.reset();
	}

	#retryLater() {
		this.#setState('closed');
		this.#timer = setTimeout(() => this.connect(), this.#retry);
		this.#retry = Math.min(this.#retry * 2, MAX_RETRY);
	}

	#send(message: ClientMessage) {
		if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
	}

	#setState(state: ConnectionState) {
		this.state = state;
		this.#changed();
	}

	#changed() {
		for (const listener of this.#listeners) listener();
	}

	#receive(message: ServerMessage) {
		switch (message.type) {
			case 'hello':
				if (this.build !== undefined && this.build !== message.build) return location.reload();
				this.build = message.build;
				return;
			case 'snapshot':
				this.snapshot = fromWire(message.snapshot);
				this.state = 'open';
				return this.#changed();
			case 'patch':
				if (!this.snapshot) return;
				this.snapshot = applyPatch(this.snapshot, message.patch);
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
				const asked = message.type === 'ask' ? this.ui.ask(message.question, message.no) : this.ui.edit(message.title, message.form, message.text);
				void asked.catch(() => null).then(answer => this.#send({ type: 'answer', id, askId, answer }));
				return;
			}
			case 'wait': {
				const { id } = message;
				this.ui.wait(message.wait, signal => this.#send({ type: 'signal', id, ...signal }));
				return;
			}
			case 'reply': {
				const waiting = this.#waiting.get(message.id);
				this.#waiting.delete(message.id);
				waiting?.resolve(message.response);
				return;
			}
		}
	}
}
