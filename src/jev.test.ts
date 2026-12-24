import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askJev, JEV_MODEL } from './jev.js';
import { mockJev } from './testHelpers.js';

const INPUT = {
	plan: 'The plan',
	todos: [{ subject: 'first', status: 'done' as const }, { subject: 'second', status: 'pending' as const }],
	next: 1,
	commit: 'Add it',
	reply: 'Added it; we agreed to rename it next.',
};

test('Jev is sent the plan, checkpoints, commit message and last reply, with the key as its token', async t => {
	const calls = mockJev(t, 0.82);
	assert.equal(await askJev(INPUT), 0.82);
	assert.equal(calls.length, 1);
	const { url, auth, body } = calls[0]!;
	assert.deepEqual([url, auth, body.model], ['https://api.typesafe.ai/v1/systemone', 'Bearer test-key', JEV_MODEL]);
	assert.deepEqual(body.state, {
		plan: 'The plan',
		checkpoints: INPUT.todos,
		next_checkpoint: 'second',
		commit_message: 'Add it',
		claudes_last_reply: INPUT.reply,
	});
	assert.equal(body.questions.needs_conversation.type, 'noul');
});

test('a long plan keeps its start, and a long reply its end', async t => {
	const calls = mockJev(t, 0.1);
	await askJev({ ...INPUT, plan: `start${'x'.repeat(50_000)}`, reply: `${'x'.repeat(50_000)}end` });
	const { plan, claudes_last_reply: reply } = calls[0]!.body.state;
	assert.ok(plan.length === 20_000 && plan.startsWith('start'));
	assert.ok(reply.length === 6000 && reply.endsWith('end'));
});

test('without a key nothing is sent', async t => {
	const calls = mockJev(t, 0.1, { key: undefined });
	assert.deepEqual(await askJev(INPUT), { problem: 'TYPESAFE_API_KEY not set' });
	assert.equal(calls.length, 0);
});

test('anything but an answer in time is a problem, said without the key', async t => {
	const answers: [string, (signal: AbortSignal) => Response | Promise<Response>][] = [
		['TypeSafe refused the key', () => new Response('{}', { status: 401 })],
		['HTTP 529', () => new Response('busy', { status: 529 })],
		['unexpected answer', () => new Response('not json')],
		['unexpected answer', () => Response.json({ answers: {} })],
		['unexpected answer', () => Response.json({ answers: { needs_conversation: { type: 'noul', noul: 7 } } })],
		["couldn't reach it", () => Promise.reject(new TypeError('fetch failed: Bearer test-key'))],
		['took too long', signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))],
	];
	for (const [problem, answer] of answers) {
		await t.test(problem, async t => {
			mockJev(t, answer);
			// AbortSignal.timeout doesn't keep the process alive by itself.
			const alive = setTimeout(() => {}, 5000);
			assert.deepEqual(await askJev(INPUT, { timeout: 50 }), { problem });
			clearTimeout(alive);
		});
	}
});
