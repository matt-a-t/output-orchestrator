import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { BoardCore } from '../core/core.js';
import { loadState, type Thread } from '../state.js';
import type { Status } from '../status.js';
import { fakeCommand, git, gitFixture, mockJev } from '../testHelpers.js';
import { threadWindowName } from '../tmux.js';
import { compactBox, compactPrompt, jevBox, startCompactions } from './compact.js';
import { startMessageDelivery } from './messages.js';
import { commitStep } from './review.js';

const WINDOW = threadWindowName('1');
const TODOS = [
	{ subject: 'first', status: 'review' as const },
	{ subject: 'second', status: 'pending' as const },
];
const APPROVED = /^The user approved and committed your step "first" \(commit: Add it\)\..*Move on to the next checkpoint: 2\. second\./;

async function until(ready: () => boolean) {
	for (let waited = 0; !ready(); waited += 20) {
		if (waited > 5000) throw new Error('timed out');
		await new Promise(resolve => setTimeout(resolve, 20));
	}
}
const pause = () => new Promise(resolve => setTimeout(resolve, 200));

/** A core (not started) with a thread whose step is staged for review, and claude open (unless `open` is false) in a fake tmux. */
async function setup(t: TestContext, { status = 'stopped' as Status, open = true, thread = {} as Partial<Thread> } = {}) {
	const answers = (open: boolean) => ({
		'list-windows': { stdout: open ? WINDOW : '' },
		'list-panes': { stdout: '%1\t' },
		'load-buffer': {},
		'paste-buffer': {},
		'send-keys': {},
	});
	const tmux = fakeCommand(t, 'tmux', answers(open));
	const { dir, project } = await gitFixture([]);
	await git(project, 'config', 'user.name', 't');
	await git(project, 'config', 'user.email', 't@t');
	writeFileSync(join(project, 'new.txt'), 'new\n');
	await git(project, 'add', '-A');
	const transcriptPath = join(dir, 's1.jsonl');
	/** The transcript's last entry: a turn, or a compaction, just now or `ago` ms before. */
	const transcript = (last: 'turn' | 'compacted', ago = 0) => {
		const timestamp = new Date(Date.now() - ago).toISOString();
		const usage = { input_tokens: 100_000, cache_creation: { ephemeral_1h_input_tokens: 1 } };
		writeFileSync(transcriptPath, `${JSON.stringify(last === 'turn' ? { type: 'assistant', timestamp, message: { usage } } : { type: 'system', subtype: 'compact_boundary', timestamp })}\n`);
	};
	transcript('turn', 60_000);
	mkdirSync(join(dir, 'home'));
	const newCore = () => new BoardCore(dir, { home: join(dir, 'home') });
	const core = newCore();
	core.setState(s => ({
		...s,
		threads: [{ id: '1', title: 't', plan: '', project: 'p', column: 'active', cwd: project, branch: 'main', createdAt: '', updatedAt: '', todos: TODOS, sessionId: 's1', transcriptPath, ...thread }],
	}));
	const live = (status: Status) => core.setLive({ statuses: { '1': status }, liveWindows: new Set([WINDOW]) });
	live(status);
	const said: string[] = [];
	core.onSay(message => said.push(message));
	const now = () => core.state().threads[0]!;
	const approve = () => commitStep(core.board, project, now(), { message: 'Add it', notes: '', compact: true });
	const start = (c = core, timeout = 60_000) => t.after(startCompactions(c, { every: 20, settle: 20, timeout }));
	return { core, newCore, tmux, transcript, live, said, now, approve, start, close: () => tmux.answer(answers(false)) };
}

test('approving a step compacts claude, then tells it to go on once the transcript shows it', async t => {
	const { tmux, transcript, now, approve, start, said } = await setup(t);
	start();
	await approve();
	assert.match(said.at(-1)!, /^Committed step on main · ✓ first · compacting claude, then telling it$/);
	assert.equal(tmux.inputs().length, 1);
	assert.match(tmux.inputs()[0]!, /^\/compact .*Next is checkpoint 2: second$/);
	await pause();
	// Not told while it's still compacting.
	assert.equal(tmux.inputs().length, 1);
	assert.match(now().afterCompact!.prompt, APPROVED);
	transcript('compacted');
	await until(() => !now().afterCompact);
	assert.equal(tmux.inputs().length, 2);
	assert.match(tmux.inputs()[1]!, APPROVED);
	assert.equal(now().inbox, undefined);
	assert.equal(said.at(-1), "Compacted #1's claude · told claude");
});

test('a compaction that takes too long is given up on, and claude told anyway', async t => {
	const { core, tmux, now, approve, start, said } = await setup(t);
	start(core, 100);
	await approve();
	await until(() => !now().afterCompact);
	assert.match(tmux.inputs()[1]!, APPROVED);
	assert.equal(said.at(-1), "⚠ #1's claude wasn't compacted · told claude");
});

test('a claude closed or given something else while it compacts finds the approval in its inbox', async t => {
	for (const how of ['closed', 'working'] as const) {
		await t.test(how, async t => {
			const { tmux, now, approve, start, live, close } = await setup(t);
			start();
			await approve();
			if (how === 'closed') close();
			else live('working');
			await until(() => !now().afterCompact);
			assert.equal(tmux.inputs().length, 1);
			assert.match(now().inbox![0]!.text, APPROVED);
			assert.equal(now().inbox![0]!.delivered, false);
		});
	}
});

test('a busy claude is not compacted: the approval waits in its inbox', async t => {
	const { tmux, now, approve, said } = await setup(t, { status: 'working' });
	await approve();
	assert.equal(tmux.inputs().length, 0);
	assert.equal(now().afterCompact, undefined);
	assert.match(now().inbox![0]!.text, APPROVED);
	assert.match(said.at(-1)!, /claude hears it when its turn ends, not compacted$/);
});

test('the last step has nothing to compact for', async t => {
	const { tmux, now, approve } = await setup(t, { thread: { todos: [TODOS[0]!] } });
	await approve();
	assert.equal(now().afterCompact, undefined);
	assert.deepEqual(tmux.inputs(), []);
});

test('a server restarted mid-compaction still tells claude, not waiting on one it was only waking', async t => {
	for (const how of ['compacting', 'waking'] as const) {
		await t.test(how, async t => {
			const { core, newCore, tmux, transcript, start } = await setup(t, {
				thread: { afterCompact: { prompt: 'go on', ...(how === 'compacting' && { sentAt: Date.now() }) } },
			});
			core.stop();
			assert.equal(loadState(core.file).threads[0]!.afterCompact!.prompt, 'go on');
			const next = newCore();
			next.setLive({ statuses: { '1': 'stopped' }, liveWindows: new Set([WINDOW]) });
			start(next);
			if (how === 'compacting') {
				await pause();
				assert.deepEqual(tmux.inputs(), []);
				transcript('compacted');
			}
			await until(() => !next.state().threads[0]!.afterCompact);
			assert.deepEqual(tmux.inputs(), ['go on']);
		});
	}
});

test('messages, and a second approval, wait until claude has been told of the first', async t => {
	const message = { from: '2', text: 'hello', ts: '2026-12-24T00:00:00Z', delivered: false };
	const { core, tmux, transcript, now, start } = await setup(t, { thread: { inbox: [message], afterCompact: { prompt: 'go on', sentAt: Date.now() } } });
	t.after(startMessageDelivery(core));
	start();
	await commitStep(core.board, now().cwd!, now(), { message: 'Add it', notes: '', compact: false });
	await pause();
	assert.deepEqual(tmux.inputs(), []);
	assert.equal(now().inbox!.length, 2);
	transcript('compacted');
	await until(() => tmux.inputs().length === 2);
	assert.equal(tmux.inputs()[0], 'go on');
	assert.match(tmux.inputs()[1]!, /hello\n.*The user approved and committed your step "first"/s);
	await until(() => now().inbox!.every(m => m.delivered));
});

test('a closed claude that does not wake finds the approval in its inbox', async t => {
	// Active elsewhere just now, as far as its transcript says, so it asks whether to resume anyway, with nobody to answer.
	const { core, tmux, now, approve, said } = await setup(t, { open: false });
	core.setLive({ statuses: {}, liveWindows: new Set() });
	await approve();
	assert.ok(said.some(m => /waking claude to compact, then hear it$/.test(m)), said.join('\n'));
	await until(() => !now().afterCompact);
	assert.match(now().inbox![0]!.text, APPROVED);
	assert.deepEqual(tmux.inputs(), []);
});

test('the compact prompt is one short line, for claude to take it as a command', () => {
	const prompt = compactPrompt([{ subject: `a\nb ${'x'.repeat(1000)}`, status: 'pending' }], 0);
	assert.ok(!prompt.includes('\n'));
	assert.ok(prompt.length < 600, `${prompt.length}`);
});

test('the checkbox starts on for a big conversation not yet compacted, and is only there with a next step to go on to', async t => {
	const { now, transcript } = await setup(t);
	assert.deepEqual(compactBox(now()), { on: true, label: 'compact first (100k tokens)' });
	const small = join(now().cwd!, 'small.jsonl');
	writeFileSync(small, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { usage: { input_tokens: 49_000 } } }));
	assert.deepEqual(compactBox({ ...now(), transcriptPath: small }), { on: false, label: 'compact first (49k tokens)' });
	assert.equal(compactBox({ ...now(), todos: [TODOS[0]!] }), undefined);
	// What's left waits for the merge, so claude is told to stop.
	assert.equal(compactBox({ ...now(), todos: [TODOS[0]!, { ...TODOS[1]!, afterMerge: true }] }), undefined);
	assert.equal(compactBox({ ...now(), transcriptPath: undefined }), undefined);
	assert.equal(compactBox({ ...now(), afterCompact: { prompt: 'go on' } }), undefined);
	transcript('compacted');
	assert.deepEqual(compactBox(now()), { on: false, label: 'compact first (~20k tokens, already compacted)' });
});

test('Jev starts the checkbox off when the next step likely needs the conversation, and leaves it on otherwise', async t => {
	const { now } = await setup(t, { thread: { plan: 'The plan', drafts: { commit: 'Add it' } } });
	const box = compactBox(now())!;
	const asked = async (t: TestContext, answer: Parameters<typeof mockJev>[1]) => {
		const calls = mockJev(t, answer);
		return { box: await jevBox(box, now()), calls };
	};
	await t.test('needed', async t => {
		const { box, calls } = await asked(t, 0.82);
		assert.deepEqual(box, { on: false, label: 'compact first (100k tokens) · Jev: next step likely needs this conversation (82%)' });
		// The step being approved is sent as done.
		assert.deepEqual(calls[0]!.body.state, { plan: 'The plan', checkpoints: [{ subject: 'first', status: 'done' }, { subject: 'second', status: 'pending' }], next_checkpoint: 'second', commit_message: 'Add it' });
	});
	await t.test('on the threshold', async t => assert.equal((await asked(t, 0.5)).box.on, false));
	await t.test('not needed', async t => {
		assert.deepEqual((await asked(t, 0.1)).box, { on: true, label: "compact first (100k tokens) · Jev: next step likely doesn't need this conversation (90%)" });
	});
	await t.test('no answer', async t => {
		assert.deepEqual((await asked(t, () => new Response('', { status: 500 }))).box, { on: true, label: "compact first (100k tokens) · Jev didn't answer: HTTP 500" });
	});
});
