import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Snapshot } from '../core/core.js';
import type { Thread } from '../state.js';
import { blockers, shownTodo } from '../boardRules.js';
import { badge, columnHash, folderHash, ideaRows, marks, neighbours, nextLine, parseDiff, parseRoute, remoteUrl, threadsIn, toneOf } from './model.js';

const thread = (id: string, more: Partial<Thread> = {}): Thread => ({ id, title: `t${id}`, plan: '', project: 'p', column: 'active', createdAt: '', updatedAt: '', ...more });

function snapshot(threads: Thread[], more: Partial<Snapshot> = {}): Snapshot {
	return {
		state: { version: 1, projects: [], threads },
		statuses: {},
		liveWindows: new Set(),
		runs: new Map(),
		unreviewed: new Set(),
		merge: {},
		jobs: new Map(),
		ports: new Map(),
		remotes: {},
		...more,
	};
}

test("a card's badge: its open claude's status, else whether it can be resumed, or woken after stopping mid-work", () => {
	const t = thread('1', { sessionId: 's' });
	assert.equal(badge(snapshot([t], { liveWindows: new Set(['oo-1']), statuses: { '1': 'working' } }), t).mark, '●');
	assert.equal(badge(snapshot([t], { liveWindows: new Set(['oo-1']), statuses: { '1': 'waiting' } }), t).tone, 'waiting');
	assert.equal(badge(snapshot([t], { liveWindows: new Set(['oo-1']) }), t).meaning, 'open, no activity yet');
	assert.equal(badge(snapshot([t], { statuses: { '1': 'stopped' } }), t).meaning, 'closed, resumable');
	assert.equal(badge(snapshot([t], { statuses: { '1': 'interrupted' } }), t).tone, 'alert');
	assert.equal(badge(snapshot([thread('2')]), thread('2')).mark, '');
});

test("a card's marks: review, blockers, conflicts, messages, its job and Local", () => {
	const blocker = thread('2');
	const t = thread('1', { local: true, blockedBy: ['2', '3'], inbox: [{ from: '2', text: 'hi', ts: '', delivered: false }], priority: 'high' });
	const done = thread('3', { column: 'done' });
	const s = snapshot([t, blocker, done], {
		unreviewed: new Set(['1']),
		merge: { '1': { state: 'OPEN', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } },
		jobs: new Map([['1', { label: 'waking', kind: 'wake' }]]),
	});
	assert.deepEqual(
		marks(s, t).map(m => m.text),
		['▲', 'LOCAL', '⟳ waking', '±', '⧗1', '⚡', '✎1'],
	);
	// Its changes aren't flagged while claude's still making them.
	const working = { ...s, liveWindows: new Set(['oo-1']), statuses: { '1': 'working' as const } };
	assert.ok(!marks(working, t).some(m => m.text === '±'));
	assert.deepEqual(blockers(s.state, t), [blocker]);
});

test("a card's second line: checkpoints done and the current one, or the plan's first line", () => {
	const todos = [
		{ subject: 'One', status: 'done' as const },
		{ subject: 'Two', status: 'pending' as const },
		{ subject: 'Three', status: 'review' as const },
	];
	// The one waiting for review comes before the one to do next.
	assert.equal(nextLine(thread('1', { todos })), '1/3 ● Three');
	assert.equal(shownTodo([{ subject: 'a', status: 'done' }, { subject: 'b', status: 'pending', afterMerge: true }]), -1);
	assert.equal(nextLine(thread('1', { plan: '# Phase 3\n\nThe rest' })), 'Phase 3');
	// A "#61" that starts the plan is the ticket, not a heading (boardRules.ts's planLine, as the terminal's card).
	assert.equal(nextLine(thread('1', { plan: '\n\n#61 Rework it' })), '#61 Rework it');
});

test('the threads of a column, of one project if picked, in board order: high priority first, low last', () => {
	const threads = [thread('1', { priority: 'low' }), thread('2', { project: 'q' }), thread('3', { column: 'pr' }), thread('4', { priority: 'high' })];
	assert.deepEqual(
		threadsIn(snapshot(threads), 'active', null).map(t => t.id),
		['4', '2', '1'],
	);
	assert.deepEqual(
		threadsIn(snapshot(threads), 'active', 'q').map(t => t.id),
		['2'],
	);
});

test('the Remote Control link, from the id Claude Code keeps, while its claude is open', () => {
	const t = thread('1');
	const open = (remote?: string) => snapshot([t], { liveWindows: new Set(['oo-1']), remotes: remote ? { '1': remote } : {} });
	assert.equal(remoteUrl(open(), t), undefined);
	assert.equal(remoteUrl(open('session_abc'), t), 'https://claude.ai/code/session_abc');
	assert.equal(remoteUrl(open('cse_abc'), t), 'https://claude.ai/code/session_abc');
	// Its window closed without SessionEnd (idle close): the id it kept is no use.
	assert.equal(remoteUrl(snapshot([t], { remotes: { '1': 'session_abc' } }), t), undefined);
});

test("a diff a file at a time, its lines marked, and each file's count of lines added and removed", () => {
	const diff = [
		'diff --git a/src/a.ts b/src/a.ts',
		'index 111..222 100644',
		'--- a/src/a.ts',
		'+++ b/src/a.ts',
		'@@ -1,3 +1,3 @@',
		' keep',
		'-old',
		'+new',
		'+more',
		'\\ No newline at end of file',
		'diff --git a/img.png b/img.png',
		'new file mode 100644',
		'Binary files /dev/null and b/img.png differ',
		'',
	].join('\n');
	const files = parseDiff(diff);
	assert.deepEqual(
		files.map(f => [f.path, f.added, f.removed]),
		[
			['src/a.ts', 2, 1],
			['img.png', 0, 0],
		],
	);
	assert.deepEqual(
		files[0]!.lines.map(l => l.kind),
		['hunk', 'context', 'del', 'add', 'add', 'meta'],
	);
	assert.deepEqual(
		files[1]!.lines.map(l => l.text),
		['new file mode 100644', 'Binary files /dev/null and b/img.png differ'],
	);
	assert.deepEqual(parseDiff(''), []);
});

test('← and → move along the board; Done is the end, and the hidden columns have neither', () => {
	assert.deepEqual(neighbours('planned'), { left: undefined, right: 'active' });
	assert.deepEqual(neighbours('polish'), { left: 'active', right: 'pr' });
	assert.deepEqual(neighbours('done'), { left: 'followup', right: undefined });
	assert.deepEqual(neighbours('archived'), {});
});

test("a status line's tone, as the terminal colours it", () => {
	assert.deepEqual(
		['✗ failed', '⚠ refused', 'Moved #1'].map(toneOf),
		['alert', 'waiting', 'ok'],
	);
});

test("a git-quoted path, and one with \" b/\" in it, keep their names", () => {
	const diff = ['diff --git "a/sp ace\\t.txt" "b/sp ace\\t.txt"', '--- "a/sp ace\\t.txt"', '+++ "b/sp ace\\t.txt"', '@@ -1 +1 @@', '-a', '+b', 'diff --git a/x b/y b/x b/y', '--- a/x b/y', '+++ b/x b/y', '@@ -1 +1 @@', '+c', ''].join('\n');
	assert.deepEqual(
		parseDiff(diff).map(f => [f.path, f.added, f.removed]),
		[
			['sp ace\t.txt', 1, 1],
			['x b/y', 1, 0],
		],
	);
});

test('parseRoute reads Ideas folders from the rest of the path, and folderHash writes them', () => {
	assert.deepEqual(parseRoute('#/active', 'pr'), { view: 'board', column: 'active', folder: '' });
	assert.deepEqual(parseRoute('', 'pr'), { view: 'board', column: 'pr', folder: '' });
	assert.deepEqual(parseRoute('#/ideas', 'pr'), { view: 'board', column: 'ideas', folder: '' });
	assert.deepEqual(parseRoute('#/ideas/web/auth', 'pr'), { view: 'board', column: 'ideas', folder: 'web/auth' });
	assert.deepEqual(parseRoute('#/ideas/web//a%20b/', 'pr'), { view: 'board', column: 'ideas', folder: 'web/a b' });
	assert.deepEqual(parseRoute('#/ideas/100%', 'pr'), { view: 'board', column: 'ideas', folder: '100%' });
	// Only Ideas has folders.
	assert.deepEqual(parseRoute('#/active/web', 'pr'), { view: 'board', column: 'active', folder: '' });
	assert.deepEqual(parseRoute('#/t/12', 'pr'), { view: 'thread', id: '12' });
	assert.deepEqual(parseRoute('#/t/12/diff/thread', 'pr'), { view: 'diff', id: '12', kind: 'thread' });

	assert.equal(folderHash(''), '#/ideas');
	assert.equal(folderHash('web/a b'), '#/ideas/web/a%20b');
	assert.deepEqual(parseRoute(folderHash('a#b/c?d'), 'pr'), { view: 'board', column: 'ideas', folder: 'a#b/c?d' });
	assert.equal(columnHash('active', 'web'), '#/active');
	assert.equal(columnHash('ideas', 'web'), '#/ideas/web');
	assert.equal(columnHash('ideas'), '#/ideas');
});

test('ideaRows shows the folder asked for, of the project picked, falling back up once it empties', () => {
	const s = snapshot([
		thread('1', { column: 'ideas', folder: 'web/auth' }),
		thread('2', { column: 'ideas', folder: 'web' }),
		thread('3', { column: 'ideas' }),
		thread('4', { column: 'ideas', folder: 'cli', project: 'q' }),
		thread('5', { column: 'planned', folder: 'web/sso' }),
	]);
	const ids = (rows: ReturnType<typeof ideaRows>['rows']) => rows.map(r => ('id' in r ? `#${r.id}` : `${r.name}(${r.count})`));
	assert.deepEqual(ids(ideaRows(s, null, '').rows), ['cli(1)', 'web(2)', '#3']);
	assert.deepEqual(ids(ideaRows(s, 'p', '').rows), ['web(2)', '#3']);
	assert.deepEqual(ideaRows(s, null, 'web').path, 'web');
	assert.deepEqual(ids(ideaRows(s, null, 'web').rows), ['auth(1)', '#2']);
	// Nothing's in web/sso (#5 is Planned), so Ideas shows web; nothing of q's is in web, so the top.
	assert.equal(ideaRows(s, null, 'web/sso').path, 'web');
	assert.equal(ideaRows(s, 'q', 'web/auth').path, '');
});
