// What the page shows of the board, worked out from the snapshot: pure, so it's tested in node like the rest. The
// rules it shares with the terminal's board (columns, badges, blockers, checkpoints) are boardRules.ts's.

import { ALL_COLUMNS, blockers, byPriority, claudeStateOf, CLAUDE_MARKS, COLUMNS, folderRows, isStalled, normalizeFolder, openFolder, planLine, shownTodo, threadWindowName, TODO_MARKS, todoProgress, undelivered, type ClaudeState, type Column, type FolderRow } from '../boardRules.js';
import type { Snapshot } from '../core/core.js';
import { messageColor } from '../errors.js';
import type { PrStatus } from '../prHost.js';
import type { Thread } from '../state.js';
import { splitPatch } from '../viewerModel.js';
import type { DiffKind } from './nav.js';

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

/** A status line's tone, as the terminal colours it (errors.ts's messageColor): ✗ failed, ⚠ refused, else fine. */
export const toneOf = (message: string): Tone => ({ red: 'alert', yellow: 'waiting', green: 'ok' } as const)[messageColor(message)];

/** A thread's claude, as its card's badge shows it (see card.tsx's claudeState). */
export type Badge = { mark: string; tone: Tone; meaning: string };

const BADGES: Record<ClaudeState, Omit<Badge, 'mark'>> = {
	working: { tone: 'working', meaning: 'working' },
	waiting: { tone: 'waiting', meaning: 'needs you' },
	stopped: { tone: 'stopped', meaning: 'stopped' },
	open: { tone: 'muted', meaning: 'open, no activity yet' },
	resumable: { tone: 'muted', meaning: 'closed, resumable' },
	stalled: { tone: 'alert', meaning: 'closed mid-work: wake it' },
	none: { tone: 'muted', meaning: 'not started' },
};

/** Whether the thread's claude window is open. */
export const claudeOpen = (snapshot: Snapshot, t: Thread) => snapshot.liveWindows.has(threadWindowName(t.id));

/** Whether its claude is open and working, so its changes aren't ready to review yet and there's nothing to wake. */
export const claudeWorking = (snapshot: Snapshot, t: Thread) => claudeOpen(snapshot, t) && snapshot.statuses[t.id] === 'working';

export function badge(snapshot: Snapshot, t: Thread): Badge {
	const live = claudeOpen(snapshot, t);
	const status = snapshot.statuses[t.id];
	// Resumable by its session; the terminal also checks its transcript is still there, which the page can't.
	const state = claudeStateOf(live, status, !!t.sessionId, isStalled(live, status));
	return { mark: CLAUDE_MARKS[state].trim(), ...BADGES[state] };
}

export type Mark = { text: string; tone: Tone; title: string };

/** Whether the thread's PR has conflicts, as its card's ⚡ says. */
export const hasConflicts = (merge: PrStatus | undefined) => merge?.mergeable === 'CONFLICTING';

/** A card's alerts, as the terminal's first line has them, each with what it means for a long press. */
export function marks(snapshot: Snapshot, t: Thread): Mark[] {
	const job = snapshot.jobs.get(t.id);
	const messages = undelivered(t.inbox).length;
	const blocked = blockers(snapshot.state, t).length;
	const all: (Mark | false)[] = [
		t.priority === 'high' && { text: '▲', tone: 'alert', title: 'high priority' },
		t.priority === 'low' && { text: '▽', tone: 'muted', title: 'low priority' },
		!!t.local && { text: 'LOCAL', tone: 'info', title: 'in Local' },
		!!job && { text: `⟳ ${job.label}`, tone: 'info', title: 'busy in the background' },
		snapshot.unreviewed.has(t.id) && !claudeWorking(snapshot, t) && { text: '±', tone: 'review', title: 'changes to review' },
		blocked > 0 && { text: `⧗${blocked}`, tone: 'alert', title: `blocked by ${blocked}` },
		hasConflicts(snapshot.merge[t.id]) && { text: '⚡', tone: 'alert', title: 'PR has conflicts' },
		messages > 0 && { text: `✎${messages}`, tone: 'info', title: `${messages} message${messages === 1 ? '' : 's'} from other threads` },
		!!t.rebaseFrom && { text: '↺', tone: 'waiting', title: 'what it was stacked on merged: rebase it' },
	];
	return all.filter((m): m is Mark => !!m);
}

/** A card's second line: checkpoints done and the one it's at, or the plan's first line. */
export function nextLine(t: Thread): string {
	const todos = t.todos ?? [];
	if (!todos.length) return planLine(t.plan);
	const current = todos[shownTodo(todos)];
	return `${todoProgress(todos)}${current ? ` ${TODO_MARKS[current.status]} ${current.subject}` : ''}`;
}

/** The threads to show in `column`, in board order, of `project` if one is picked. */
export function threadsIn(snapshot: Snapshot, column: Column, project: string | null): Thread[] {
	return byPriority(snapshot.state.threads.filter(t => t.column === column && (!project || t.project === project)));
}

/** What the Ideas tab shows in the folder `path` asks for ('' for the top), of `project` if one is picked: the folder
 * it's really in (the nearest one above that's still in use, once `path` empties), its subfolders, then its ideas. */
export function ideaRows(snapshot: Snapshot, project: string | null, path: string): { path: string; rows: (Thread | FolderRow)[] } {
	const threads = snapshot.state.threads.filter(t => !project || t.project === project);
	const open = openFolder(threads, path);
	return { path: open, rows: folderRows(threads, open) };
}

// Where the page is: the URL's hash (#/active, #/ideas/web/auth, #/t/12, #/t/12/diff/step).

export type Route = { view: 'board'; column: Column; folder: string } | { view: 'thread'; id: string } | { view: 'diff'; id: string; kind: DiffKind };

/** The route `hash` names; a board hash with no column is `fallback`'s. Only Ideas has folders: the rest of its path. */
export function parseRoute(hash: string, fallback: Column): Route {
	const [first, second, third, fourth, ...rest] = hash.replace(/^#\/?/, '').split('/');
	if (first === 't' && second && third === 'diff') return { view: 'diff', id: decodeURIComponent(second), kind: fourth === 'thread' ? 'thread' : 'step' };
	if (first === 't' && second) return { view: 'thread', id: decodeURIComponent(second) };
	const column = ALL_COLUMNS.find(c => c === first) ?? fallback;
	const folder = column === 'ideas' ? normalizeFolder([second, third, fourth, ...rest].filter(s => s !== undefined).map(safeDecode).join('/')) : undefined;
	return { view: 'board', column, folder: folder ?? '' };
}

/** A hand-typed hash's stray % isn't worth an error page. */
function safeDecode(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

/** The hash of the Ideas tab open at the folder `path` ('' for the top), each segment encoded and the slashes kept. */
export const folderHash = (path: string) => (path ? `#/ideas/${path.split('/').map(encodeURIComponent).join('/')}` : '#/ideas');

/** A column's hash; a thread's own column, for going up from it, opens an idea's folder. */
export const columnHash = (column: Column, folder?: string) => (column === 'ideas' ? folderHash(folder ?? '') : `#/${column}`);

/**
 * Where the Claude app opens the thread's claude through Remote Control, if it has a connection (see remotes). Only
 * while its window is open: a claude closed without SessionEnd (idle close kills its window) keeps its last id.
 */
export function remoteUrl(snapshot: Snapshot, t: Thread): string | undefined {
	const remote = snapshot.remotes[t.id];
	if (!remote || !claudeOpen(snapshot, t)) return undefined;
	// Claude Code keeps it as session_… or cse_…; the app's links take session_.
	return `https://claude.ai/code/${encodeURIComponent(remote.replace(/^cse_/, 'session_'))}`;
}

export type DiffLine = { text: string; kind: 'add' | 'del' | 'hunk' | 'meta' | 'context' };
export type DiffFile = { path: string; added: number; removed: number; lines: DiffLine[] };

/** `git diff`'s text a file at a time (viewerModel.ts's splitPatch), its lines marked for colour. */
export function parseDiff(diff: string): DiffFile[] {
	return splitPatch(diff).map(({ path, added, removed, text }) => {
		const lines: DiffLine[] = [];
		let inHunk = false;
		for (const line of text.replace(/\n$/, '').split('\n')) {
			if (line.startsWith('@@')) {
				inHunk = true;
				lines.push({ text: line, kind: 'hunk' });
			} else if (!inHunk) {
				// rename from, new file mode, Binary files differ: said once, before the hunks; the rest is in the path.
				if (!/^(diff --git |index |--- |\+\+\+ )/.test(line)) lines.push({ text: line, kind: 'meta' });
			} else lines.push({ text: line, kind: line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('\\') ? 'meta' : 'context' });
		}
		return { path, added, removed, lines };
	});
}

/** Where the thread can move with ← and → from its column, if anywhere (into PR opens its PR). */
export function neighbours(column: Column): { left?: Column; right?: Column } {
	const columns: readonly Column[] = COLUMNS;
	const at = columns.indexOf(column);
	if (at === -1) return {};
	return { left: columns[at - 1], right: columns[at + 1] };
}
