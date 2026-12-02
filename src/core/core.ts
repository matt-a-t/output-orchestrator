// The board's runtime, apart from any way of showing it: the state, saved whenever it changes, and the
// live data the polls keep. Clients (the terminal board) read it through a snapshot and `subscribe`.

import { STATE_FILE, loadState, saveState, type Column, type Project, type Saved, type State, type Thread } from '../state.js';
import { setColumn, type Store } from '../threads.js';

/** What a client draws from: replaced (never changed) whenever anything in it changes. */
export type Snapshot = { state: State };

/** A new value, or how to get it from the current one, as React's setState takes it. */
export type Update<T> = T | ((current: T) => T);

export class BoardCore {
	#state: State;
	#snapshot: Snapshot;
	#listeners = new Set<() => void>();
	/** The state file as this core last wrote it, so the file watcher can tell its own writes from others'. */
	saved: Saved | null = null;
	#saving = false;

	constructor(
		readonly file = STATE_FILE,
		state = loadState(file),
	) {
		this.#state = state;
		this.#snapshot = { state };
		// As loaded, with anything loading fills in (the home project), like every later change.
		this.#scheduleSave();
	}

	/** The latest state. Writes go to it straight away, so a request queued right behind one sees it. */
	state = (): State => this.#state;

	snapshot = (): Snapshot => this.#snapshot;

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

	store: Store = { get: this.state, update: this.setState };

	updateThread = (id: string, patch: Partial<Thread>): void =>
		this.setState(s => ({
			...s,
			threads: s.threads.map(t => (t.id === id ? { ...t, ...patch, updatedAt: new Date().toISOString() } : t)),
		}));

	/** Move the thread to the bottom of the column. */
	setColumn = (id: string, column: Column, patch: Partial<Thread> = {}): void => this.setState(s => setColumn(s, id, column, patch));

	project = (name: string): Project | undefined => this.#state.projects.find(p => p.name === name);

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
