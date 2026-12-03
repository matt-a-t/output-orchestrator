// The page's side of a request's live channel (connection.ts's ChannelUi): its questions, forms and waits kept as
// state the sheets draw, one at a time, in the order they came.

import type { YesNo } from '../server/asker.js';
import type { Signal, Wait } from '../server/wire.js';
import type { FormKind } from '../tmux.js';
import type { ChannelUi } from './connection.js';

export type Asking = { id: number; question: string; no: boolean; answer: (answer: YesNo) => void };
export type Waiting = { wait: Wait; signal: (signal: Signal) => void; accept: boolean };
/** A form to fill in (see formText.ts for its text in and out); answered with null when closed. */
export type Editing = { id: number; title: string; form: FormKind; text: string; answer: (text: string | null) => void };

/** The page's ChannelUi, as state a component can draw: what's being asked, and what's being waited on. */
export function createChannel() {
	let asking: Asking[] = [];
	let editing: Editing[] = [];
	let waiting: Waiting | null = null;
	let lastId = 0;
	const listeners = new Set<() => void>();
	const changed = () => listeners.forEach(l => l());
	/** Queue a question or form until it's answered: one at a time on screen, in the order they came. */
	const enqueue = <A, E extends { id: number; answer: (answer: A) => void }>(get: () => E[], set: (list: E[]) => void, fields: Omit<E, 'answer' | 'id'>) =>
		new Promise<A>(resolve => {
			const entry = {
				...fields,
				// Keys its sheet, so the next form of the same kind starts afresh rather than with this one's fields.
				id: ++lastId,
				answer: (answer: A) => {
					set(get().filter(e => e !== entry));
					changed();
					resolve(answer);
				},
			} as E;
			set([...get(), entry]);
			changed();
		});
	const ui: ChannelUi = {
		can: ['ask', 'edit'],
		ask: (question, no) =>
			enqueue<YesNo, Asking>(
				() => asking,
				list => (asking = list),
				{ question, no },
			),
		edit: (title, form, text) =>
			enqueue<string | null, Editing>(
				() => editing,
				list => (editing = list),
				{ title, form, text },
			),
		wait: (wait, signal) => {
			waiting = wait ? { wait, signal, accept: false } : null;
			changed();
		},
		reset: () => {
			for (const entry of asking) entry.answer(null);
			for (const entry of editing) entry.answer(null);
			waiting = null;
			changed();
		},
	};
	return {
		ui,
		state: () => ({ asking: asking[0], editing: editing[0], waiting }),
		toggleAccept: () => {
			if (!waiting) return;
			waiting = { ...waiting, accept: !waiting.accept };
			waiting.signal({ action: 'accept', on: waiting.accept });
			changed();
		},
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
	};
}

export type Channel = ReturnType<typeof createChannel>;
