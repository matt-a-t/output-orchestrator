import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { WebSocket } from 'ws';
import { BoardCore } from '../core/core.js';
import { fixture } from '../testHelpers.js';
import { startHub } from './hub.js';
import { startWeb } from './web.js';
import { webPort } from './webCommand.js';
import { rotateWebToken, tokenFile, tokenMatches, webToken } from './webToken.js';
import type { ClientMessage, ServerMessage } from './wire.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The page and the hub served on a free port, with a page of its own to serve. */
async function served() {
	const { dir } = fixture([{ id: '1', column: 'active', cwd: '/work/one' }]);
	const home = join(dir, 'home');
	mkdirSync(home);
	const staticDir = join(dir, 'page');
	mkdirSync(staticDir);
	writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>oo</title>');
	writeFileSync(join(staticDir, 'app.js'), 'console.log(1)');
	writeFileSync(join(dir, 'secret.txt'), 'not for the page');
	const core = new BoardCore(dir, { home });
	const hub = startHub(core, { build: 'test-build' });
	const token = webToken(dir);
	const web = await startWeb(hub, { port: 0, token: () => webToken(dir), staticDir });
	cleanups.push(() => core.stop(), () => hub.close(), () => web.close());
	const base = `http://127.0.0.1:${web.port}`;
	return { dir, core, token, base, port: web.port, staticDir };
}

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, redirect: 'manual' });

/** A WebSocket's messages, and a way to wait for one. */
function socket(url: string, headers: Record<string, string> = {}) {
	const ws = new WebSocket(url, { headers });
	cleanups.push(() => ws.terminate());
	const received: ServerMessage[] = [];
	const waiting: [(m: ServerMessage) => boolean, (m: ServerMessage) => void][] = [];
	ws.on('message', data => {
		const message = JSON.parse(data.toString()) as ServerMessage;
		received.push(message);
		for (const [i, [match, resolve]] of [...waiting.entries()].reverse()) {
			if (!match(message)) continue;
			waiting.splice(i, 1);
			resolve(message);
		}
	});
	return {
		ws,
		received,
		/** Resolves with the status it was refused with, or 101 once open. */
		opened: new Promise<number>(resolve => {
			ws.once('open', () => resolve(101));
			ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
			ws.once('error', () => resolve(0));
		}),
		send: (message: ClientMessage) => ws.send(JSON.stringify(message)),
		next: (match: (m: ServerMessage) => boolean) =>
			new Promise<ServerMessage>(resolve => {
				const already = received.find(match);
				if (already) resolve(already);
				else waiting.push([match, resolve]);
			}),
	};
}

test('the token is made once, private, and rotating it replaces it', () => {
	const { dir } = fixture([]);
	const token = webToken(dir);
	assert.match(token, /^[\w-]{43}$/);
	assert.equal(webToken(dir), token);
	assert.equal(tokenFile(dir), join(dir, 'private', 'web-token'));
	assert.equal(statSync(tokenFile(dir)).mode & 0o777, 0o600);
	assert.equal(statSync(join(dir, 'private')).mode & 0o777, 0o700);
	const next = rotateWebToken(dir);
	assert.notEqual(next, token);
	assert.equal(webToken(dir), next);
	assert.ok(tokenMatches(next, next));
	assert.ok(!tokenMatches(token, next));
	assert.ok(!tokenMatches('', next));
	assert.ok(!tokenMatches(undefined, next));
});

test('a token from before the private dir is moved there, still working, and rotating leaves none behind', () => {
	const { dir } = fixture([]);
	const old = join(dir, 'web-token');
	writeFileSync(old, 'signed-in\n', { mode: 0o600 });
	assert.equal(webToken(dir), 'signed-in');
	assert.equal(statSync(tokenFile(dir)).mode & 0o777, 0o600);
	assert.ok(!existsSync(old));
	assert.equal(webToken(dir), 'signed-in');

	// As an older build would make it again.
	writeFileSync(old, 'old build\n');
	assert.equal(webToken(dir), 'signed-in');
	const next = rotateWebToken(dir);
	assert.ok(!existsSync(old));
	assert.equal(webToken(dir), next);
});

test('OO_WEB_PORT sets the port, 0 turns it off', () => {
	assert.equal(webPort({}), 7420);
	assert.equal(webPort({ OO_WEB_PORT: '8000' }), 8000);
	assert.equal(webPort({ OO_WEB_PORT: '0' }), 0);
	assert.equal(webPort({ OO_WEB_PORT: 'nope' }), 7420);
});

test('nothing is served without the token, or with a wrong one', async () => {
	const { base, token } = await served();
	for (const path of ['/', '/app.js', '/index.html']) {
		assert.equal((await get(`${base}${path}`)).status, 401, path);
		assert.equal((await get(`${base}${path}?token=wrong`)).status, 401, path);
		assert.equal((await get(`${base}${path}`, { Cookie: 'oo_token=wrong' })).status, 401, path);
	}
	const refused = await get(`${base}/`);
	assert.doesNotMatch(await refused.text(), /<title>/);
	assert.equal((await fetch(`${base}/?token=${token}`, { method: 'POST', redirect: 'manual' })).status, 405);
});

test('?token sets the cookie and redirects to the page without it, which the cookie then opens', async () => {
	const { base, token } = await served();
	const traded = await get(`${base}/?token=${token}`);
	assert.equal(traded.status, 303);
	assert.equal(traded.headers.get('location'), '/');
	const setCookie = traded.headers.get('set-cookie')!;
	assert.match(setCookie, new RegExp(`^oo_token=${token};`));
	assert.match(setCookie, /HttpOnly/);
	assert.match(setCookie, /SameSite=Strict/);
	// Plain HTTP to this machine: no Secure, or the browser wouldn't keep it.
	assert.doesNotMatch(setCookie, /Secure/);
	// Through tailscale serve (another host, HTTPS): Secure.
	const proxied = await get(`${base}/?token=${token}`, { 'X-Forwarded-Proto': 'https' });
	assert.match(proxied.headers.get('set-cookie')!, /; Secure/);

	const page = await get(`${base}/`, { Cookie: `oo_token=${token}` });
	assert.equal(page.status, 200);
	assert.equal(page.headers.get('cache-control'), 'no-store');
	assert.match(page.headers.get('content-type')!, /text\/html/);
	assert.match(await page.text(), /<title>oo<\/title>/);
	const script = await get(`${base}/app.js`, { Cookie: `other=1; oo_token=${token}` });
	assert.equal(script.status, 200);
	assert.match(script.headers.get('content-type')!, /javascript/);
	// Nothing outside the page's directory.
	assert.equal((await get(`${base}/..%2fsecret.txt`, { Cookie: `oo_token=${token}` })).status, 404);
	assert.equal((await get(`${base}/missing.js`, { Cookie: `oo_token=${token}` })).status, 404);
});

test('a rotated token stops the old cookie working', async () => {
	const { base, token, dir } = await served();
	assert.equal((await get(`${base}/`, { Cookie: `oo_token=${token}` })).status, 200);
	const next = rotateWebToken(dir);
	assert.equal((await get(`${base}/`, { Cookie: `oo_token=${token}` })).status, 401);
	assert.equal((await get(`${base}/`, { Cookie: `oo_token=${next}` })).status, 200);
});

test('the WebSocket is refused without the token, with a wrong one, or from another origin', async () => {
	const { port, token } = await served();
	const ws = `ws://127.0.0.1:${port}/ws`;
	assert.equal(await socket(ws).opened, 401);
	assert.equal(await socket(`${ws}?token=wrong`).opened, 401);
	assert.equal(await socket(ws, { Cookie: 'oo_token=wrong' }).opened, 401);
	assert.equal(await socket(ws, { Cookie: `oo_token=${token}`, Origin: 'https://evil.example' }).opened, 403);
	assert.equal(await socket(`ws://127.0.0.1:${port}/elsewhere`, { Cookie: `oo_token=${token}` }).opened, 404);
	// The page's own origin, and through tailscale serve.
	assert.equal(await socket(ws, { Cookie: `oo_token=${token}`, Origin: `http://127.0.0.1:${port}` }).opened, 101);
	assert.equal(
		await socket(ws, { Cookie: `oo_token=${token}`, Origin: 'https://box.tail1.ts.net', 'X-Forwarded-Host': 'box.tail1.ts.net' }).opened,
		101,
	);
});

test('over the WebSocket a client gets hello, the snapshot, a patch, and a reply to its request', async () => {
	const { core, port, token } = await served();
	const client = socket(`ws://127.0.0.1:${port}/ws`, { Cookie: `oo_token=${token}`, Origin: `http://127.0.0.1:${port}` });
	assert.equal(await client.opened, 101);
	assert.deepEqual(await client.next(m => m.type === 'hello'), { type: 'hello', build: 'test-build', pid: process.pid });

	client.send({ type: 'subscribe' });
	const snapshot = await client.next(m => m.type === 'snapshot');
	assert.equal(snapshot.type === 'snapshot' && snapshot.snapshot.state.threads[0]!.id, '1');

	core.updateThread('1', { title: 'renamed' });
	const patch = await client.next(m => m.type === 'patch');
	assert.equal(patch.type === 'patch' && patch.patch.state?.threads?.[0]!.title, 'renamed');

	client.send({ type: 'request', id: 'r1', request: { op: 'move', thread: '1', column: 'polish' } });
	const reply = await client.next(m => m.type === 'reply' && m.id === 'r1');
	assert.equal(reply.type === 'reply' && reply.response.ok, true);
	assert.equal(core.state().threads[0]!.column, 'polish');

	// Something that isn't JSON is ignored, and the socket stays open.
	client.ws.send('not json');
	client.send({ type: 'request', id: 'r2', request: { op: 'move', thread: '1', column: 'active' } });
	const again = await client.next(m => m.type === 'reply' && m.id === 'r2');
	assert.equal(again.type === 'reply' && again.response.ok, true);
});

test('over the WebSocket a command asks its question and waits for the answer', async () => {
	const { core, port, token } = await served();
	core.updateThread('1', { column: 'polish', title: 'the thread' });
	const client = socket(`ws://127.0.0.1:${port}/ws`, { Cookie: `oo_token=${token}` });
	assert.equal(await client.opened, 101);
	client.send({ type: 'hello', can: ['ask'] });
	client.send({ type: 'request', id: 'r1', request: { op: 'finish', thread: '1' } });
	const ask = await client.next(m => m.type === 'ask');
	assert.ok(ask.type === 'ask');
	assert.deepEqual([ask.id, ask.question], ['r1', 'Move #1 the thread to Done?']);
	// Still waiting for the answer.
	assert.equal(core.state().threads[0]!.column, 'polish');
	client.send({ type: 'answer', id: 'r1', askId: ask.askId, answer: 'y' });
	const reply = await client.next(m => m.type === 'reply' && m.id === 'r1');
	assert.equal(reply.type === 'reply' && reply.response.ok, true);
	assert.equal(core.state().threads[0]!.column, 'done');
});

test('a WebSocket that goes mid-question has it declined, and the command finishes without doing it', async () => {
	const { core, port, token } = await served();
	core.updateThread('1', { column: 'polish', title: 'the thread' });
	const ws = `ws://127.0.0.1:${port}/ws`;
	const client = socket(ws, { Cookie: `oo_token=${token}` });
	assert.equal(await client.opened, 101);
	client.send({ type: 'hello', can: ['ask'] });
	client.send({ type: 'request', id: 'r1', request: { op: 'finish', thread: '1' } });
	await client.next(m => m.type === 'ask');
	client.ws.terminate();

	// The thread isn't left held by the command: another client is asked the same question, and its yes does it.
	const other = socket(ws, { Cookie: `oo_token=${token}` });
	assert.equal(await other.opened, 101);
	other.send({ type: 'hello', can: ['ask'] });
	other.send({ type: 'request', id: 'r2', request: { op: 'finish', thread: '1' } });
	const ask = await other.next(m => m.type === 'ask');
	assert.equal(core.state().threads[0]!.column, 'polish');
	assert.ok(ask.type === 'ask');
	other.send({ type: 'answer', id: 'r2', askId: ask.askId, answer: 'y' });
	await other.next(m => m.type === 'reply');
	assert.equal(core.state().threads[0]!.column, 'done');
});

test('a port already taken fails the start', async () => {
	const { port } = await served();
	const { dir } = fixture([]);
	const home = join(dir, 'home');
	mkdirSync(home);
	const core = new BoardCore(dir, { home });
	const hub = startHub(core, { build: 'test-build' });
	cleanups.push(() => core.stop(), () => hub.close());
	await assert.rejects(startWeb(hub, { port, token: () => 'x' }), /EADDRINUSE/);
});

test("a file that can't be read cuts its response short, and the server goes on", async () => {
	const { token, base, staticDir } = await served();
	// Found, then failing as it's read: as when a rebuild clears the page's files mid-request.
	writeFileSync(join(staticDir, 'locked.js'), 'x');
	chmodSync(join(staticDir, 'locked.js'), 0o000);
	const auth = { cookie: `oo_token=${token}` };
	await get(`${base}/locked.js`, auth).then(
		r => r.text(),
		() => undefined,
	);
	assert.equal((await get(`${base}/app.js`, auth)).status, 200);
});

test('a client that resets the connection while its upgrade is refused leaves the server running', async () => {
	const { token, base, port } = await served();
	for (let i = 0; i < 20; i++) {
		const raw = connect(port, '127.0.0.1');
		raw.on('error', () => {});
		await new Promise(resolve => raw.once('connect', resolve));
		raw.write('GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
		raw.resetAndDestroy();
	}
	await new Promise(resolve => setTimeout(resolve, 100));
	assert.equal((await get(`${base}/app.js`, { cookie: `oo_token=${token}` })).status, 200);
});
