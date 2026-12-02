import type { BoardCore } from '../core/core.js';
import { errorMessage } from '../errors.js';
import type { Column, Thread } from '../state.js';
import type { DetailTab } from './details.js';
import { jobProblem } from './jobs.js';

/** How a move went, for the message line or an `oo thread` response. */
export type Outcome = { ok: boolean; message: string };

/**
 * What a client showing the board gives the actions it runs: where its messages, busy line and questions go,
 * and what it has on screen. The core has its own for its loops (see BoardCore's `ui`).
 */
export type BoardUi = {
	setMessage: (message: string) => void;
	setBusy: (label: string | null) => void;
	/** An action waiting on y, and with `no` another on n (any other key cancels); its question is shown as the message. */
	ask: (question: string, action: () => void, no?: () => void) => void;
	/** The threads on the board, with the filter applied. */
	shown: () => Thread[];
	/** The columns on the board: COLUMNS, with IDEAS and ARCHIVED while I and A show them. */
	shownColumns: () => readonly Column[];
	/** Put the cursor where a thread just added to the bottom of `column` lands. */
	showAtEnd: (column: Column) => void;
	/** Open the thread's details (e, t, z) on `tab`. */
	openDetails: (thread: Thread, tab: DetailTab) => void;
};

/** What the board's actions need from the core (see BoardCore, which documents each). */
export type BoardData = Pick<
	BoardCore,
	| 'store'
	| 'state'
	| 'setState'
	| 'updateThread'
	| 'setColumn'
	| 'project'
	| 'statuses'
	| 'statusSince'
	| 'liveWindows'
	| 'sessionStarts'
	| 'refreshWindows'
	| 'runs'
	| 'recheckUnreviewed'
	| 'setMerge'
	| 'pendingLocal'
	| 'jobs'
	| 'startJob'
>;

/**
 * What the board's actions (the other files here) need: the core, and the UI of whichever client runs them.
 * Everything on it reads the latest values, so one held by a poll or an awaited action never goes stale.
 */
export type Board = BoardData &
	BoardUi & {
		/** Run fn with `label` shown as busy, putting any error on the message line. */
		run: (fn: () => Promise<void>, label?: string) => Promise<void>;
	};

/** The board the actions see: `core`'s data, with `ui` for what they show. */
export function boardOn(core: BoardData, ui: BoardUi): Board {
	return {
		store: core.store,
		state: core.state,
		setState: core.setState,
		updateThread: core.updateThread,
		setColumn: core.setColumn,
		project: core.project,
		statuses: core.statuses,
		statusSince: core.statusSince,
		liveWindows: core.liveWindows,
		sessionStarts: core.sessionStarts,
		refreshWindows: core.refreshWindows,
		runs: core.runs,
		recheckUnreviewed: core.recheckUnreviewed,
		setMerge: core.setMerge,
		pendingLocal: core.pendingLocal,
		jobs: core.jobs,
		startJob: core.startJob,
		...ui,
		run: async (fn, label = 'waiting for popup') => {
			ui.setBusy(label);
			try {
				await fn();
			} catch (err) {
				ui.setMessage(`✗ ${errorMessage(err)}`);
			} finally {
				ui.setBusy(null);
			}
		},
	};
}

/**
 * For a key binding that acts on the highlighted thread, and does nothing when there isn't one.
 * Threads in IDEAS or archived have no worktree or window, so only bindings that say `hidden` act on them.
 * None act on a thread while it has a job running in the background.
 */
export const onThread =
	(run: (board: Board, thread: Thread) => unknown, { hidden = false } = {}) =>
	(board: Board, thread: Thread | undefined) => {
		if (!thread) return;
		const busy = jobProblem(board, thread);
		if (busy) return board.setMessage(busy);
		if (thread.column === 'archived' && !hidden) return board.setMessage(`⚠ #${thread.id} is archived — H brings it back to Done`);
		if (thread.column === 'ideas' && !hidden) return board.setMessage(`⚠ #${thread.id} is in IDEAS — L brings it back to Planned`);
		return run(board, thread);
	};
