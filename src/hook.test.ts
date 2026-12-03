import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execa } from 'execa';

const HOOK = new URL('./hook.ts', import.meta.url).pathname;

/** Run the claude hook as Claude Code does (plain node, the event on stdin), with its own home; the line it wrote. */
async function hookLine(env: Record<string, string>) {
	const home = mkdtempSync(join(tmpdir(), 'oo-hook-'));
	const input = JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', transcript_path: '/t.jsonl', cwd: '/work' });
	const { CLAUDE_CODE_BRIDGE_SESSION_ID: _, ...rest } = process.env;
	await execa(process.execPath, [HOOK], { input, env: { ...rest, HOME: home, OO_THREAD_ID: '7', ...env }, extendEnv: false });
	const lines = readFileSync(join(home, '.local', 'share', 'output-orchestrator', 'events.jsonl'), 'utf8').trim().split('\n');
	assert.equal(lines.length, 1);
	return JSON.parse(lines[0]!) as Record<string, unknown>;
}

test("the hook records the session's Remote Control id while it has one", async () => {
	const line = await hookLine({ CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_abc' });
	assert.equal(line.remote, 'session_abc');
	assert.deepEqual([line.thread, line.event, line.session, line.cwd], ['7', 'Stop', 's1', '/work']);
});

test('without Remote Control the line has no remote at all', async () => {
	const line = await hookLine({});
	assert.ok(!('remote' in line));
	assert.equal(line.event, 'Stop');
});
