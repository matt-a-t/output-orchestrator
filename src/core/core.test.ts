import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadState, saveState } from '../state.js';
import { fixture } from '../testHelpers.js';
import { BoardCore } from './core.js';

const core = (threads = [{ id: '1', column: 'active' as const }]) => {
	const { dir } = fixture(threads);
	// Its own home project, so starting it never runs git in the real ~.
	const home = join(dir, 'home');
	mkdirSync(home);
	return new BoardCore(dir, { home });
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
	c.start();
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
	c.start();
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

test('the started core applies a request appended to requests.jsonl and answers it', async () => {
	const c = core();
	c.start();
	try {
		const request = { id: 'r1', op: 'priority', thread: '1', priority: 'high' };
		appendFileSync(join(c.dir, 'requests.jsonl'), `${JSON.stringify(request)}\n`);
		const answered = () => {
			try {
				return readFileSync(join(c.dir, 'responses.jsonl'), 'utf8').includes('"r1"');
			} catch {
				return false;
			}
		};
		await until(answered);
		assert.equal(c.state().threads[0]!.priority, 'high');
		assert.match(readFileSync(join(c.dir, 'responses.jsonl'), 'utf8'), /"ok":true/);
	} finally {
		c.stop();
	}
});

test('watch runs at once, then once a tick after what it picks changes', async () => {
	const c = core();
	let runs = 0;
	const stop = c.watch(() => [c.state()], () => runs++);
	assert.equal(runs, 1);
	c.updateThread('1', { title: 'a' });
	c.updateThread('1', { title: 'b' });
	// Not in the middle of the change that set it off.
	assert.equal(runs, 1);
	await Promise.resolve();
	assert.equal(runs, 2);
	// Something it didn't pick changing doesn't run it.
	c.setMerge({ '1': { state: 'OPEN', mergeable: 'MERGEABLE' } as never });
	await Promise.resolve();
	assert.equal(runs, 2);
	stop();
	c.updateThread('1', { title: 'c' });
	await Promise.resolve();
	assert.equal(runs, 2);
});

test("the core's jobs are in its snapshot, and what goes wrong in one is said to its clients", async () => {
	const c = core();
	const said: string[] = [];
	c.onSay(message => said.push(message));
	const thread = c.state().threads[0]!;
	let finish = () => {};
	const job = c.startJob(thread, { label: 'waking', kind: 'wake' }, () => new Promise<void>(resolve => (finish = resolve)));
	assert.equal(c.snapshot().jobs.get('1')?.label, 'waking');
	await c.startJob(thread, { label: 'again', kind: 'wake' }, async () => {});
	assert.match(said.at(-1)!, /busy \(waking\)/);
	finish();
	await job;
	assert.equal(c.snapshot().jobs.size, 0);
	await c.startJob(thread, { label: 'failing', kind: 'wake' }, async () => {
		throw new Error('boom');
	});
	assert.equal(said.at(-1), '✗ #1: boom');
});

test("the core's loops ask the attached board, and with none decline, saying so", () => {
	const c = core();
	const said: string[] = [];
	c.onSay(message => said.push(message));
	let done = false;
	c.board.ask('Do it?', () => (done = true));
	assert.equal(done, false);
	assert.match(said.at(-1)!, /Do it\? — no board open/);
	const asked: string[] = [];
	const detach = c.attach(() => ({ ...c.ui, ask: (question, yes) => (asked.push(question), yes()) }));
	c.board.ask('Do it?', () => (done = true));
	assert.deepEqual(asked, ['Do it?']);
	assert.equal(done, true);
	detach();
	// Messages go to every client, attached or not.
	c.board.setMessage('hello');
	assert.equal(said.at(-1), 'hello');
});

test('a core stopped before it started stays stopped', () => {
	const c = core();
	c.stop();
	c.start();
	// Nothing to see: the test would hang on a poll left running.
	assert.equal(c.state().projects.find(p => p.name === 'home')?.path, join(c.dir, 'home'));
});
