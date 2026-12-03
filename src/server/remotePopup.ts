// A ProgressPopup (tmux.ts) on the server, shown by the client that sent the command: its waits and forms go over
// the request's channel (Asker), and its steps run here, so popQuiz, writeCommit and the PR's draft run on the
// server unchanged. The client's q, s and a come back as signals.

import { CLOSED, SKIPPED, type FormKind, type ProgressPopup } from '../tmux.js';
import type { Asker } from './asker.js';

export function remotePopup(asker: Pick<Asker, 'edit' | 'wait' | 'onSignal'>, title: string): ProgressPopup {
	let accepted = false;
	let open = false;
	let closeIt: (closed: typeof CLOSED) => void = () => {};
	const closed = new Promise<typeof CLOSED>(resolve => (closeIt = resolve));
	// a, while claude writes a draft: take it as it is.
	const stopAccepting = asker.onSignal(signal => {
		if (signal.action === 'accept') accepted = signal.on;
	});
	const wait = (text: string, options: { cancel?: boolean; accept?: boolean; skip?: string } = {}) => {
		open = true;
		asker.wait({ title, text, ...options });
	};
	async function cancellable<T>(
		text: string,
		fn: (signal: AbortSignal) => Promise<T>,
		{ accept = true, skip }: { accept?: boolean; skip?: string } = {},
	): Promise<T | typeof CLOSED | typeof SKIPPED> {
		// q, or the client going (its Asker closing), cancels it as quitting the tmux popup does.
		wait(text, { cancel: true, accept, ...(skip && { skip }) });
		const abort = new AbortController();
		const work = fn(abort.signal);
		// It can still fail after being cancelled, when nothing's waiting on it.
		work.catch(() => {});
		let stop = () => {};
		const signalled = new Promise<typeof CLOSED | typeof SKIPPED>(resolve => {
			stop = asker.onSignal(signal => {
				if (signal.action === 'cancel') resolve(CLOSED);
				else if (signal.action === 'skip' && skip) resolve(SKIPPED);
			});
		});
		try {
			const result = await Promise.race([work, signalled]);
			if (result === CLOSED || result === SKIPPED) abort.abort();
			if (result === CLOSED) closeIt(CLOSED);
			return result;
		} finally {
			stop();
		}
	}
	return {
		status: text => wait(text),
		cancellable: cancellable as ProgressPopup['cancellable'],
		accepted: () => accepted,
		async edit(text: string, form: FormKind) {
			open = true;
			const edited = await asker.edit(title, form, text);
			if (edited === null) closeIt(CLOSED);
			return edited ?? CLOSED;
		},
		closed,
		async close() {
			stopAccepting();
			if (open) asker.wait(null);
			open = false;
			closeIt(CLOSED);
		},
	};
}
