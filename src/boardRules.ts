// The board's rules about threads that both its clients need: the terminal (card.tsx, threads.ts) and the web
// page (web/model.ts). Pure, with type-only imports, so the page can bundle it; state.ts and threads.ts re-export
// what they always had from here, so the rest of oo imports them where it did.

import type { Message, State, Thread, Todo } from './state.js';
import type { Status } from './status.js';

export const COLUMNS = ['planned', 'active', 'polish', 'pr', 'followup', 'done'] as const;
// IDEAS (before Planned) shelves a thread worth keeping but not planned yet, ARCHIVED (after Done) one that's
// finished with. Both are hidden until I / A shows them, and their threads have no worktree or window.
export const ALL_COLUMNS = ['ideas', ...COLUMNS, 'archived'] as const;
export type Column = (typeof ALL_COLUMNS)[number];
export const hidden = (column: Column) => column === 'ideas' || column === 'archived';

export const COLUMN_LABELS: Record<Column, string> = {
	ideas: 'IDEAS',
	planned: 'PLANNED',
	active: 'ACTIVE',
	polish: 'POLISH',
	pr: 'PR',
	followup: 'FOLLOW-UP',
	done: 'DONE',
	archived: 'ARCHIVED',
};

/**
 * A thread's checkpoints: each is worked on (active), handed over (review), then approved and committed (done).
 * Ones `afterMerge` (deploying, queries against prod, verifying it, updating docs) wait for the PR to merge,
 * which moves the thread to Follow-up and wakes its claude for them.
 */
export const TODO_STATUSES = ['pending', 'active', 'review', 'done'] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
export const TODO_MARKS: Record<TodoStatus, string> = { pending: '○', active: '▸', review: '●', done: '✓' };

/**
 * A message's `from` is the sending thread's id, USER_SENDER for ones the board writes itself, or UNVERIFIED_SENDER
 * for `oo thread send` from outside any thread, which could be anyone (or any claude) with a shell.
 */
export const USER_SENDER = 'user';
export const UNVERIFIED_SENDER = 'unverified';

/** How soon a thread wants doing: each column shows high first and low last, in J/K order within each. */
export const PRIORITIES = ['high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
// How cards and `oo thread list` mark them: ▲ for high, ▽ for low.
export const PRIORITY_MARKS: Record<Priority, string> = { high: '▲', normal: '', low: '▽' };

/** The thread's priority, normal when it has none. */
export const priorityOf = (t: Thread): Priority => t.priority ?? 'normal';

/** The threads in the order a column shows them: high priority first and low last, keeping their order within each. */
export function byPriority(threads: Thread[]): Thread[] {
	const rank = (t: Thread) => PRIORITIES.indexOf(priorityOf(t));
	return threads.toSorted((a, b) => rank(a) - rank(b));
}

/**
 * A folder path as typed (` web / auth/ `) the way threads keep it (`web/auth`): each segment trimmed, empty ones
 * dropped. Undefined when nothing's left, which means no folder.
 */
export function normalizeFolder(text: string | undefined): string | undefined {
	const path = (text ?? '')
		.split('/')
		.map(segment => segment.trim())
		.filter(Boolean)
		.join('/');
	return path || undefined;
}

/** Whether `folder` is `path` or inside it; everything is inside the top level, ''. */
export const inFolder = (folder: string | undefined, path: string) => !path || folder === path || !!folder?.startsWith(`${path}/`);

/** Every folder IDEAS threads are filed in, with each of their parents, sorted: the choices for a folder picker. */
export function folders(threads: Thread[]): string[] {
	const paths = new Set<string>();
	for (const t of threads) {
		if (t.column !== 'ideas' || !t.folder) continue;
		const segments = t.folder.split('/');
		for (let i = 1; i <= segments.length; i++) paths.add(segments.slice(0, i).join('/'));
	}
	return [...paths].sort();
}

/**
 * The folder IDEAS shows when asked for `path`: it, or once nothing's filed there any more (its last idea refiled or
 * moved on), the nearest folder above it that's still in use, else the top ('').
 */
export function openFolder(threads: Thread[], path: string): string {
	const inUse = new Set(folders(threads));
	let open = path;
	while (open && !inUse.has(open)) open = open.split('/').slice(0, -1).join('/');
	return open;
}

/** A folder IDEAS shows inside the one it's viewing: its path, last segment and how many ideas it holds, nested ones too. */
export type FolderRow = { folder: string; name: string; count: number };
export const isFolderRow = (row: Thread | FolderRow): row is FolderRow => !('id' in row);

/**
 * What IDEAS shows at `path` ('' for the top): the folders directly inside it, by name, then the ideas filed right
 * there, in priority order. A folder exists only while some idea is filed in it, or in a folder inside it.
 */
export function folderRows(threads: Thread[], path: string): (Thread | FolderRow)[] {
	const ideas = threads.filter(t => t.column === 'ideas' && inFolder(t.folder, path));
	const here = ideas.filter(t => (t.folder ?? '') === path);
	const counts = new Map<string, number>();
	for (const t of ideas) {
		if ((t.folder ?? '') === path) continue;
		const rest = path ? t.folder!.slice(path.length + 1) : t.folder!;
		const name = rest.split('/')[0]!;
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const subfolders = [...counts]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, count]) => ({ folder: path ? `${path}/${name}` : name, name, count }));
	return [...subfolders, ...byPriority(here)];
}

export function threadWindowName(threadId: string): string {
	return `oo-${threadId}`;
}

/** A plan's first non-blank line, without markdown's heading marks (a "#61" that starts a heading's text stays). */
export function planLine(plan: string): string {
	for (const line of plan.split('\n')) {
		const text = line.trim().replace(/^#+\s+/, '');
		if (text) return text;
	}
	return '';
}

/** How many of the todos are done, as `3/7`. */
export function todoProgress(todos: Todo[]): string {
	return `${todos.filter(t => t.status === 'done').length}/${todos.length}`;
}

/** The first checkpoint to work on, -1 for none: after-merge ones wait until `isMerged`. */
export function nextTodo(todos: Todo[], isMerged: boolean): number {
	return todos.findIndex(t => t.status !== 'done' && (isMerged || !t.afterMerge));
}

/** The checkpoint a card shows: the one handed over for review (it's waiting on you), else the next to do. */
export function shownTodo(todos: Todo[]): number {
	const review = todos.findIndex(t => t.status === 'review');
	return review !== -1 ? review : nextTodo(todos, false);
}

/** The messages not yet put to the thread's claude. */
export function undelivered(inbox: Message[] = []): Message[] {
	return inbox.filter(m => !m.delivered);
}

/** Who sent a message, for the user: you, unverified or #id. */
export function senderLabel(from: string): string {
	return from === USER_SENDER ? 'you' : from === UNVERIFIED_SENDER ? 'unverified' : `#${from}`;
}

// Its code is in by Follow-up, so what waited on it can go ahead.
export const finished = (t: Thread) => t.column === 'followup' || t.column === 'done' || t.column === 'archived';

/** The threads `thread` still waits on: ones in its blockedBy that exist and aren't merged or archived. */
export function blockers(state: Pick<State, 'threads'>, thread: Thread): Thread[] {
	return (thread.blockedBy ?? []).flatMap(id => state.threads.find(t => t.id === id && !finished(t)) ?? []);
}

/** The states of a thread's claude its badge shows, and their marks. */
export const CLAUDE_MARKS = { working: '●', waiting: '‖', stopped: '✓', open: '○', resumable: '↻', stalled: '↻', none: ' ' } as const;
export type ClaudeState = keyof typeof CLAUDE_MARKS;

/**
 * Closed while claude was still working, e.g. its window was killed. Still working with no window
 * covers a claude killed too hard to report SessionEnd.
 */
export const isStalled = (live: boolean, status: Status | undefined) => !live && (status === 'interrupted' || status === 'working');

/** Its claude's state: its window's status while one is open, else whether it can be resumed (or woken, `stalled`). */
export function claudeStateOf(live: boolean, status: Status | undefined, resumable: boolean, stalled: boolean): ClaudeState {
	if (live) return status === 'working' || status === 'waiting' || status === 'stopped' ? status : 'open';
	return resumable ? (stalled ? 'stalled' : 'resumable') : 'none';
}
