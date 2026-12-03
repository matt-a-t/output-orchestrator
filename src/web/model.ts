// What the page shows of the board, worked out from the snapshot: pure, so it's tested in node like the rest.
// The terminal's equivalents (card.tsx, threads.ts) pull in node and Ink, so the few the page needs are here.

import type { Snapshot } from '../core/core.js';
import type { PrStatus } from '../prHost.js';
import type { Column, Message, Thread, Todo } from '../state.js';

/** The board's columns, left to right, then the two it hides unless asked. */
export const BOARD_COLUMNS = ['planned', 'active', 'polish', 'pr', 'followup', 'done'] as const satisfies readonly Column[];
export const HIDDEN_COLUMNS = ['ideas', 'archived'] as const satisfies readonly Column[];
export const ALL_COLUMNS: readonly Column[] = ['ideas', ...BOARD_COLUMNS, 'archived'];

export const COLUMN_NAMES: Record<Column, string> = {
	ideas: 'Ideas',
	planned: 'Planned',
	active: 'Active',
	polish: 'Polish',
	pr: 'PR',
	followup: 'Follow-up',
	done: 'Done',
	archived: 'Archived',
};

export type Tone = 'working' | 'waiting' | 'stopped' | 'muted' | 'alert' | 'info' | 'review' | 'ok';

/** A thread's claude, as its card's badge shows it (see card.tsx's claudeState). */
export type Badge = { mark: string; tone: Tone; meaning: string };

const BADGES = {
	working: { mark: '●', tone: 'working', meaning: 'working' },
	waiting: { mark: '‖', tone: 'waiting', meaning: 'needs you' },
	stopped: { mark: '✓', tone: 'stopped', meaning: 'stopped' },
	open: { mark: '○', tone: 'muted', meaning: 'open, no activity yet' },
	resumable: { mark: '↻', tone: 'muted', meaning: 'closed, resumable' },
	stalled: { mark: '↻', tone: 'alert', meaning: 'closed mid-work: wake it' },
	none: { mark: '', tone: 'muted', meaning: 'not started' },
} satisfies Record<string, Badge>;

/** The thread's claude window's name (tmux.ts's threadWindowName). */
const windowOf = (id: string) => `oo-${id}`;

export function badge(snapshot: Snapshot, t: Thread): Badge {
	const status = snapshot.statuses[t.id];
	if (snapshot.liveWindows.has(windowOf(t.id))) return status === 'working' || status === 'waiting' || status === 'stopped' ? BADGES[status] : BADGES.open;
	if (!t.sessionId) return BADGES.none;
	return status === 'interrupted' || status === 'working' ? BADGES.stalled : BADGES.resumable;
}

/** Whether the thread's claude window is open. */
export const claudeOpen = (snapshot: Snapshot, t: Thread) => snapshot.liveWindows.has(windowOf(t.id));

export type Mark = { text: string; tone: Tone; title: string };

export const undelivered = (inbox: Message[] = []) => inbox.filter(m => !m.delivered);

/** The threads `t` waits on that haven't landed yet. */
export function blockersOf(threads: Thread[], t: Thread): Thread[] {
	return (t.blockedBy ?? []).flatMap(id => threads.filter(b => b.id === id && b.column !== 'done' && b.column !== 'archived' && b.column !== 'followup'));
}

/** A card's alerts, as the terminal's first line has them, each with what it means for a long press. */
export function marks(snapshot: Snapshot, t: Thread): Mark[] {
	const working = claudeOpen(snapshot, t) && snapshot.statuses[t.id] === 'working';
	const job = snapshot.jobs.get(t.id);
	const merge = snapshot.merge[t.id];
	const messages = undelivered(t.inbox).length;
	const blockers = blockersOf(snapshot.state.threads, t).length;
	const all: (Mark | false)[] = [
		t.priority === 'high' && { text: '▲', tone: 'alert', title: 'high priority' },
		t.priority === 'low' && { text: '▽', tone: 'muted', title: 'low priority' },
		!!t.local && { text: 'LOCAL', tone: 'info', title: 'in Local' },
		!!job && { text: `⟳ ${job.label}`, tone: 'info', title: 'busy in the background' },
		snapshot.unreviewed.has(t.id) && !working && { text: '±', tone: 'review', title: 'changes to review' },
		blockers > 0 && { text: `⧗${blockers}`, tone: 'alert', title: `blocked by ${blockers}` },
		conflicting(merge) && { text: '⚡', tone: 'alert', title: 'PR has conflicts' },
		messages > 0 && { text: `✎${messages}`, tone: 'info', title: `${messages} message${messages === 1 ? '' : 's'} from other threads` },
		!!t.rebaseFrom && { text: '↺', tone: 'waiting', title: 'what it was stacked on merged: rebase it' },
	];
	return all.filter((m): m is Mark => !!m);
}

const conflicting = (merge: PrStatus | undefined) => merge?.mergeable === 'CONFLICTING' || merge?.mergeStateStatus === 'DIRTY';

/** The checkpoint being worked on or waiting for review, else the next not done (threads.ts's nextTodo, before merge). */
export function currentTodo(todos: Todo[] = []): number {
	const review = todos.findIndex(t => t.status === 'review');
	if (review !== -1) return review;
	const active = todos.findIndex(t => t.status === 'active');
	return active !== -1 ? active : todos.findIndex(t => t.status !== 'done' && !t.afterMerge);
}

export const TODO_MARKS: Record<Todo['status'], string> = { pending: '○', active: '▸', review: '●', done: '✓' };

/** A card's second line: checkpoints done and the current one, or the plan's first line. */
export function nextLine(t: Thread): string {
	const todos = t.todos ?? [];
	if (todos.length) {
		const done = todos.filter(x => x.status === 'done').length;
		const current = todos[currentTodo(todos)];
		return `${done}/${todos.length}${current ? ` ${TODO_MARKS[current.status]} ${current.subject}` : ''}`;
	}
	return planLine(t.plan);
}

/** The plan's first line that says something (not a heading's #s or a blank). */
export function planLine(plan: string): string {
	const line = plan
		.split('\n')
		.map(l => l.replace(/^#+\s*/, '').trim())
		.find(Boolean);
	return line ?? '';
}

/** The threads to show in `column`, in board order, of `project` if one is picked. */
export function threadsIn(snapshot: Snapshot, column: Column, project: string | null): Thread[] {
	return snapshot.state.threads.filter(t => t.column === column && (!project || t.project === project));
}

/** Where the Claude app opens the thread's claude through Remote Control, if it has a connection (see remotes). */
export function remoteUrl(remote: string | undefined): string | undefined {
	if (!remote) return undefined;
	// Claude Code keeps it as session_… or cse_…; the app's links take session_.
	return `https://claude.ai/code/${encodeURIComponent(remote.replace(/^cse_/, 'session_'))}`;
}

export type DiffLine = { text: string; kind: 'add' | 'del' | 'hunk' | 'meta' | 'context' };
export type DiffFile = { path: string; added: number; removed: number; lines: DiffLine[] };

/** `git diff`'s text a file at a time, its lines marked for colour, and each file's lines added and removed. */
export function parseDiff(diff: string): DiffFile[] {
	const files: DiffFile[] = [];
	let file: DiffFile | undefined;
	let inHunk = false;
	// `git diff` ends in a newline, which isn't a line of the last file.
	for (const text of diff.replace(/\n$/, '').split('\n')) {
		const start = text.match(/^diff --git a\/(.*) b\/(.*)$/);
		if (start) {
			file = { path: start[2]!, added: 0, removed: 0, lines: [] };
			files.push(file);
			inHunk = false;
			continue;
		}
		if (!file) continue;
		if (text.startsWith('@@')) {
			inHunk = true;
			file.lines.push({ text, kind: 'hunk' });
		} else if (!inHunk) {
			// rename from, new file mode, Binary files differ: said once, before the hunks.
			if (!/^(index |--- |\+\+\+ )/.test(text)) file.lines.push({ text, kind: 'meta' });
		} else if (text.startsWith('+')) {
			file.added++;
			file.lines.push({ text, kind: 'add' });
		} else if (text.startsWith('-')) {
			file.removed++;
			file.lines.push({ text, kind: 'del' });
		} else file.lines.push({ text, kind: text.startsWith('\\') ? 'meta' : 'context' });
	}
	return files;
}

/** Where the thread can move with ← and → from its column, if anywhere (into PR opens its PR). */
export function neighbours(column: Column): { left?: Column; right?: Column } {
	const columns: readonly Column[] = BOARD_COLUMNS;
	const at = columns.indexOf(column);
	if (at === -1) return {};
	return { left: columns[at - 1], right: columns[at + 1] };
}
