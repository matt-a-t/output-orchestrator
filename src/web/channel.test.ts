import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChannel } from './channel.js';

test('questions and forms queue one at a time, each with its own id for its sheet', async () => {
	const channel = createChannel();
	const first = channel.ui.edit(' commit ', 'commit', 'a');
	const second = channel.ui.edit(' commit ', 'commit', 'b');
	const one = channel.state().editing!;
	one.answer('done');
	assert.equal(await first, 'done');
	const two = channel.state().editing!;
	assert.equal(two.text, 'b');
	assert.notEqual(two.id, one.id);
	two.answer(null);
	assert.equal(await second, null);
	assert.equal(channel.state().editing, undefined);
});

test('reset closes every question, form and wait, answering them null', async () => {
	const channel = createChannel();
	let changes = 0;
	channel.subscribe(() => changes++);
	const asked = [channel.ui.ask('Sure?', true), channel.ui.ask('Really?', true)];
	const edited = channel.ui.edit(' pr ', 'pr', 'Title');
	channel.ui.wait({ title: 'claude', text: 'writing' }, () => {});
	channel.ui.reset();
	assert.deepEqual(await Promise.all([...asked, edited]), [null, null, null]);
	assert.deepEqual(channel.state(), { asking: undefined, editing: undefined, waiting: null });
	assert.ok(changes > 0);
});
