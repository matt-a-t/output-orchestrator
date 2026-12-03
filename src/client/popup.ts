// A command's popup on the client (see remotePopup on the server): a tmux progressPopup opened at the command's
// first wait or form, showing each wait and form the server sends, sending back q, s and a during a wait, and
// closed when the server says so or the command is answered.

import { formEditor } from '../popupForms.js';
import type { Signal, Wait } from '../server/protocol.js';
import { CLOSED, progressPopup, SKIPPED, type FormKind, type ProgressPopup } from '../tmux.js';

export type RequestPopup = {
	onWait: (wait: Wait | null, signal: (signal: Signal) => void) => void;
	onEdit: (title: string, form: FormKind, text: string) => Promise<string | null>;
	close: () => Promise<void>;
};

export function requestPopup(open: (title: string) => ProgressPopup = title => progressPopup(title, formEditor)): RequestPopup {
	let popup: ProgressPopup | undefined;
	// Ends the wait shown, once the server has moved on from it.
	let release: (() => void) | undefined;
	const settle = () => {
		release?.();
		release = undefined;
	};
	const get = (title: string) => {
		if (popup) return popup;
		const opened = open(title);
		popup = opened;
		// Quit by the user: the next wait or form opens another.
		void opened.closed.then(() => {
			if (popup === opened) popup = undefined;
		});
		return opened;
	};
	const close = async () => {
		settle();
		const closing = popup;
		popup = undefined;
		await closing?.close();
	};
	return {
		onWait(wait, signal) {
			settle();
			if (!wait) return void close();
			const shown = get(wait.title);
			if (!wait.cancel) return shown.status(wait.text);
			const step = new Promise<void>(resolve => (release = resolve));
			// a toggles a file the popup's script keeps: its changes go to the server, which asks for it when the step ends.
			let accepted = false;
			const timer = setInterval(() => {
				const now = shown.accepted();
				if (now !== accepted) signal({ action: 'accept', on: (accepted = now) });
			}, 150);
			const accept = !!wait.accept;
			const waiting = wait.skip ? shown.cancellable(wait.text, () => step, { accept, skip: wait.skip }) : shown.cancellable(wait.text, () => step, { accept });
			void waiting.then(result => {
				clearInterval(timer);
				if (result === CLOSED) signal({ action: 'cancel' });
				else if (result === SKIPPED) signal({ action: 'skip' });
			});
		},
		async onEdit(title, form, text) {
			settle();
			const edited = await get(title).edit(text, form);
			return edited === CLOSED ? null : edited;
		},
		close,
	};
}
