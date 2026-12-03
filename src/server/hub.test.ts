import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { BoardCore } from '../core/core.js';
import { fixture } from '../testHelpers.js';
import { startHub } from './hub.js';
import type { ServerMessage } from './wire.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function hubOn(onShutdown?: () => void) {
	const { dir } = fixture([{ id: '1', column: 'active', cwd: '/work/one' }]);
	const home = join(dir, 'home');
	mkdirSync(home);
	const core = new BoardCore(dir, { home });
	const hub = startHub(core, { build: 'test-build', onShutdown });
	cleanups.push(() => core.stop(), () => hub.close());
	return { core, hub };
}

/** A peer that keeps what it's sent, parsed, and can wait for a message. */
function fakePeer() {
	const received: ServerMessage[] = [];
	const waiting: [(m: ServerMessage) => boolean, (m: ServerMessage) => void][] = [];
	let closed = false;
	return {
		received,
		get closed() {
			return closed;
		},
		peer: {
			send: (line: string) => {
				const message = JSON.parse(line) as ServerMessage;
				received.push(message);
				for (const [i, [match, resolve]] of [...waiting.entries()].reverse()) {
					if (!match(message)) continue;
					waiting.splice(i, 1);
					resolve(message);
				}
			},
			close: () => (closed = true),
		},
		next: (match: (m: ServerMessage) => boolean) =>
			new Promise<ServerMessage>(resolve => {
				const already = received.find(match);
				if (already) resolve(already);
				else waiting.push([match, resolve]);
			}),
	};
}

test('a peer gets hello, then once subscribed the snapshot, patches and what the core says', async () => {
	const { core, hub } = hubOn();
	const fake = fakePeer();
	const client = hub.attach(fake.peer);
	assert.deepEqual(fake.received[0], { type: 'hello', build: 'test-build', pid: process.pid });

	// Not subscribed yet: nothing but hello.
	core.updateThread('1', { title: 'before' });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(fake.received.length, 1);

	client.receive({ type: 'subscribe' });
	const snapshot = fake.received[1];
	assert.equal(snapshot?.type, 'snapshot');
	assert.equal(snapshot.type === 'snapshot' && snapshot.snapshot.state.threads[0]!.title, 'before');

	core.updateThread('1', { title: 'after' });
	const patch = await fake.next(m => m.type === 'patch');
	assert.equal(patch.type === 'patch' && patch.patch.state?.threads?.[0]!.title, 'after');

	core.say('hello there');
	assert.deepEqual(await fake.next(m => m.type === 'say'), { type: 'say', message: 'hello there' });

	// Dropped: no more patches.
	client.drop();
	const count = fake.received.length;
	core.updateThread('1', { title: 'gone' });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(fake.received.length, count);
});

test("a request's change reaches the peer before its reply, and shutdown is handed on once answered", async () => {
	let stopped = false;
	const { hub } = hubOn(() => (stopped = true));
	const fake = fakePeer();
	const client = hub.attach(fake.peer);
	client.receive({ type: 'subscribe' });
	client.receive({ type: 'request', id: 'r1', request: { op: 'move', thread: '1', column: 'polish' } });
	const reply = await fake.next(m => m.type === 'reply');
	assert.equal(reply.type === 'reply' && reply.response.ok, true);
	const patchAt = fake.received.findIndex(m => m.type === 'patch');
	assert.ok(patchAt !== -1 && patchAt < fake.received.indexOf(reply), 'the patch came first');

	client.receive({ type: 'request', id: 'r2', request: { op: 'shutdown' } });
	await fake.next(m => m.type === 'reply' && m.id === 'r2');
	assert.equal(stopped, true);

	hub.close();
	assert.equal(fake.closed, true);
});

test("a peer's open question is declined once it's dropped, so its command finishes without doing it", async () => {
	const { core, hub } = hubOn();
	core.updateThread('1', { column: 'polish', title: 'the thread' });
	const fake = fakePeer();
	const client = hub.attach(fake.peer);
	client.receive({ type: 'hello', can: ['ask'] });
	client.receive({ type: 'request', id: 'r1', request: { op: 'finish', thread: '1' } });
	await fake.next(m => m.type === 'ask');
	client.drop();
	const reply = await fake.next(m => m.type === 'reply');
	assert.deepEqual(reply.type === 'reply' && [reply.response.ok, reply.response.message], [true, 'Cancelled']);
	assert.equal(core.state().threads[0]!.column, 'polish');
});

test("a peer that declared nothing has its questions declined without being sent them", async () => {
	const { core, hub } = hubOn();
	core.updateThread('1', { column: 'polish', title: 'the thread' });
	const fake = fakePeer();
	const client = hub.attach(fake.peer);
	client.receive({ type: 'request', id: 'r1', request: { op: 'finish', thread: '1' } });
	const reply = await fake.next(m => m.type === 'reply');
	assert.deepEqual(reply.type === 'reply' && reply.response.message, 'Cancelled');
	assert.ok(!fake.received.some(m => m.type === 'ask'));
});

test('a request without its request is answered as malformed, and the hub goes on', async () => {
	const { hub } = hubOn();
	const fake = fakePeer();
	const client = hub.attach(fake.peer);
	// As an old or broken page might send it over the WebSocket, unchecked.
	client.receive(JSON.parse('{"type":"request","id":"bad"}'));
	const reply = await fake.next(m => m.type === 'reply' && m.id === 'bad');
	assert.deepEqual(reply.type === 'reply' && [reply.response.ok, reply.response.message], [false, 'Malformed request']);
	client.receive({ type: 'request', id: 'good', request: { op: 'move', thread: '1', column: 'polish' } });
	const good = await fake.next(m => m.type === 'reply' && m.id === 'good');
	assert.equal(good.type === 'reply' && good.response.ok, true);
});
