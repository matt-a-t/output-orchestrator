// The board as a client of the server sees it (the terminal board, now): the server's snapshot to read, and the
// commands and `oo thread` requests to change it, with the client's own message line, busy line and questions.

import type { Board, BoardUi } from '../board/board.js';
import type { DetailTab } from '../board/details.js';
import type { Job } from '../board/jobs.js';
import type { RunStatus } from '../commands.js';
import { errorMessage } from '../errors.js';
import type { DistributiveOmit, Request } from '../requests.js';
import type { ServerConnection } from '../server/client.js';
import type { Command } from '../server/commands.js';
import type { Capability, Reply } from '../server/protocol.js';
import type { Project, State, Thread } from '../state.js';
import type { Status } from '../status.js';
import { requestPopup } from './popup.js';

/** What the terminal board can show its user, for the server to ask it (see Capability). */
export const BOARD_CAN: Capability[] = ['ask', 'edit'];

/** What a client shows of the board (as the server's actions do, see BoardUi), and asks with. */
export type ClientUi = Omit<BoardUi, 'ask'> & {
	/** Ask `question`: `yes` on y, `no` (if given) on n, `cancel` on any other key. */
	ask: (question: string, yes: () => void, no?: () => void, cancel?: () => void) => void;
	/** Open the thread's details (e, t, z) on `tab`. */
	openDetails: (thread: Thread, tab: DetailTab) => void;
	/** H on a Planned or IDEAS thread: ask which IDEAS folder to shelve or refile it in (see FolderPicker). */
	pickFolder: (thread: Thread) => void;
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
	// What's busy: the runs (a popup, say) and the commands on the server, any of which may overlap. The newest
	// command's label shows, else the newest run's, until all are done.
	const runs: string[] = [];
	const commands = new Map<number, string>();
	let nextCommand = 0;
	const showBusy = () => ui.setBusy([...commands.values()].at(-1) ?? runs.at(-1) ?? null);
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
			runs.push(label);
			showBusy();
			try {
				await fn();
			} catch (err) {
				ui.setMessage(`✗ ${errorMessage(err)}`);
			} finally {
				runs.splice(runs.lastIndexOf(label), 1);
				showBusy();
			}
		},
		command: async command => {
			const key = nextCommand++;
			const popup = requestPopup();
			const reply = await connection.request(command, {
				onWait: popup.onWait,
				onEdit: popup.onEdit,
				timeoutMs: null,
				context: { shown: ui.shown().map(t => t.id), columns: [...ui.shownColumns()] },
				onAsk: (question, no) => new Promise(resolve => ui.ask(question, () => resolve('y'), no ? () => resolve('n') : undefined, () => resolve(null))),
				onProgress: update => {
					if (update.busy !== undefined) {
						if (update.busy === null) commands.delete(key);
						else commands.set(key, update.busy);
						showBusy();
					}
					if (update.message !== undefined) ui.setMessage(update.message);
				},
			});
			await popup.close();
			if (commands.delete(key)) showBusy();
			if (reply.show) ui.showAtEnd(reply.show.column);
			ui.setMessage(reply.message);
			return reply;
		},
		request: (request, { timeoutMs = 5 * 60_000 } = {}) => connection.request(request, { timeoutMs }),
	};
	return board;
}
