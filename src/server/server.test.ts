import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { BoardCore } from '../core/core.js';
import { sendRequest } from '../requests.js';
import { loadState } from '../state.js';
import { fixture } from '../testHelpers.js';
import { connectServer, type ServerConnection } from './client.js';
import { applyPatch, diffSnapshot, fromWire, socketFile, toWire } from './protocol.js';
import { startServer } from './server.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A core on a fixture's data dir, served on its socket (the core's polls aren't started). */
async function served(threads: Parameters<typeof fixture>[0] = [{ id: '1', column: 'active', cwd: '/work/one' }], options: Parameters<typeof startServer>[1] = {}) {
	const { dir } = fixture(threads);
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

test('oo thread reaches a server over its socket, not requests.jsonl', async () => {
	const { dir, core } = await served();
	const response = await sendRequest({ op: 'add', project: 'p', title: 'over the socket', plan: '' }, { dir, timeoutMs: 2000 });
	assert.equal(response.ok, true, response.message);
	assert.equal(core.state().threads.at(-1)!.title, 'over the socket');
	assert.ok(!existsSync(join(dir, 'requests.jsonl')) || readFileSync(join(dir, 'requests.jsonl'), 'utf8') === '');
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
	assert.equal(statSync(socketFile(dir)).mode & 0o777, 0o600);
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
