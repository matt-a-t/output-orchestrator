// The board as a client of the server sees it (the terminal board, now): the server's snapshot to read, and the
// commands and `oo thread` requests to change it, with the client's own message line, busy line and questions.

import type { Board } from '../board/board.js';
import type { DetailTab } from '../board/details.js';
import type { Job } from '../board/jobs.js';
import type { RunStatus } from '../commands.js';
import { errorMessage } from '../errors.js';
import type { DistributiveOmit, Request } from '../requests.js';
import type { ServerConnection } from '../server/client.js';
import type { Command } from '../server/commands.js';
import type { Reply } from '../server/protocol.js';
import type { Column, Project, State, Thread } from '../state.js';
import type { Status } from '../status.js';

/** What a client shows of the board, and asks with. */
export type ClientUi = {
	setMessage: (message: string) => void;
	setBusy: (label: string | null) => void;
	/** Ask `question`: `yes` on y, `no` (if given) on n, `cancel` on any other key. */
	ask: (question: string, yes: () => void, no?: () => void, cancel?: () => void) => void;
	/** The threads on the board, with the filter applied. */
	shown: () => Thread[];
	/** The columns on the board: COLUMNS, with IDEAS and ARCHIVED while I and A show them. */
	shownColumns: () => readonly Column[];
	/** Put the cursor where a thread just added to the bottom of `column` lands. */
	showAtEnd: (column: Column) => void;
	/** Open the thread's details (e, t, z) on `tab`. */
	openDetails: (thread: Thread, tab: DetailTab) => void;
};

/** What the client's keys and screens act on. */
export type ClientBoard = ClientUi & {
	state: () => State;
	statuses: () => Record<string, Status>;
	liveWindows: () => Set<string>;
	runs: () => Map<string, RunStatus>;
	jobs: () => ReadonlyMap<string, Job>;
	ports: () => ReadonlyMap<string, ReadonlyMap<number, number>>;
	project: (name: string) => Project | undefined;
	/** Run fn with `label` shown as busy, putting any error on the message line. */
	run: (fn: () => Promise<void>, label?: string) => Promise<void>;
	/**
	 * Run a command on the server, asking its questions, showing its busy line and messages, and where it says
	 * to look (see commands.ts). Its last message is left on the message line.
	 */
	command: (command: Command) => Promise<Reply>;
	/** Send one of `oo thread`'s requests, leaving the message line to the caller. */
	request: (request: DistributiveOmit<Request, 'id'>, options?: { timeoutMs?: number | null }) => Promise<Reply>;
};

// Doesn't compile if the views read something from Board under another name.
const sameViews: Pick<ClientBoard, 'statuses' | 'liveWindows' | 'runs' | 'jobs' | 'ports' | 'project'> = {} as Pick<Board, 'statuses' | 'liveWindows' | 'runs' | 'jobs' | 'ports' | 'project'>;
void sameViews;

export function clientBoard(connection: ServerConnection, ui: ClientUi): ClientBoard {
	const snapshot = () => connection.snapshot();
	// The busy line of the run (a popup, say) a command runs inside, to go back to once the command's own is done.
	let outer: string | null = null;
	const board: ClientBoard = {
		...ui,
		state: () => snapshot().state,
		statuses: () => snapshot().statuses,
		liveWindows: () => snapshot().liveWindows,
		runs: () => snapshot().runs,
		jobs: () => snapshot().jobs,
		ports: () => snapshot().ports,
		project: name => snapshot().state.projects.find(p => p.name === name),
		run: async (fn, label = 'waiting for popup') => {
			outer = label;
			ui.setBusy(label);
			try {
				await fn();
			} catch (err) {
				ui.setMessage(`✗ ${errorMessage(err)}`);
			} finally {
				outer = null;
				ui.setBusy(null);
			}
		},
		command: async command => {
			const reply = await connection.command(command, {
				context: { shown: ui.shown().map(t => t.id), columns: [...ui.shownColumns()] },
				ask: needs => new Promise(resolve => ui.ask(needs.question, () => resolve('y'), needs.no ? () => resolve('n') : undefined, () => resolve(null))),
				onProgress: update => {
					if (update.busy !== undefined) ui.setBusy(update.busy ?? outer);
					if (update.message !== undefined) ui.setMessage(update.message);
				},
			});
			if (reply.show && 'column' in reply.show) ui.showAtEnd(reply.show.column);
			if (reply.show && 'details' in reply.show) {
				const { details, tab } = reply.show;
				const thread = board.state().threads.find(t => t.id === details);
				if (thread) ui.openDetails(thread, tab);
			}
			ui.setMessage(reply.message);
			return reply;
		},
		request: (request, { timeoutMs = 5 * 60_000 } = {}) => connection.request(request, { timeoutMs }),
	};
	return board;
}
