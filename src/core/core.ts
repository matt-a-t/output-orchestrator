// The board's runtime, apart from any way of showing it: the state, saved whenever it changes, and the
// live data the polls keep. Clients (the terminal board) read it through a snapshot and `subscribe`.

import { join } from 'node:path';
import type { RunStatus } from '../commands.js';
import type { PrStatus } from '../prHost.js';
import { DATA_DIR, loadState, saveState, type Column, type Project, type Saved, type State, type Thread } from '../state.js';
import type { Status } from '../status.js';
import { setColumn, type Store } from '../threads.js';
import {
	refreshTmux,
	restoreCarried,
	startPrPoll,
	startStateFile,
	startStatuses,
	startTmux,
	startUnreviewed,
	unreviewedChecker,
	type Stop,
} from '../board/watchers.js';

/** What a client draws from: replaced (never changed) whenever anything in it changes. */
export type Snapshot = {
	state: State;
	/** Each thread's claude's status, from its claude hooks' events. */
	statuses: Record<string, Status>;
	/** The tmux windows open. */
	liveWindows: Set<string>;
	/** The project commands' run sessions (r), by session name. */
	runs: Map<string, RunStatus>;
	/** Threads with uncommitted changes, i.e. a step waiting to be reviewed. */
	unreviewed: Set<string>;
	/** The merge status of open PRs, from the PR poll; not saved, since the poll refills it on startup. */
	merge: Record<string, PrStatus>;
};

/** The parts of the snapshot that aren't saved, which the polls keep current. */
export type Live = Omit<Snapshot, 'state'>;

/** A new value, or how to get it from the current one, as React's setState takes it. */
export type Update<T> = T | ((current: T) => T);

export class BoardCore {
	/** The state file. */
	readonly file: string;
	/** The claude hooks' events (see status.ts). */
	readonly eventsFile: string;
	#state: State;
	#snapshot: Snapshot;
	#listeners = new Set<() => void>();
	/** The state file as this core last wrote it, so the file watcher can tell its own writes from others'. */
	saved: Saved | null = null;
	#saving = false;
	#stops: Stop[] = [];
	// When each thread's status last changed (ms), so quiet claudes can be closed after a while.
	readonly statusSince = new Map<string, number>();
	// How many times each thread's claude has started this run, so waking can wait for the one it starts.
	readonly sessionStarts = new Map<string, number>();
	/** Check threads for uncommitted changes (see unreviewedChecker). */
	readonly recheck: (ids: string[] | 'all') => Promise<void>;

	/** The board kept in `dir` (DATA_DIR unless a test gives its own). */
	constructor(dir = DATA_DIR) {
		this.file = join(dir, 'state.json');
		this.eventsFile = join(dir, 'events.jsonl');
		this.#state = loadState(this.file);
		this.#snapshot = { state: this.#state, statuses: {}, liveWindows: new Set(), runs: new Map(), unreviewed: new Set(), merge: {} };
		this.recheck = unreviewedChecker(this);
		// As loaded, with anything loading fills in (the home project), like every later change.
		this.#scheduleSave();
	}

	/**
	 * Start the polls, until `stop`. `checkPr` checks a thread's PR for the PR poll: it needs the whole
	 * board, which the client holds until the core does.
	 */
	start({ checkPr }: { checkPr: (thread: Thread) => Promise<void> }): void {
		if (this.#stops.length) return;
		restoreCarried(this);
		this.#stops = [startStateFile(this), startStatuses(this), startTmux(this), startUnreviewed(this), startPrPoll(this, checkPr)];
	}

	/** Stop every poll and watcher, saving anything not yet saved. */
	stop(): void {
		for (const stop of this.#stops) stop();
		this.#stops = [];
		this.flush();
	}

	/** The latest state. Writes go to it straight away, so a request queued right behind one sees it. */
	state = (): State => this.#state;

	snapshot = (): Snapshot => this.#snapshot;

	statuses = (): Record<string, Status> => this.#snapshot.statuses;
	liveWindows = (): Set<string> => this.#snapshot.liveWindows;
	runs = (): Map<string, RunStatus> => this.#snapshot.runs;
	unreviewed = (): Set<string> => this.#snapshot.unreviewed;
	merge = (): Record<string, PrStatus> => this.#snapshot.merge;

	/** Call `listener` after every change, until the returned function is called. */
	subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	};

	/** Replace the state, saving it (once for a run of changes in the same tick) and telling the listeners. */
	setState = (next: Update<State>): void => {
		const state = typeof next === 'function' ? next(this.#state) : next;
		if (state === this.#state) return;
		this.#state = state;
		this.#scheduleSave();
		this.#changed({ state });
	};

	/** Replace some of the live data, telling the listeners. */
	setLive = (patch: Partial<Live>): void => this.#changed(patch);

	setMerge = (next: Update<Record<string, PrStatus>>): void => {
		const merge = typeof next === 'function' ? next(this.#snapshot.merge) : next;
		if (merge !== this.#snapshot.merge) this.#changed({ merge });
	};

	store: Store = { get: this.state, update: this.setState };

	updateThread = (id: string, patch: Partial<Thread>): void =>
		this.setState(s => ({
			...s,
			threads: s.threads.map(t => (t.id === id ? { ...t, ...patch, updatedAt: new Date().toISOString() } : t)),
		}));

	/** Move the thread to the bottom of the column. */
	setColumn = (id: string, column: Column, patch: Partial<Thread> = {}): void => this.setState(s => setColumn(s, id, column, patch));

	project = (name: string): Project | undefined => this.#state.projects.find(p => p.name === name);

	/** Poll tmux now, after opening or closing a window, rather than waiting up to 2s. */
	refreshWindows = (): Promise<void> => refreshTmux(this);

	/** Check the thread for uncommitted changes now, after a git action of the board's own on it. */
	recheckUnreviewed = (id: string): void => void this.recheck([id]);

	/** Save now rather than at the end of the tick, e.g. before quitting. */
	flush(): void {
		if (!this.#saving) return;
		this.#saving = false;
		this.saved = saveState(this.#state, this.file);
	}

	#scheduleSave() {
		if (this.#saving) return;
		this.#saving = true;
		queueMicrotask(() => this.flush());
	}

	#changed(patch: Partial<Snapshot>) {
		this.#snapshot = { ...this.#snapshot, ...patch };
		for (const listener of this.#listeners) listener();
	}
}
