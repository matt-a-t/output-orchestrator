import assert from 'node:assert/strict';
import { test } from 'node:test';
import { github } from '../github.js';
import type { HookEvent } from '../status.js';
import { foldRemotes, prPollDue } from './polls.js';

test('a PR is checked on the first poll, then once its host allows another', () => {
	const every = 15 * 60_000;
	assert.ok(prPollDue(undefined, 0, every));
	assert.ok(!prPollDue(0, 60_000, every));
	assert.ok(!prPollDue(0, every - 60_000, every));
	// The minute poll lands a little early or late; that still counts as due.
	assert.ok(prPollDue(0, every - 1_000, every));
	assert.ok(prPollDue(0, 59_000, github.pollEvery));
});

test("each thread's Remote Control id is its claude's latest, gone once a later event has none or the session ends", () => {
	const e = (thread: string, event: string, remote?: string): HookEvent => ({ thread, event, ts: '', ...(remote && { remote }) });
	const none = {};
	// Nothing to say: the same object, so nothing redraws.
	assert.equal(foldRemotes(none, [e('1', 'Stop')]), none);
	const on = foldRemotes(none, [e('1', 'SessionStart'), e('1', 'UserPromptSubmit', 'session_a'), e('2', 'Stop', 'session_b')]);
	assert.deepEqual(on, { '1': 'session_a', '2': 'session_b' });
	assert.equal(foldRemotes(on, [e('1', 'Stop', 'session_a')]), on);
	// Remote Control turned off in thread 1's claude, and thread 2's ended.
	assert.deepEqual(foldRemotes(on, [e('1', 'Stop'), e('2', 'SessionEnd', 'session_b')]), {});
	// Reconnected, with a new id.
	assert.deepEqual(foldRemotes(on, [e('1', 'Stop'), e('1', 'UserPromptSubmit', 'session_c')]), { '1': 'session_c', '2': 'session_b' });
});
