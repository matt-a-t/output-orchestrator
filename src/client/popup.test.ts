import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Signal } from '../server/protocol.js';
import { CLOSED, type ProgressPopup } from '../tmux.js';
import { requestPopup } from './popup.js';

/** A ProgressPopup that records what it's shown; q is `quit()` during a cancellable. */
function fakePopup() {
	const shown: string[] = [];
	let quit: () => void = () => {};
	let closeIt: (closed: typeof CLOSED) => void = () => {};
	const popup = {
		status: (text: string) => void shown.push(`status ${text}`),
		cancellable: (text: string, fn: () => Promise<unknown>) => {
			shown.push(`wait ${text}`);
			return Promise.race([fn(), new Promise(resolve => (quit = () => resolve(CLOSED)))]);
		},
		accepted: () => false,
		edit: async (text: string, form: string) => (shown.push(`${form} ${text}`), `${text}!`),
		closed: new Promise<typeof CLOSED>(resolve => (closeIt = resolve)),
		close: async () => void (shown.push('closed'), closeIt(CLOSED)),
	} as unknown as ProgressPopup;
	return { popup, shown, quit: () => quit() };
}

test("a command's popup opens at its first wait, shows its forms, sends q back, and closes when told", async () => {
	const fake = fakePopup();
	const titles: string[] = [];
	const popup = requestPopup(title => (titles.push(title), fake.popup));
	const signals: Signal[] = [];
	const signal = (s: Signal) => signals.push(s);

	popup.onWait({ title: ' commit ', text: 'claude is writing', cancel: true, accept: true }, signal);
	// The server moved on to the form: the wait ends without a signal.
	assert.equal(await popup.onEdit(' commit ', 'commit', 'msg'), 'msg!');
	popup.onWait({ title: ' commit ', text: 'claude is writing again', cancel: true }, signal);
	fake.quit();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(signals, [{ action: 'cancel' }]);
	popup.onWait(null, signal);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(titles, [' commit ']);
	assert.deepEqual(fake.shown, ['wait claude is writing', 'commit msg', 'wait claude is writing again', 'closed']);
});
