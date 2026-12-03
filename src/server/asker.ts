// A request's live channel back to the client that sent it (see protocol.ts): the questions and forms its command
// asks, each waiting for the client's answer, its waits, and the client's signals during them. A client that
// can't show them (`oo thread`, which declares nothing), or one that goes away first, declines them.

import { randomUUID } from 'node:crypto';
import type { FormKind } from '../tmux.js';
import type { Capability, ServerMessage, Signal, Wait } from './protocol.js';

/** y or n to a question, or null for declined (Esc, or nobody there to answer). */
export type YesNo = 'y' | 'n' | null;

export class Asker {
	readonly #open = new Map<string, (answer: unknown) => void>();
	readonly #signalListeners = new Set<(signal: Signal) => void>();
	#closed = false;

	constructor(
		private readonly id: string,
		private readonly send: (message: ServerMessage) => void,
		private readonly can: () => readonly Capability[],
	) {}

	/** Ask `question` (`no`: n does something too), waiting until it's answered. */
	ask(question: string, no: boolean): Promise<YesNo> {
		return this.#put('ask', askId => ({ type: 'ask', id: this.id, askId, question, no }), answer => (answer === 'y' || answer === 'n' ? answer : null));
	}

	/** Have the client edit `text` in `form` (in a popup titled `title`), waiting for the edited text; null if it can't or closed it. */
	edit(title: string, form: FormKind, text: string): Promise<string | null> {
		return this.#put('edit', askId => ({ type: 'input', id: this.id, askId, kind: 'edit', title, form, text }), answer => (typeof answer === 'string' ? answer : null));
	}

	/** Show a slow step in the client's popup, or (null) close the popup; nothing for a client that can't show one. */
	wait(wait: Wait | null): void {
		if (this.shows) this.send({ type: 'wait', id: this.id, wait });
	}

	/** Whether the client can show the popup's waits and forms. */
	get shows(): boolean {
		return !this.#closed && this.can().includes('edit');
	}

	/** Call `listener` with the client's signals (see Signal), until the returned function is called. A client that goes cancels. */
	onSignal(listener: (signal: Signal) => void): () => void {
		this.#signalListeners.add(listener);
		return () => void this.#signalListeners.delete(listener);
	}

	/** A signal from the client. */
	signal(signal: Signal): void {
		for (const listener of [...this.#signalListeners]) listener(signal);
	}

	/** The client's answer to one of the questions. */
	answer(askId: string, answer: unknown): void {
		const resolve = this.#open.get(askId);
		this.#open.delete(askId);
		resolve?.(answer);
	}

	/** The client went, or the request is done: every question still open is declined, and any asked after. */
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		for (const resolve of this.#open.values()) resolve(null);
		this.#open.clear();
		this.signal({ action: 'cancel' });
	}

	#put<T>(needs: Capability, message: (askId: string) => ServerMessage, parse: (answer: unknown) => T | null): Promise<T | null> {
		if (this.#closed || !this.can().includes(needs)) return Promise.resolve(null);
		return new Promise(resolve => {
			const askId = randomUUID();
			this.#open.set(askId, answer => resolve(parse(answer)));
			this.send(message(askId));
		});
	}
}
