// The board's runtime, apart from any way of showing it: the state, saved whenever it changes, and the
// live data the polls keep. Clients (the terminal board) read it through a snapshot and `subscribe`.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { boardOn, type Board, type BoardUi } from '../board/board.js';
import { sweepContainers } from '../board/containers.js';
import { knownPorts, onPortsChange } from '../container.js';
import { startFreshStarts } from '../board/claude.js';
import { startIdleClose } from '../board/idle.js';
import { jobTracker, type Job, type Jobs } from '../board/jobs.js';
import { startPendingLocal } from '../board/local.js';
import { startMessageDelivery } from '../board/messages.js';
import { requestQueue, startRequests } from '../board/requests.js';
import type { RunStatus } from '../commands.js';
import type { Request, Response } from '../requests.js';
import type { PrStatus } from '../prHost.js';
import { COLUMNS, DATA_DIR, loadState, saveState, type Column, type Project, type Saved, type State, type Thread } from '../state.js';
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
} from './polls.js';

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
	/** What each thread is doing in the background (see jobs.ts), by thread id. */
	jobs: ReadonlyMap<string, Job>;
	/** Each thread container's published ports (container port → host port), by container name, as last found. */
	ports: ReadonlyMap<string, ReadonlyMap<number, number>>;
};

/** The parts of the snapshot that aren't saved, which the polls keep current. */
export type Live = Omit<Snapshot, 'state'>;

/** A new value, or how to get it from the current one, as React's setState takes it. */
export type Update<T> = T | ((current: T) => T);

export class BoardCore {
	/** The data directory: the state file, the claude hooks' events, `oo thread`'s requests. */
	readonly dir: string;
	/** The state file. */
	readonly file: string;
	/** The claude hooks' events (see status.ts). */
	readonly eventsFile: string;
	/** Where the built-in home project is. */
	readonly home: string;
	/** Once stopped, a core stays stopped. */
	#stopped = false;
	#state: State;
	#snapshot: Snapshot;
	#listeners = new Set<() => void>();
	#sayListeners = new Set<(message: string) => void>();
	/** The state file as this core last wrote it, so the file watcher can tell its own writes from others'. */
	saved: Saved | null = null;
	#saving = false;
	#stops: (() => void)[] = [];
	// When each thread's status last changed (ms), so quiet claudes can be closed after a while.
	readonly statusSince = new Map<string, number>();
	// How many times each thread's claude has started this run, so waking can wait for the one it starts.
	readonly sessionStarts = new Map<string, number>();
	/** Check threads for uncommitted changes (see unreviewedChecker). */
	readonly recheck: (ids: string[] | 'all') => Promise<void>;
	// `oo thread local` moves waiting for the thread's claude to finish its turn: thread id → entering.
	readonly pendingLocal = new Map<string, boolean>();
	#jobs: Jobs;
	#client: (() => BoardUi) | undefined;
	/**
	 * The UI the core's own loops act with. Their messages go to every client (`say`). Being busy, questions and
	 * what's shown are the attached client's (`attach`); with none, nothing shows as busy and questions are declined.
	 */
	readonly ui: BoardUi = {
		setMessage: message => this.say(message),
		setBusy: label => this.#client?.().setBusy(label),
		ask: (question, yes, no) => {
			const client = this.#client?.();
			if (client) return client.ask(question, yes, no);
			this.say(`⚠ ${question} — no board open to answer, so not done`);
		},
		shown: () => this.#client?.().shown() ?? [],
		shownColumns: () => this.#client?.().shownColumns() ?? COLUMNS,
		showAtEnd: column => this.#client?.().showAtEnd(column),
		openDetails: (thread, tab) => this.#client?.().openDetails(thread, tab),
	};
	/** The board the core's loops act on. */
	readonly board: Board;
	/** Apply an `oo thread …` request, after those before it (see requestQueue). */
	readonly request: (request: Request) => Promise<Response>;

	/** The board kept in `dir`, with its home project at `home` (DATA_DIR and ~, unless a test gives its own). */
	constructor(dir = DATA_DIR, { home = homedir() } = {}) {
		this.dir = dir;
		this.home = home;
		this.file = join(dir, 'state.json');
		this.eventsFile = join(dir, 'events.jsonl');
		this.#state = loadState(this.file, home);
		this.#snapshot = { state: this.#state, statuses: {}, liveWindows: new Set(), runs: new Map(), unreviewed: new Set(), merge: {}, jobs: new Map(), ports: new Map(knownPorts) };
		this.recheck = unreviewedChecker(this);
		this.#jobs = jobTracker(this.say, jobs => this.#changed({ jobs }));
		this.board = boardOn(this, this.ui);
		this.request = requestQueue(this);
		// As loaded, with anything loading fills in (the home project), like every later change.
		this.#scheduleSave();
	}

	/** Start the polls and the loops that act on what they see, until `stop` (after which it does nothing, e.g. when the board quit before it started). */
	start(): void {
		if (this.#stops.length || this.#stopped) return;
		restoreCarried(this);
		sweepContainers(this);
		this.#stops = [
			startStateFile(this),
			startStatuses(this),
			startTmux(this),
			startUnreviewed(this),
			startPrPoll(this),
			startRequests(this),
			startIdleClose(this),
			startMessageDelivery(this),
			startFreshStarts(this),
			startPendingLocal(this),
			onPortsChange(() => this.#changed({ ports: new Map(knownPorts) })),
		];
	}

	/** Stop every poll and watcher, saving anything not yet saved. */
	stop(): void {
		this.#stopped = true;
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
	jobs = (): ReadonlyMap<string, Job> => this.#snapshot.jobs;
	ports = (): ReadonlyMap<string, ReadonlyMap<number, number>> => this.#snapshot.ports;

	/**
	 * Run fn in the background as the thread's job, refused (with a message) while it has one; see jobTracker.
	 * Key handlers `void` it; a request awaits it.
	 */
	startJob = (thread: Thread, job: Job, fn: () => Promise<void>): Promise<void> => this.#jobs.startJob(thread, job, fn);

	/**
	 * Show the core's questions, busy line and what's on screen through `ui` (the latest, each time), until the
	 * returned function is called. One client at a time: the terminal board.
	 */
	attach = (ui: () => BoardUi): (() => void) => {
		this.#client = ui;
		return () => {
			if (this.#client === ui) this.#client = undefined;
		};
	};

	/** Tell the clients something, for their message line. */
	say = (message: string): void => {
		for (const listener of this.#sayListeners) listener(message);
	};

	/** Call `listener` with everything the core says, until the returned function is called. */
	onSay = (listener: (message: string) => void): (() => void) => {
		this.#sayListeners.add(listener);
		return () => void this.#sayListeners.delete(listener);
	};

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

	/** Replace some of the live data, telling the listeners. With nothing, just redraw (e.g. for data kept elsewhere). */
	setLive = (patch: Partial<Live> = {}): void => this.#changed(patch);

	/**
	 * Run `fn` now, and again whenever any of the values `select` picks changes (by identity), at most once a
	 * tick and after the change that set it off has finished. Returns the function that stops it.
	 */
	watch = (select: () => readonly unknown[], fn: () => void): (() => void) => {
		let last = select();
		let queued = false;
		let stopped = false;
		const unsubscribe = this.subscribe(() => {
			const next = select();
			if (queued || next.every((v, i) => v === last[i])) return;
			queued = true;
			queueMicrotask(() => {
				queued = false;
				last = select();
				if (!stopped) fn();
			});
		});
		fn();
		return () => {
			stopped = true;
			unsubscribe();
		};
	};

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
