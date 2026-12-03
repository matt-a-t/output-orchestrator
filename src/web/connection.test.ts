// The page's connection against the real web transport (node has the browser's WebSocket).

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { BoardCore } from '../core/core.js';
import { startHub } from '../server/hub.js';
import { startWeb } from '../server/web.js';
import type { Wait } from '../server/wire.js';
import { fixture } from '../testHelpers.js';
import { Connection, type ChannelUi } from './connection.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function served() {
	const { dir } = fixture([{ id: '1', column: 'polish', cwd: '/work/one', title: 'the thread' }]);
	const home = join(dir, 'home');
	mkdirSync(home);
	const core = new BoardCore(dir, { home });
	const hub = startHub(core, { build: 'b1' });
	const web = await startWeb(hub, { port: 0, token: () => 'tok', staticDir: dir });
	cleanups.push(() => core.stop(), () => hub.close(), () => web.close());
	return { core, url: `ws://127.0.0.1:${web.port}/ws?token=tok`, port: web.port };
}

/** A ChannelUi that answers every question with `answer`, and keeps what it was asked and shown. */
function channel(answer: 'y' | 'n' | null = 'y') {
	const asked: string[] = [];
	const waits: (Wait | null)[] = [];
	const ui: ChannelUi = {
		can: ['ask'],
		ask: async question => (asked.push(question), answer),
		edit: async () => null,
		wait: wait => void waits.push(wait),
	};
	return { ui, asked, waits };
}

/** Resolves once `check` holds after one of the connection's changes. */
const until = (connection: Connection, check: () => boolean) =>
	new Promise<void>(resolve => {
		if (check()) return resolve();
		const stop = connection.onChange(() => {
			if (!check()) return;
			stop();
			resolve();
		});
	});

test('it gets the snapshot, keeps it patched, and hears what the core says', async () => {
	const { core, url } = await served();
	const connection = new Connection(channel().ui, url);
	cleanups.push(() => connection.close());
	connection.connect();
	await until(connection, () => connection.state === 'open');
	assert.equal(connection.build, 'b1');
	assert.equal(connection.snapshot?.state.threads[0]!.title, 'the thread');

	core.updateThread('1', { title: 'renamed' });
	await until(connection, () => connection.snapshot?.state.threads[0]!.title === 'renamed');

	const said = new Promise<string>(resolve => connection.onSay(resolve));
	core.say('hello there');
	assert.equal(await said, 'hello there');
});

test("a request's question goes to the page's channel, and its answer back, while the command waits", async () => {
	const { core, url } = await served();
	const { ui, asked } = channel('y');
	const connection = new Connection(ui, url);
	cleanups.push(() => connection.close());
	connection.connect();
	await until(connection, () => connection.state === 'open');
	const progress: unknown[] = [];
	const reply = await connection.request({ op: 'finish', thread: '1' }, { onProgress: p => progress.push(p) });
	assert.equal(reply.ok, true, reply.message);
	assert.deepEqual(asked, ['Move #1 the thread to Done?']);
	assert.equal(core.state().threads[0]!.column, 'done');
	assert.deepEqual(progress.at(-1), { busy: null });
});

test('declining a question cancels the command', async () => {
	const { core, url } = await served();
	const connection = new Connection(channel(null).ui, url);
	cleanups.push(() => connection.close());
	connection.connect();
	await until(connection, () => connection.state === 'open');
	const reply = await connection.request({ op: 'finish', thread: '1' });
	assert.equal(reply.message, 'Cancelled');
	assert.equal(core.state().threads[0]!.column, 'polish');
});

test('a request before it has connected, or after it hangs up, is answered at once', async () => {
	const { url } = await served();
	const connection = new Connection(channel().ui, url);
	const early = await connection.request({ op: 'finish', thread: '1' });
	assert.deepEqual([early.ok, early.message], [false, 'Not connected to oo']);
	connection.connect();
	await until(connection, () => connection.state === 'open');
	connection.close();
	assert.equal(connection.state, 'closed');
	assert.equal((await connection.request({ op: 'finish', thread: '1' })).ok, false);
});

test('signed out (a wrong token), it says so instead of retrying', async () => {
	const { port } = await served();
	const connection = new Connection(channel().ui, `ws://127.0.0.1:${port}/ws?token=wrong`);
	cleanups.push(() => connection.close());
	connection.connect();
	await until(connection, () => connection.state === 'unauthorized');
});
