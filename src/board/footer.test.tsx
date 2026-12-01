import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToString } from 'ink';
import { Footer } from './footer.js';

const render = (message: string, busy: string | null = null) =>
	renderToString(<Footer busy={busy} message={message} confirming={false} width={40} hidden={false} />, { columns: 40 });

test('keeps the message line one line tall, empty, set, busy or too long', () => {
	const lines = (out: string) => out.split('\n').length;
	const empty = render('');
	for (const out of [render('Moved #3 to Polish'), render('x'.repeat(200)), render('', 'Pushing')]) {
		assert.equal(lines(out), lines(empty));
	}
	assert.match(render('x'.repeat(200)), /…/);
});
