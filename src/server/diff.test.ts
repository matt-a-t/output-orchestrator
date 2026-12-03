// The diff op, which gives the web page what d and D show in the terminal's viewer.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, type TestContext } from 'node:test';
import { BoardCore } from '../core/core.js';
import type { Thread } from '../state.js';
import { fakeTmux, git, gitFixture } from '../testHelpers.js';
import { MAX_DIFF_BYTES, type Diffed } from './commands.js';
import { startHub } from './hub.js';
import type { Reply, ServerMessage, ServerRequest } from './wire.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An imported thread working in the project's checkout, on branch `work` one commit past main, and a way to send it ops. */
async function threadOnBranch(t: TestContext, thread: Partial<Thread> = {}) {
	fakeTmux(t);
	const { dir, project } = await gitFixture([]);
	await git(project, 'config', 'user.name', 't');
	await git(project, 'config', 'user.email', 't@t');
	await git(project, 'checkout', '-q', '-b', 'work');
	writeFileSync(join(project, 'feature.txt'), 'the feature\n');
	await git(project, 'add', 'feature.txt');
	await git(project, 'commit', '-q', '-m', 'Add the feature');
	const home = join(dir, 'home');
	mkdirSync(home);
	const core = new BoardCore(dir, { home });
	core.setState(s => ({
		...s,
		threads: [{ id: '1', title: 'The feature', plan: '', project: 'p', column: 'active', cwd: project, branch: 'work', base: 'main', createdAt: '', updatedAt: '', ...thread }],
	}));
	const hub = startHub(core, { build: 'test' });
	cleanups.push(() => core.stop(), () => hub.close());
	let n = 0;
	const send = (request: ServerRequest) =>
		new Promise<Reply>(resolve => {
			const id = `r${++n}`;
			const client = hub.attach({
				send: line => {
					const message = JSON.parse(line) as ServerMessage;
					if (message.type !== 'reply' || message.id !== id) return;
					client.drop();
					resolve(message.response);
				},
				close: () => {},
			});
			client.receive({ type: 'request', id, request });
		});
	const diff = async (kind: 'step' | 'thread') => {
		const reply = await send({ op: 'diff', thread: '1', kind });
		assert.equal(reply.ok, true, reply.message);
		return reply.data as Diffed;
	};
	return { project, send, diff };
}

test("the step's diff and the thread's, with claude's last reply, without colour", async t => {
	const transcript = join(mkdtempSync(join(tmpdir(), 'oo-transcript-')), 'session.jsonl');
	writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Done with it.' }] } })}\n`);
	const { project, diff } = await threadOnBranch(t, { transcriptPath: transcript });
	writeFileSync(join(project, 'step.txt'), 'new\n');

	const step = await diff('step');
	assert.ok(!step.empty);
	assert.match(step.diff, /step\.txt/);
	assert.match(step.diff, /^\+new$/m);
	// Only what's uncommitted: the step, not the thread.
	assert.doesNotMatch(step.diff, /feature\.txt/);
	assert.equal(step.truncated, false);
	assert.equal(step.response, 'Done with it.');

	const whole = await diff('thread');
	assert.ok(!whole.empty);
	assert.match(whole.diff, /feature\.txt/);
	assert.match(whole.diff, /step\.txt/);
	assert.doesNotMatch(whole.diff, /\x1b\[/);
});

test('an empty step names the checkpoint approving it would tick off', async t => {
	const { diff } = await threadOnBranch(t, { todos: [{ subject: 'Done', status: 'done' }, { subject: 'The step', status: 'review' }] });
	assert.deepEqual(await diff('step'), { empty: true, todo: 'The step' });
	// The thread's own commit is still there to show.
	assert.equal((await diff('thread')).empty, false);
});

test('an empty step with no checkpoint to tick off says only that', async t => {
	const { diff } = await threadOnBranch(t);
	assert.deepEqual(await diff('step'), { empty: true });
});

test('a diff too big for a phone is cut at a line within its bytes, and says so', async t => {
	const { project, diff } = await threadOnBranch(t);
	// Three bytes a character: counted in characters, it would be three times the size.
	writeFileSync(join(project, 'big.txt'), Array.from({ length: 5000 }, (_, i) => `line ${i} ${'語'.repeat(80)}`).join('\n'));
	const big = await diff('step');
	assert.ok(!big.empty);
	assert.equal(big.truncated, true);
	const bytes = Buffer.byteLength(big.diff);
	assert.ok(bytes <= MAX_DIFF_BYTES && bytes > MAX_DIFF_BYTES - 1000, `${bytes} bytes`);
	assert.ok(big.diff.endsWith('\n') && !big.diff.includes('\uFFFD'));
	assert.match(big.diff, /big\.txt/);
});

test('a thread that isn’t there is said so', async t => {
	const { send } = await threadOnBranch(t);
	const missing = await send({ op: 'diff', thread: '9', kind: 'step' });
	assert.deepEqual([missing.ok, missing.message, missing.data], [false, '✗ No thread #9', undefined]);
});
