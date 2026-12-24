import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { BoardCore } from '../core/core.js';
import { claimBoard, releaseBoard, RequestReader, respond, sendRequest } from '../requests.js';
import { loadState } from '../state.js';
import { fakeTmux, fixture, git, gitFixture, mockJev } from '../testHelpers.js';
import { connectServer, type ServerConnection } from './client.js';
import { CLOSED, SKIPPED } from '../tmux.js';
import { Asker } from './asker.js';
import { stopServer } from './command.js';
import { remotePopup } from './remotePopup.js';
import { OPS, performOp } from './commands.js';
import { applyPatch, diffSnapshot, fromWire, oldSocketFile, socketFile, toWire, type ServerMessage } from './protocol.js';
import { startServer } from './server.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A core on a fixture's data dir, served on its socket (the core's polls aren't started). */
async function served(
	threads: Parameters<typeof fixture>[0] = [{ id: '1', column: 'active', cwd: '/work/one' }],
	options: Parameters<typeof startServer>[1] = {},
	{ dir } = fixture(threads),
) {
	// Its own home project, so nothing runs git in the real ~.
	const home = join(dir, 'home');
	mkdirSync(home);
	const core = new BoardCore(dir, { home });
	const server = await startServer(core, { build: 'test-build', ...options });
	cleanups.push(() => core.stop(), () => server.close());
	return { dir, core, server };
}

async function client(dir: string): Promise<ServerConnection> {
	const connection = await connectServer(dir);
	assert.ok(connection, 'connected');
	cleanups.push(() => connection.close());
	return connection;
}

/** Resolves once `check` holds after one of the connection's changes. */
const changed = (connection: ServerConnection, check: () => boolean) =>
	new Promise<void>(resolve => {
		const stop = connection.onChange(() => {
			if (!check()) return;
			stop();
			resolve();
		});
	});

test('a patch carries what changed in a snapshot, and applying it gives the new one', () => {
	const t = (id: string, title = `t${id}`) => ({ id, title, plan: '', project: 'p', column: 'active' as const, createdAt: '', updatedAt: '' });
	const [a, b, c] = [t('1'), t('2'), t('3')];
	const prev = fromWire({
		state: { version: 1, projects: [], threads: [a, b, c] },
		statuses: { '1': 'working' },
		liveWindows: ['oo-1'],
		runs: [],
		unreviewed: [],
		merge: {},
		jobs: [],
		ports: [['oo-p-1', [[3000, 49152]]]],
		remotes: { '1': 'session_abc' },
	});
	const renamed = t('2', 'renamed');
	const next = { ...prev, state: { ...prev.state, threads: [c, renamed, t('4')] }, liveWindows: new Set(['oo-1', 'oo-4']) };
	const patch = diffSnapshot(prev, next)!;
	// Only the changed and new threads, with the order (1 went, 3 moved up).
	assert.deepEqual(patch.state?.threads?.map(x => x.id), ['2', '4']);
	assert.deepEqual(patch.state?.order, ['3', '2', '4']);
	assert.equal(patch.state?.projects, undefined);
	assert.deepEqual(Object.keys(patch).sort(), ['liveWindows', 'state']);
	assert.deepEqual(toWire(applyPatch(prev, patch)), toWire(next));
	assert.equal(diffSnapshot(next, next), null);
	// The Maps and Sets survive the trip.
	assert.equal(applyPatch(prev, patch).ports.get('oo-p-1')?.get(3000), 49152);
});

test('a subscribed client gets the snapshot, then each change, and what the core says', async () => {
	const { dir, core } = await served();
	const connection = await client(dir);
	assert.equal(connection.hello?.build, 'test-build');
	const snapshot = await connection.subscribe();
	assert.deepEqual(snapshot.state.threads.map(t => t.id), ['1']);

	const renamed = changed(connection, () => connection.snapshot().state.threads[0]!.title === 'renamed');
	core.updateThread('1', { title: 'renamed' });
	await renamed;

	const heard = new Promise<string>(resolve => connection.onSay(resolve));
	core.say('hello there');
	assert.equal(await heard, 'hello there');
});

test("requests over the socket change the board and get its answer, and the board's file is the server's to write", async () => {
	const { dir, core } = await served();
	const connection = await client(dir);
	await connection.subscribe();
	const moved = changed(connection, () => connection.snapshot().state.threads[0]!.column === 'polish');
	const response = await connection.request({ op: 'move', thread: '1', column: 'polish' });
	assert.equal(response.ok, true, response.message);
	await moved;
	assert.equal(core.state().threads[0]!.column, 'polish');
	core.flush();
	assert.equal(loadState(join(dir, 'state.json')).threads[0]!.column, 'polish');

	const refused = await connection.request({ op: 'move', thread: '1', column: 'pr' });
	assert.equal(refused.ok, false);
	assert.match(refused.message, /from the board/);

	// As a CLI built after the server started would send it.
	const unknown = await connection.request({ op: 'rename', thread: '1' } as never);
	assert.equal(unknown.ok, false);
	assert.match(unknown.message, /doesn't know `oo thread rename`/);
});

test("oo thread's requests and the board's commands are one table: queued requests still say how they went to every client", async () => {
	const { dir, core } = await served();
	assert.deepEqual(OPS.move, { queued: true });
	assert.ok('run' in OPS.moveColumn && 'run' in OPS.shutdown);
	const heard: string[] = [];
	core.onSay(message => heard.push(message));
	const connection = await client(dir);
	const progress: unknown[] = [];
	const response = await connection.request({ op: 'priority', thread: '1', priority: 'high' }, { onProgress: update => progress.push(update) });
	assert.equal(response.ok, true, response.message);
	assert.match(heard.at(-1)!, /^oo thread: /);
	// Run on the request's own board, which tells it when it's done.
	assert.deepEqual(progress.at(-1), { busy: null });
});

test('oo thread reaches a server over its socket, not requests.jsonl', async () => {
	const { dir, core } = await served();
	const response = await sendRequest({ op: 'add', project: 'p', title: 'over the socket', plan: '' }, { dir, timeoutMs: 2000 });
	assert.equal(response.ok, true, response.message);
	assert.equal(core.state().threads.at(-1)!.title, 'over the socket');
	assert.ok(!existsSync(join(dir, 'requests.jsonl')) || readFileSync(join(dir, 'requests.jsonl'), 'utf8') === '');
});

test("oo thread falls back to requests.jsonl when it can't reach the socket, as in a container", async () => {
	const { dir } = fixture([]);
	claimBoard(dir);
	cleanups.push(() => releaseBoard(dir));
	const reader = new RequestReader(dir);
	const board = setInterval(() => {
		for (const request of reader.read()) respond({ id: request.id, ok: true, message: `got ${request.op}` }, dir);
	}, 20);
	cleanups.push(() => clearInterval(board));
	const response = await sendRequest({ op: 'priority', thread: '1', priority: 'high' }, { dir, timeoutMs: 5000, pollMs: 20 });
	assert.deepEqual([response.ok, response.message], [true, 'got priority']);
});

test('a server from before the private dir, listening on the old socket, can still be stopped', async () => {
	let close = () => {};
	const { dir, server } = await served(undefined, { onShutdown: () => close() });
	close = () => void server.close();
	renameSync(socketFile(dir), oldSocketFile(dir));
	assert.equal(await connectServer(dir), null);
	assert.equal(await stopServer(dir, { quiet: true }), true);
	assert.equal(await connectServer(dir, { file: oldSocketFile(dir) }), null);
	assert.equal(await stopServer(dir, { quiet: true }), false);
});

test('shutdown is answered, then handed to the server to stop', async () => {
	let stopped = false;
	const { dir } = await served(undefined, { onShutdown: () => (stopped = true) });
	const connection = await client(dir);
	const response = await connection.request({ op: 'shutdown' });
	assert.equal(response.ok, true);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(stopped, true);
});

test('only one server listens on a data dir; a socket left by one that died is replaced', async () => {
	const { dir, core, server } = await served();
	await assert.rejects(startServer(core), /already listening/);
	assert.equal(socketFile(dir), join(dir, 'private', 'oo.sock'));
	assert.equal(statSync(socketFile(dir)).mode & 0o777, 0o600);
	assert.equal(statSync(join(dir, 'private')).mode & 0o777, 0o700);
	await server.close();
	assert.equal(await connectServer(dir), null);
	// A plain file where the socket was, as a crashed server's would be found.
	writeFileSync(socketFile(dir), '');
	const again = await startServer(core);
	cleanups.push(() => again.close());
	await client(dir);
});

test('requests waiting when the server goes are answered, not left to time out', async () => {
	const { dir, server } = await served();
	const connection = await client(dir);
	const closed = new Promise<void>(resolve => connection.onClose(resolve));
	await server.close();
	await closed;
	const response = await connection.request({ op: 'move', thread: '1', column: 'polish' }, { timeoutMs: 1000 });
	assert.equal(response.ok, false);
	assert.match(response.message, /closed before answering/);
});

test('a command asks its questions over the live channel and waits for the answer, asking each once', async () => {
	const { dir, core } = await served([{ id: '1', column: 'polish', cwd: '/work/one', title: 'the thread' }]);
	const connection = await client(dir);
	connection.declare(['ask']);
	const questions: string[] = [];
	const answering = (answer: 'y' | 'n' | null) => ({ timeoutMs: null, onAsk: async (question: string) => (questions.push(question), answer) });

	const declined = await connection.request({ op: 'finish', thread: '1' }, answering('n'));
	assert.deepEqual([declined.ok, declined.message], [true, 'Cancelled']);
	assert.equal(core.state().threads[0]!.column, 'polish');

	const reply = await connection.request({ op: 'finish', thread: '1' }, answering('y'));
	assert.equal(reply.ok, true, reply.message);
	assert.deepEqual(questions, ['Move #1 the thread to Done?', 'Move #1 the thread to Done?']);
	assert.equal(core.state().threads[0]!.column, 'done');
});

test("a client that can't ask (oo thread) has its questions declined without being sent them", async () => {
	const { dir, core } = await served([{ id: '1', column: 'polish', cwd: '/work/one', title: 'the thread' }]);
	const connection = await client(dir);
	let asked = false;
	const reply = await connection.request({ op: 'finish', thread: '1' }, { onAsk: async () => ((asked = true), 'y') });
	assert.deepEqual([reply.ok, reply.message, asked], [true, 'Cancelled', false]);
	assert.equal(core.state().threads[0]!.column, 'polish');
});

test('a question still open when its client goes is declined, and the command finishes without doing it', async () => {
	const { core } = await served([{ id: '1', column: 'polish', cwd: '/work/one', title: 'the thread' }]);
	const sent: ServerMessage[] = [];
	const asker = new Asker('r1', message => sent.push(message), () => ['ask']);
	const reply = performOp(core, { op: 'finish', thread: '1' }, 'r1', {}, () => {}, asker);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(sent.map(m => m.type), ['ask']);
	// The client went (server.ts closes its requests' askers).
	asker.close();
	assert.deepEqual(await reply, { id: 'r1', ok: true, message: 'Cancelled' });
	assert.equal(core.state().threads[0]!.column, 'polish');
	// And one asked after is declined at once.
	assert.equal(await asker.ask('Again?', false), null);
	assert.equal(sent.length, 1);
});

test("a command's reply waits for what it runs, says where to look, and its busy line comes as progress", async () => {
	const { dir, core } = await served([]);
	const connection = await client(dir);
	const progress: unknown[] = [];
	const reply = await connection.request(
		{ op: 'newThread', form: { project: 'p', title: 'from the form', prompt: '', priority: 'normal' } },
		{ onProgress: update => progress.push(update) },
	);
	assert.equal(reply.ok, true, reply.message);
	assert.match(reply.message, /^Created #1 — e to add a plan/);
	assert.deepEqual(reply.show, { column: 'planned' });
	assert.equal(core.state().threads[0]!.title, 'from the form');
	assert.deepEqual(progress[0], { busy: 'creating thread' });
	assert.deepEqual(progress.at(-1), { busy: null });
});

test('commands refuse what the keys refuse, and say so', async () => {
	const { dir, core } = await served([
		{ id: '1', column: 'polish', cwd: '/work/one' },
		{ id: '2', column: 'polish', cwd: '/work/two', priority: 'high' },
		{ id: '3', column: 'polish', cwd: '/work/three' },
	]);
	const connection = await client(dir);
	const send = (command: Parameters<typeof connection.request>[0]) => connection.request(command);

	const missing = await send({ op: 'open', thread: '9' });
	assert.deepEqual([missing.ok, missing.message], [false, '✗ No thread #9']);
	// Into PR opens its PR, which a thread whose directory has gone can't.
	const intoPr = await send({ op: 'moveColumn', thread: '1', delta: 1 });
	assert.deepEqual([intoPr.ok, intoPr.message], [true, '⚠ /work/one no longer exists']);
	assert.equal(core.state().threads[0]!.column, 'polish');

	const acrossPriorities = await send({ op: 'swap', thread: '1', neighbour: '2', delta: -1 });
	assert.match(acrossPriorities.message, /top of its normal priority threads/);
	assert.equal((await send({ op: 'swap', thread: '1', neighbour: '3', delta: 1 })).ok, true);
	assert.deepEqual(core.state().threads.map(t => t.id), ['3', '2', '1']);

	const removing = await send({ op: 'removeProject', name: 'p' });
	assert.deepEqual([removing.ok, removing.message], [false, '✗ p still has unarchived threads']);
});

test('the details screen saves only what changed, over what the thread has now', async () => {
	const { dir, core } = await served([{ id: '1', column: 'active', cwd: '/work/one', title: 'old', base: 'main' }]);
	const connection = await client(dir);
	// Changed after the client opened the details: a save of the title leaves it alone.
	core.updateThread('1', { base: 'develop' });
	const reply = await connection.request({ op: 'edit', thread: '1', changes: { title: 'new' } });
	assert.deepEqual([reply.ok, reply.message], [true, 'Saved #1']);
	assert.deepEqual([core.state().threads[0]!.title, core.state().threads[0]!.base], ['new', 'develop']);
	const empty = await connection.request({ op: 'edit', thread: '1', changes: { title: ' ' } });
	assert.deepEqual([empty.ok, empty.message], [false, '✗ Title is empty']);
});

test('approving a step is one command: staged, its message written in the client\'s commit form, and only what was reviewed committed', async t => {
	// No claude window to tell.
	fakeTmux(t);
	const { dir, project } = await gitFixture([]);
	await git(project, 'checkout', '-q', '-b', 'work');
	await git(project, 'config', 'user.name', 't');
	await git(project, 'config', 'user.email', 't@t');
	// An imported thread, working in the project's own checkout, with its message drafted (so no claude is run).
	const { core } = await served(undefined, {}, { dir });
	const todos = [{ subject: 'The step', status: 'review' as const }, { subject: 'The next', status: 'pending' as const }];
	const transcriptPath = join(dir, 's1.jsonl');
	writeFileSync(transcriptPath, `${JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { usage: { input_tokens: 180_000 } } })}\n`);
	core.setState(s => ({
		...s,
		threads: [{ id: '1', title: 't', plan: '', project: 'p', column: 'active', cwd: project, branch: 'work', createdAt: '', updatedAt: '', transcriptPath, todos, drafts: { commit: 'Add the new file' } }],
	}));
	const connection = await client(dir);
	connection.declare(['ask', 'edit']);
	const forms: unknown[] = [];
	const waits: unknown[] = [];
	const approve = (edit: (text: string) => string | null) =>
		connection.request(
			{ op: 'approve', thread: '1' },
			{
				timeoutMs: null,
				onWait: wait => waits.push(wait),
				onEdit: async (title, form, text) => {
					forms.push([title, form, JSON.parse(text)]);
					return edit(text);
				},
			},
		);
	const jev = mockJev(t, 0.82);
	const nothing = await approve(() => null);
	assert.deepEqual([nothing.ok, nothing.message, forms.length], [true, 'Nothing to commit', 0]);

	writeFileSync(join(project, 'new.txt'), 'new\n');
	const cancelled = await approve(() => null);
	assert.equal(cancelled.message, '⚠ Commit cancelled (changes left staged)');
	assert.deepEqual(forms, [[' commit ', 'commit', { message: 'Add the new file', compact: { on: true, label: 'compact first (180k tokens)' } }]]);

	// The project hasn't turned Jev on.
	assert.equal(jev.length, 0);
	core.setState(s => ({ ...s, projects: s.projects.map(p => (p.name === 'p' ? { ...p, jev: true } : p)) }));
	await approve(() => null);
	assert.equal(jev.length, 1);
	assert.deepEqual((forms[1] as [string, string, { compact: unknown }])[2].compact, { on: false, label: 'compact first (180k tokens) · Jev: next step likely needs this conversation (82%)' });

	const approved = await approve(text => {
		// claude, still at work while the message is written: not part of the step that was reviewed.
		writeFileSync(join(project, 'later.txt'), 'later\n');
		return JSON.stringify({ ...JSON.parse(text), notes: '' });
	});
	assert.equal(approved.ok, true, approved.message);
	assert.match(approved.message, /^Committed step on work · ✓ The step/);
	assert.equal((await git(project, 'log', '-1', '--format=%s')).stdout, 'Add the new file');
	assert.equal((await git(project, 'show', '--name-only', '--format=', 'HEAD')).stdout, 'new.txt');
	assert.match((await git(project, 'status', '--porcelain')).stdout, /\?\? later\.txt/);
	assert.equal(core.state().threads[0]!.todos![0]!.status, 'done');
	// The popup showed committing, then closed.
	assert.deepEqual(waits.slice(-2), [{ title: ' commit ', text: 'committing' }, null]);
});

test("a remote popup's step runs on the server: q aborts it, s skips it, a takes its result as it is", async () => {
	const sent: ServerMessage[] = [];
	const asker = new Asker('r1', message => sent.push(message), () => ['edit']);
	const popup = remotePopup(asker, ' pull request ');
	const aborted: boolean[] = [];
	const step = (signal: AbortSignal) => new Promise<string>(resolve => signal.addEventListener('abort', () => (aborted.push(true), resolve('aborted'))));

	const cancelling = popup.cancellable('claude is writing', step);
	asker.signal({ action: 'cancel' });
	assert.equal(await cancelling, CLOSED);
	assert.deepEqual(aborted, [true]);
	assert.deepEqual(sent[0], { type: 'wait', id: 'r1', wait: { title: ' pull request ', text: 'claude is writing', cancel: true, accept: true } });

	const skipping = popup.cancellable('claude is writing your pop quiz', step, { accept: false, skip: 'skip the quiz' });
	asker.signal({ action: 'skip' });
	assert.equal(await skipping, SKIPPED);

	let finish: (text: string) => void = () => {};
	const accepting = popup.cancellable('claude is writing', () => new Promise<string>(resolve => (finish = resolve)));
	asker.signal({ action: 'accept', on: true });
	finish('the draft');
	assert.equal(await accepting, 'the draft');
	assert.equal(popup.accepted(), true);

	// The form, answered; then closed by the client going.
	const editing = popup.edit('text', 'pr');
	const input = sent.at(-1) as Extract<ServerMessage, { type: 'input' }>;
	assert.deepEqual([input.type, input.form, input.title], ['input', 'pr', ' pull request ']);
	asker.answer(input.askId, 'edited');
	assert.equal(await editing, 'edited');
	const left = popup.cancellable('claude is writing', step);
	asker.close();
	assert.equal(await left, CLOSED);
	await popup.close();
});
