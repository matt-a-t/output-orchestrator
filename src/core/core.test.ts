import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadState } from '../state.js';
import { fixture } from '../testHelpers.js';
import { BoardCore } from './core.js';

const core = (threads = [{ id: '1', column: 'active' as const }]) => {
	const { dir } = fixture(threads);
	return new BoardCore(join(dir, 'state.json'));
};

test('the core tells its listeners about each change, with a new snapshot', () => {
	const c = core();
	const before = c.snapshot();
	let calls = 0;
	const stop = c.subscribe(() => calls++);
	c.updateThread('1', { title: 'renamed' });
	assert.equal(calls, 1);
	assert.notEqual(c.snapshot(), before);
	assert.equal(c.snapshot().state.threads[0]!.title, 'renamed');
	// The same state again is no change.
	c.setState(s => s);
	assert.equal(calls, 1);
	stop();
	c.setColumn('1', 'polish');
	assert.equal(calls, 1);
});

test('writes through the store are seen straight away', () => {
	const c = core();
	c.store.update(s => ({ ...s, threads: s.threads.map(t => ({ ...t, title: 'a' })) }));
	assert.equal(c.store.get().threads[0]!.title, 'a');
	assert.equal(c.state(), c.snapshot().state);
});

test('a run of changes is saved once, at the end of the tick', async () => {
	const c = core();
	await Promise.resolve();
	const saved = c.saved;
	c.updateThread('1', { title: 'a' });
	c.setColumn('1', 'polish');
	assert.equal(c.saved, saved);
	await Promise.resolve();
	assert.notEqual(c.saved, saved);
	const onDisk = loadState(c.file).threads[0]!;
	assert.equal(onDisk.title, 'a');
	assert.equal(onDisk.column, 'polish');
});

test('flush saves what changed without waiting for the tick', () => {
	const c = core();
	c.updateThread('1', { title: 'b' });
	c.flush();
	assert.equal(loadState(c.file).threads[0]!.title, 'b');
});
