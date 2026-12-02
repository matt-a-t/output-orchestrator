import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFileSync } from 'node:fs';
import { loadState, saveState } from '../state.js';
import { fixture } from '../testHelpers.js';
import { BoardCore } from './core.js';

const core = (threads = [{ id: '1', column: 'active' as const }]) => {
	const { dir } = fixture(threads);
	return new BoardCore(dir);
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

/** Wait for `ready`, polling, for up to 3s. */
async function until(ready: () => boolean) {
	for (let waited = 0; !ready(); waited += 50) {
		if (waited > 3000) throw new Error('timed out');
		await new Promise(resolve => setTimeout(resolve, 50));
	}
}

const event = (file: string, e: Record<string, string>) => appendFileSync(file, `${JSON.stringify({ thread: '1', ts: new Date().toISOString(), ...e })}\n`);

test('the started core folds claude hook events into statuses and session IDs, until it stops', async () => {
	const c = core();
	c.start({ checkPr: async () => {} });
	event(c.eventsFile, { event: 'SessionStart', session: 's1' });
	await until(() => c.statuses()['1'] === 'idle');
	assert.equal(c.sessionStarts.get('1'), 1);
	assert.equal(c.state().threads[0]!.sessionId, 's1');
	event(c.eventsFile, { event: 'UserPromptSubmit' });
	await until(() => c.statuses()['1'] === 'working');
	c.stop();
	event(c.eventsFile, { event: 'Stop' });
	await new Promise(resolve => setTimeout(resolve, 1200));
	assert.equal(c.statuses()['1'], 'working');
	// Nothing left running: the test would hang on a timer or watcher stop() missed.
});

test('the started core reloads the state when something else writes it', async () => {
	const c = core();
	c.start({ checkPr: async () => {} });
	await Promise.resolve();
	const other = loadState(c.file);
	saveState({ ...other, threads: other.threads.map(t => ({ ...t, title: 'from oo project add' })) }, c.file);
	try {
		await until(() => c.state().threads[0]!.title === 'from oo project add');
	} finally {
		c.stop();
	}
});

test('setMerge with nothing changed tells no one', () => {
	const c = core();
	let calls = 0;
	c.subscribe(() => calls++);
	c.setMerge(m => m);
	assert.equal(calls, 0);
	c.setMerge(m => ({ ...m, '1': { state: 'OPEN', mergeable: 'MERGEABLE' } as never }));
	assert.equal(calls, 1);
});
