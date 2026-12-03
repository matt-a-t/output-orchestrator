// The forms a command fills in over its request's channel (the server's `input`), drawn by the page: their text in
// and out is formText.ts's, the same as the terminal's forms read and write.

import { useState } from 'preact/hooks';
import { commitFormReply, readCommitFormText } from '../formText.js';
import type { FormKind } from '../tmux.js';
import type { Editing } from './app.js';

/** The forms the page can draw; the server's others are closed (answered null), which cancels what asked. */
export const FORMS: readonly FormKind[] = ['commit'];

export function EditSheet({ editing }: { editing: Editing }) {
	switch (editing.form) {
		case 'commit':
			return <CommitSheet editing={editing} />;
		default:
			return null;
	}
}

/** The commit form: the message claude drafted (or saved) to edit, and comments for claude, which it's told with the go-ahead. */
function CommitSheet({ editing }: { editing: Editing }) {
	const initial = readCommitFormText(editing.text);
	const [message, setMessage] = useState(initial.message);
	const [notes, setNotes] = useState('');
	const submit = (e: Event) => {
		e.preventDefault();
		if (message.trim()) editing.answer(commitFormReply({ message, notes }));
	};
	return (
		<div class="sheet-back" role="dialog" aria-modal="true" aria-label="Commit">
			<form class="sheet form" onSubmit={submit}>
				<p class="sheet-title">{editing.title.trim() || 'commit'}</p>
				{initial.note && <p class="note">{initial.note}</p>}
				<label for="commit-message">Commit message</label>
				<input id="commit-message" value={message} onInput={e => setMessage((e.target as HTMLInputElement).value)} autocomplete="off" />
				<label for="commit-notes">Comments for claude (optional)</label>
				<textarea id="commit-notes" rows={3} value={notes} onInput={e => setNotes((e.target as HTMLTextAreaElement).value)} />
				<div class="buttons">
					<button class="primary" type="submit" disabled={!message.trim()}>
						Commit
					</button>
					<button class="quiet" type="button" onClick={() => editing.answer(null)}>
						Cancel
					</button>
				</div>
			</form>
		</div>
	);
}
