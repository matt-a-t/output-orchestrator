// The board's background polls: each keeps a bit of the core in step with the world outside.
// Each `start*` starts its poll and returns the function that stops it.

import { unwatchFile, watchFile } from 'node:fs';
import { tmuxSnapshot, type RunStatus } from '../commands.js';
import { isDirty, restoreChanges } from '../git.js';
import { prHost } from '../prHost.js';
import { loadState, stillSaved } from '../state.js';
import { EventReader, fromThreadDir, nextStatus, type HookEvent, type Status } from '../status.js';
import { threadDir } from '../threads.js';
import { checkPr } from '../board/pr.js';
import { CHECK_CONCURRENCY, SWEEP_INTERVAL, eachLimited, settled, threadsToCheck } from '../board/unreviewed.js';
import type { BoardCore } from './core.js';

/**
 * Reload the core's state when something else writes the state file, e.g. `oo project add` from another shell.
 * (The core saves it whenever it changes.)
 */
export function startStateFile(core: BoardCore): () => void {
	// watchFile stats the file; only a write by something else is worth reading the whole file for.
	const poll = (curr: { mtimeMs: number; size: number }) => {
		// A zeroed stat: the file's gone (mid-rename, or deleted), so there's nothing to load.
		if (curr.mtimeMs === 0 || stillSaved(core.saved, curr)) return;
		let state;
		try {
			state = loadState(core.file, core.home);
		} catch {
			// Mid-write by something else, or broken: the next write will do.
			return;
		}
		core.setState(state);
	};
	watchFile(core.file, { interval: 1000 }, poll);
	return () => unwatchFile(core.file, poll);
}

/** Undo the commit carrying a thread's uncommitted changes, if a move into or out of Local died before it could. */
export function restoreCarried(core: BoardCore): void {
	const state = core.state();
	const dirs = new Set([...state.threads.filter(t => !t.cwd).map(t => threadDir(state, t)), ...state.projects.map(p => p.path)]);
	for (const dir of dirs) if (dir) void restoreChanges(dir).catch(() => {});
}

/**
 * Each thread's Remote Control session id after `events`: the last event's, dropped when a later one has none (the
 * connection went) or the session ended. The same object when nothing changed.
 */
export function foldRemotes(remotes: Record<string, string>, events: HookEvent[]): Record<string, string> {
	let next = remotes;
	for (const e of events) {
		const remote = e.event === 'SessionEnd' ? undefined : e.remote;
		if (next[e.thread] === remote) continue;
		next = { ...next };
		if (remote) next[e.thread] = remote;
		else delete next[e.thread];
	}
	return next;
}

/**
 * Fold claude hook events (see status.ts) into per-thread status, the latest claude session ID and Remote Control id.
 * `sessionStarts` counts how many times each thread's claude has started this run, so waking can wait for the one it starts.
 * `statusSince` is when each thread's status last changed (ms), from the events' own times, so it holds across a board restart.
 */
export function startStatuses(core: BoardCore): () => void {
	const reader = new EventReader(core.eventsFile);
	// Folded into here as they're read, rather than in one update, so statusSince sees each change.
	const latest: Record<string, Status> = {};
	const poll = () => {
		const state = core.state();
		const dirs = new Map(state.threads.map(t => [t.id, threadDir(state, t)]));
		const events = reader.read().filter(e => fromThreadDir(e, dirs.get(e.thread)));
		if (events.length === 0) return;
		let changed = false;
		for (const e of events) {
			const status = nextStatus(latest[e.thread], e);
			if (!status || status === latest[e.thread]) continue;
			latest[e.thread] = status;
			core.statusSince.set(e.thread, Date.parse(e.ts) || Date.now());
			changed = true;
		}
		// Most events (each tool call while working) change nothing, and a new object would redraw the board.
		if (changed) core.setLive({ statuses: { ...latest } });
		const remotes = foldRemotes(core.remotes(), events);
		if (remotes !== core.remotes()) core.setLive({ remotes });
		const started = new Map<string, { sessionId: string; transcriptPath?: string }>();
		for (const e of events) {
			if (e.event === 'SessionStart') core.sessionStarts.set(e.thread, (core.sessionStarts.get(e.thread) ?? 0) + 1);
			if (e.event === 'SessionStart' && e.session) {
				started.set(e.thread, { sessionId: e.session, transcriptPath: e.transcript });
			}
		}
		if (started.size === 0) return;
		core.setState(s => {
			const changed = s.threads.some(t => {
				const latest = started.get(t.id);
				return latest && (latest.sessionId !== t.sessionId || latest.transcriptPath !== t.transcriptPath);
			});
			if (!changed) return s;
			return { ...s, threads: s.threads.map(t => ({ ...t, ...started.get(t.id) })) };
		});
	};
	poll();
	watchFile(core.eventsFile, { interval: 500 }, poll);
	return () => unwatchFile(core.eventsFile, poll);
}

/**
 * What the board polls tmux for, in one call: the open windows (badges only mean something while the
 * thread's window is open) and the project commands' run sessions (r) and how each is going, for the run
 * picker and the ► on cards. Each only replaces what the core has when it changed, so nothing redraws for nothing.
 */
export const refreshTmux = (core: BoardCore): Promise<void> =>
	tmuxSnapshot()
		.then(({ windows, runs }) => {
			const prev = core.liveWindows();
			const sameWindows = prev.size === windows.length && windows.every(w => prev.has(w));
			const sameRuns = sameRunStatuses(core.runs(), runs);
			if (!sameWindows || !sameRuns) core.setLive({ ...(!sameWindows && { liveWindows: new Set(windows) }), ...(!sameRuns && { runs }) });
		})
		.catch(() => {});

const sameRunStatuses = (a: Map<string, RunStatus>, b: Map<string, RunStatus>) =>
	a.size === b.size &&
	[...a].every(([name, x]) => {
		const y = b.get(name);
		return !!y && x.running === y.running && x.attached === y.attached && (x.running || y.running || x.exit === y.exit);
	});

/** Poll tmux (refreshTmux) every 2s. */
export function startTmux(core: BoardCore): () => void {
	void refreshTmux(core);
	const timer = setInterval(() => void refreshTmux(core), 2000);
	return () => clearInterval(timer);
}

/**
 * Check threads for uncommitted changes, i.e. a step waiting to be reviewed and approved: some by id,
 * or 'all' for a sweep. One check runs at a time; what's asked for meanwhile waits for the next.
 */
export function unreviewedChecker(core: BoardCore): (ids: string[] | 'all') => Promise<void> {
	let pending: Set<string> | 'all' = new Set();
	let running = false;
	return async ids => {
		if (ids === 'all') pending = 'all';
		else if (pending !== 'all') for (const id of ids) pending.add(id);
		if (running) return;
		running = true;
		try {
			while (pending === 'all' || pending.size > 0) {
				const want: Set<string> | 'all' = pending;
				pending = new Set();
				const candidates = threadsToCheck(core.state(), core.liveWindows());
				const ids = want === 'all' ? [...candidates.keys()] : [...want].filter(id => candidates.has(id));
				const dirty = new Map<string, boolean>();
				await eachLimited(ids, CHECK_CONCURRENCY, async id => void dirty.set(id, await isDirty(candidates.get(id)!).catch(() => false)));
				const prev = core.unreviewed();
				const next = new Set(prev);
				// Threads that can't change any more (Done, closed) drop their mark.
				for (const id of prev) if (!candidates.has(id)) next.delete(id);
				for (const [id, d] of dirty) d ? next.add(id) : next.delete(id);
				if (next.size !== prev.size || [...next].some(id => !prev.has(id))) core.setLive({ unreviewed: next });
			}
		} finally {
			running = false;
		}
	};
}

/**
 * Keep the core's unreviewed threads current: a thread is checked when its claude stops working, and
 * every thread whose files can change is swept every SWEEP_INTERVAL, for edits made outside claude.
 * (The board's own git actions recheck a thread themselves, with `recheckUnreviewed`.)
 */
export function startUnreviewed(core: BoardCore): () => void {
	void core.recheck('all');
	const timer = setInterval(() => void core.recheck('all'), SWEEP_INTERVAL);
	let last = core.statuses();
	const unwatch = core.watch(
		() => [core.statuses()],
		() => {
			const stopped = settled(last, core.statuses());
			last = core.statuses();
			if (stopped.length > 0) void core.recheck(stopped);
		},
	);
	return () => {
		clearInterval(timer);
		unwatch();
	};
}

/** Whether a PR last checked at `last` (ms, never if undefined) is due another check, allowing for the poll's own jitter. */
export const prPollDue = (last: number | undefined, now: number, every: number) => last === undefined || now - last >= every - PR_POLL / 2;

const PR_POLL = 60_000;

/** Keep open PRs' merge status current with `checkPr`, which also moves threads whose PR has merged to Done. */
export function startPrPoll(core: BoardCore): () => void {
	let polling = false;
	// When each thread's PR was last checked, for hosts that are checked less often than the poll runs.
	const lastPolled = new Map<string, number>();
	const poll = async () => {
		if (polling) return;
		polling = true;
		try {
			const { threads, projects } = core.state();
			// Threads that left PR (by hand, or closed) no longer have a status worth showing.
			core.setMerge(m => {
				const kept = Object.entries(m).filter(([id]) => threads.some(t => t.id === id && t.column === 'pr' && t.pr));
				return kept.length === Object.keys(m).length ? m : Object.fromEntries(kept);
			});
			for (const thread of threads) {
				const project = projects.find(p => p.name === thread.project);
				if (thread.column !== 'pr' || !thread.pr || !project) continue;
				const host = await prHost(project.path);
				if (!prPollDue(lastPolled.get(thread.id), Date.now(), host.pollEvery)) continue;
				lastPolled.set(thread.id, Date.now());
				await checkPr(core.board, thread);
			}
		} finally {
			polling = false;
		}
	};
	void poll();
	const timer = setInterval(() => void poll(), PR_POLL);
	return () => clearInterval(timer);
}
