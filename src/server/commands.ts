// Every op a client can send the server (see protocol.ts), in one table (OPS): `oo thread`'s requests, the board's
// keys and screens as commands, and shutdown. Each runs on a board made for its request (performOp): its messages
// and busy line go back to the client that sent it, and its questions are asked over the request's live channel
// (Asker), the op waiting for the answer. A command's slow steps and forms (claude's drafts, the commit and PR
// forms, the pop quiz) go to the client's popup over the same channel (remotePopup). The terminal's own popups
// (diffs, comments, the PR viewer) open before it sends the command, with what they gave, e.g. `review`; the web
// page, with no tmux, gets the diff to show from `diff`.

import { execa } from 'execa';
import type { BoardCore } from '../core/core.js';
import { importThread, submitNewThread, type ImportedThread } from '../board/adding.js';
import { boardOn, onThread, type Board, type BoardUi } from '../board/board.js';
import { openThread, wake, wakeStalled } from '../board/claude.js';
import { saveThreadFields, type ThreadFields } from '../board/edit.js';
import { toggleLocal } from '../board/local.js';
import { archiveThread, finishThread, moveColumn, swapThreads } from '../board/moves.js';
import { mergeThreadPr, openPrFromBoard, reviewPr, type PrReview } from '../board/pr.js';
import { removeProject, saveProject } from '../board/projects.js';
import { compactBox, jevBox } from '../board/compact.js';
import { approveWithoutChanges, commitStep, sendComments, stageStep, updateFromMain } from '../board/review.js';
import { runCommand, stopRun } from '../board/runs.js';
import { inWorktree } from '../board/worktree.js';
import { errorMessage } from '../errors.js';
import { diffArgs, type DiffKind } from '../git.js';
import { unknownOp, type DistributiveOmit, type Request, type Response } from '../requests.js';
import { writeCommit } from '../review.js';
import type { ProgressPopup } from '../tmux.js';
import type { NewThreadSubmit } from '../newThreadForm.js';
import { COLUMNS, type Column, type Project, type Thread } from '../state.js';
import { approvedTodo } from '../threads.js';
import { lastAssistantTextAsync } from '../transcripts.js';
import type { Asker } from './asker.js';
import { remotePopup } from './remotePopup.js';
import type { Progress, Reply, ServerRequest } from './protocol.js';

export type Command =
	// The keys on a thread: ⏎, w, H/L (into PR, opening its PR as openPr does), F, x, o, u.
	| { op: 'open'; thread: string }
	| { op: 'wake'; thread: string }
	// folder: where H files a Planned thread it shelves in IDEAS ('' for none; left out, the one it has).
	| { op: 'moveColumn'; thread: string; delta: -1 | 1; folder?: string }
	| { op: 'finish'; thread: string }
	| { op: 'archive'; thread: string }
	| { op: 'toggleLocal'; thread: string }
	| { op: 'rebase'; thread: string }
	// W, on the threads the client shows.
	| { op: 'wakeStalled' }
	// Approving a step (d, then a): stage it, have claude draft its message for the commit form, and commit it as
	// written. withoutChanges: the step's checkpoint is ticked off with nothing to commit (d found no changes).
	| { op: 'approve'; thread: string; withoutChanges?: boolean }
	// c, once the comments are written.
	| { op: 'comment'; thread: string; text: string }
	// What d and D show, for a client without the terminal's viewer (the web page): its data is Diffed.
	| { op: 'diff'; thread: string; kind: DiffKind }
	// Moving into PR: the pop quiz and the PR form in the client's popup, then push and open it (see openPrFromBoard).
	// skipQuiz (S): with the saved or claude's description as it is, once confirmed.
	| { op: 'openPr'; thread: string; skipQuiz?: boolean }
	// v, once the PR viewer says what to do.
	| { op: 'merge'; thread: string }
	| { op: 'review'; thread: string; review: PrReview }
	// The details screen's fields (e), and J/K swapping a thread with the one beside it in its column.
	| { op: 'edit'; thread: string; changes: Partial<ThreadFields> }
	| { op: 'swap'; thread: string; neighbour: string; delta: -1 | 1 }
	// n, N, r and the projects screen (P).
	| { op: 'newThread'; form: NewThreadSubmit }
	| { op: 'import'; project: string; outside: ImportedThread }
	| { op: 'run'; project: string; thread?: string; command: string; action: 'run' | 'restart' | 'stop' }
	| { op: 'saveProject'; project: Project; original?: string }
	| { op: 'removeProject'; name: string };



/** What the client has on the board. */
export type CommandContext = {
	/** The threads the client shows (its filter applied), for W; all of them if not given. */
	shown?: string[];
	/** The columns the client shows (IDEAS, ARCHIVED), for where a thread moved out of sight is said to be. */
	columns?: Column[];
};

/** Where the client should look once the command is done: the end of a column. */
export type Show = { column: Column };

/**
 * diff's data: the diff (cut at MAX_DIFF_BYTES, `truncated` then), with claude's last reply.
 * `empty` when there's nothing to show; for a step, `todo` is then the checkpoint `approve {withoutChanges}` ticks off.
 */
export type Diffed =
	| { empty: false; diff: string; truncated: boolean; response?: string }
	| { empty: true; todo?: string; response?: string };

/** More diff than a phone wants to scroll through. */
export const MAX_DIFF_BYTES = 400_000;


/**
 * Run `request` for a client, telling it how it goes (`progress`) and asking it its questions (`asker`) until the
 * reply, and the core's clients after.
 */
export async function performOp(
	core: BoardCore,
	request: ServerRequest,
	id: string,
	context: CommandContext,
	progress: (update: Progress) => void,
	asker: Pick<Asker, 'ask' | 'edit' | 'wait' | 'onSignal' | 'shows'>,
): Promise<Reply> {
	if (!isKnownServerOp(request.op)) return { id, ok: false, message: unknownOp(request.op) };
	let done = false;
	let message = '';
	let show: Show | undefined;
	const pending = new Set<Promise<unknown>>();
	const track = (value: unknown) => {
		if (!(value instanceof Promise)) return value;
		pending.add(value);
		void value.catch(() => {}).finally(() => pending.delete(value));
		return value;
	};
	const ui: BoardUi = {
		setMessage: text => {
			if (done) return core.say(text);
			message = text;
			progress({ message: text });
		},
		setBusy: label => {
			if (!done) progress({ busy: label });
		},
		// Waited for like the rest of the command, and what the answer runs with it.
		ask: (question, yes, no) => {
			if (done) return core.say(`⚠ ${question} — asked after the command was answered, so not done`);
			track(
				asker
					.ask(question, !!no)
					.then(answer => {
						if (answer === 'y') return yes();
						if (answer === 'n' && no) return no();
						ui.setMessage('Cancelled');
					})
					.catch(err => ui.setMessage(`✗ ${errorMessage(err)}`)),
			);
		},
		shown: () => {
			const threads = core.state().threads;
			return context.shown ? threads.filter(t => context.shown!.includes(t.id)) : threads;
		},
		shownColumns: () => context.columns ?? COLUMNS,
		showAtEnd: column => void (show = { column }),
	};
	const base = boardOn(core, ui);
	const board: Board = {
		...base,
		run: (fn, label) => track(base.run(fn, label)) as Promise<void>,
		startJob: (thread, job, fn) => track(core.startJob(thread, job, fn)) as Promise<void>,
	};
	let data: unknown;
	let response: Response | undefined;
	try {
		const asking: Asking = { popup: title => remotePopup(asker, title), shows: asker.shows, ask: question => asker.ask(question, false) };
		const op = OPS[request.op] as OpEntry<ServerRequest>;
		// oo thread's, in turn with the others (requests.jsonl's too), saying how it went to every client.
		if ('queued' in op) response = await core.request({ ...(request as DistributiveOmit<Request, 'id'>), id } as Request, board);
		else data = await track(op.run(board, request, asking));
		// What the action started in the background (its board.run, an answered question's action) is part of it.
		while (pending.size) await Promise.allSettled([...pending]);
	} catch (err) {
		message = `✗ ${errorMessage(err)}`;
	} finally {
		done = true;
		progress({ busy: null });
	}
	const reply = response ?? { id, ok: !message.startsWith('✗'), message };
	return { ...reply, ...(show && { show }), ...(data !== undefined && { data }) };
}

/** The thread with `id`, or a message saying there's none. */
function threadOf(board: Board, id: string): Thread | undefined {
	const thread = board.state().threads.find(t => t.id === id);
	if (!thread) board.setMessage(`✗ No thread #${id}`);
	return thread;
}

/** Run `fn` on the thread as its key would: not while it has a job running, nor on an IDEAS or archived one unless `hidden`. */
const onKey = (board: Board, id: string, fn: (board: Board, thread: Thread) => unknown, options?: { hidden?: boolean }) => {
	const thread = threadOf(board, id);
	return thread && onThread(fn, options)(board, thread);
};

/** Run `fn` in the thread's worktree, as d, c and v do, `label` its busy line meanwhile. */
const inThreadWorktree = (board: Board, id: string, fn: (cwd: string, thread: Thread) => unknown, label?: string) =>
	onKey(board, id, (board, thread) => inWorktree(board, thread, async cwd => void (await fn(cwd, thread)), { git: true, label }));

/**
 * How a command reaches the client that sent it, beyond its board: the popup it shows its waits and forms in,
 * whether the client can show that, and a y/n question to wait on.
 */
type Asking = { popup: (title: string) => ProgressPopup; shows: boolean; ask: (question: string) => Promise<'y' | 'n' | null> };

/** Open the thread's PR from the board, in the client's ' pull request ' popup. */
const openPrWith = (board: Board, thread: Thread, { popup, shows, ask }: Asking, skipQuiz?: boolean) =>
	board.run(() => openPrFromBoard(board, thread, { popup: popup(' pull request '), shows, ask }, { skipQuiz }), 'opening PR');

/** An op that runs on the board made for its request; `queued`: one of `oo thread`'s, which the core's request queue applies in turn. */
type OpEntry<R> = { run: (board: Board, request: R, asking: Asking) => unknown } | { queued: true };

const QUEUED = { queued: true } as const;

/**
 * Every op a client can send (see ServerRequest): `oo thread`'s requests, which go through the core's queue as
 * requests.jsonl's do, the board's commands, and shutdown. All of them run on a board made for the request, so
 * each gets its client's progress and questions.
 */
export const OPS: { [K in ServerRequest['op']]: OpEntry<Extract<ServerRequest, { op: K }>> } = {
	// oo thread's (requests.ts).
	add: QUEUED,
	move: QUEUED,
	local: QUEUED,
	pr: QUEUED,
	plan: QUEUED,
	ticket: QUEUED,
	priority: QUEUED,
	folder: QUEUED,
	draft: QUEUED,
	todos: QUEUED,
	todo: QUEUED,
	send: QUEUED,
	delivered: QUEUED,
	block: QUEUED,
	unblock: QUEUED,
	// The board's keys and screens.
	open: { run: (board, { thread }) => onKey(board, thread, openThread) },
	wake: { run: (board, { thread }) => onKey(board, thread, wake) },
	moveColumn: {
		run: (board, { thread: id, delta, folder }, asking) =>
			onKey(
				board,
				id,
				(board, thread) => {
					const index = (COLUMNS as readonly Column[]).indexOf(thread.column);
					// Into PR opens its PR (moveThread refuses it).
					if (index !== -1 && COLUMNS[index + delta] === 'pr') return openPrWith(board, thread, asking);
					return moveColumn(board, thread, delta, folder);
				},
				{ hidden: true },
			),
	},
	openPr: { run: (board, { thread, skipQuiz }, asking) => onKey(board, thread, (board, thread) => openPrWith(board, thread, asking, skipQuiz)) },
	finish: { run: (board, { thread }) => onKey(board, thread, finishThread) },
	archive: { run: (board, { thread }) => onKey(board, thread, archiveThread, { hidden: true }) },
	toggleLocal: { run: (board, { thread }) => onKey(board, thread, toggleLocal) },
	rebase: { run: (board, { thread }) => onKey(board, thread, updateFromMain) },
	wakeStalled: { run: board => wakeStalled(board, board.shown()) },
	approve: {
		run: (board, { thread: id, withoutChanges }, asking) =>
			inThreadWorktree(board, id, (cwd, thread) => (withoutChanges ? approveWithoutChanges(board, cwd, thread) : approveStep(board, cwd, thread, asking.popup(' commit ')))),
	},
	comment: {
		run: (board, { thread: id, text }) => {
			const thread = threadOf(board, id);
			return thread && onThread(() => sendComments(board, thread, text))(board, thread);
		},
	},
	diff: {
		run: async (board, { thread: id, kind }) => {
			let diffed: Diffed | undefined;
			await inThreadWorktree(board, id, async (cwd, thread) => void (diffed = await diffOf(cwd, thread, kind)), 'getting the diff');
			return diffed;
		},
	},
	merge: {
		run: (board, { thread: id }) => inThreadWorktree(board, id, (cwd, thread) => (thread.pr ? mergeThreadPr(board, cwd, thread.pr.number, thread) : noPr(board, thread))),
	},
	review: {
		run: (board, { thread: id, review }) => inThreadWorktree(board, id, (cwd, thread) => (thread.pr ? reviewPr(board, cwd, thread.pr.number, review) : noPr(board, thread))),
	},
	edit: {
		run: (board, { thread, changes }) =>
			board.run(async () => {
				const { message } = await saveThreadFields(board, thread, changes);
				board.setMessage(message);
			}, 'saving'),
	},
	swap: {
		run: (board, command) => {
			const thread = threadOf(board, command.thread);
			const neighbour = threadOf(board, command.neighbour);
			return thread && neighbour && swapThreads(board, thread, neighbour, command.delta);
		},
	},
	newThread: {
		run: (board, { form }) => (board.project(form.project) ? submitNewThread(board, form) : board.setMessage(`✗ No project ${form.project}`)),
	},
	import: {
		run: (board, { project, outside }) => (board.project(project) ? importThread(board, project, outside) : board.setMessage(`✗ No project ${project}`)),
	},
	run: {
		run: (board, command) => {
			const project = board.project(command.project);
			if (!project) return board.setMessage(`✗ No project ${command.project}`);
			const cmd = project.commands.find(c => c.name === command.command);
			if (!cmd) return board.setMessage(`✗ ${project.name} has no command ${command.command}`);
			const thread = command.thread === undefined ? undefined : threadOf(board, command.thread);
			if (command.thread !== undefined && !thread) return;
			const target = { project, thread };
			if (command.action === 'stop') return board.run(() => stopRun(board, target, cmd), `stopping ${cmd.name}`);
			return board.run(() => runCommand(board, target, cmd, command.action === 'restart'), `running ${cmd.name}`);
		},
	},
	saveProject: {
		run: (board, { project, original }) => {
			const saved = saveProject(board.state(), project, original);
			if ('problem' in saved) return board.setMessage(`✗ ${saved.problem}`);
			board.setState(saved.state);
			board.setMessage(saved.message);
		},
	},
	removeProject: {
		run: (board, { name }) => {
			const removed = removeProject(board.state(), name);
			if ('problem' in removed) return board.setMessage(`✗ ${removed.problem}`);
			board.setState(removed.state);
			board.setMessage(removed.message);
		},
	},
	// Answered like any other; the server stops once the reply has gone (see startServer's onShutdown).
	shutdown: { run: board => board.setMessage('Stopping the oo server') },
};

/** Whether the server knows `op` (a client built after it started may send one it doesn't). */
export const isKnownServerOp = (op: string): op is ServerRequest['op'] => Object.hasOwn(OPS, op);

/**
 * Approve the step: stage everything, have claude draft the message in the client's commit form, then commit
 * what was staged (claude may have gone on meanwhile) and tell claude to move on (see commitStep).
 */
async function approveStep(board: Board, cwd: string, thread: Thread, progress: ProgressPopup) {
	if (!(await stageStep(board, cwd))) return;
	try {
		const latest = board.state().threads.find(t => t.id === thread.id) ?? thread;
		const box = compactBox(latest);
		// Only asked when the box would start on: a small conversation isn't worth compacting whatever Jev thinks.
		const compact = box?.on && board.project(latest.project)?.jev ? jevBox(box, latest) : box;
		const form = await writeCommit(progress, cwd, latest, compact);
		if (!form) return board.setMessage('⚠ Commit cancelled (changes left staged)');
		progress.status('committing');
		await commitStep(board, cwd, thread, form);
	} finally {
		await progress.close();
	}
}

const noPr = (board: Board, thread: Thread) => board.setMessage(`✗ #${thread.id} has no PR`);

/** The diff's first MAX_DIFF_BYTES, cut at the end of a line, so neither a line nor a character is left half there. */
function cutDiff(diff: string): string {
	const head = Buffer.from(diff).subarray(0, MAX_DIFF_BYTES).toString('utf8');
	return head.slice(0, head.lastIndexOf('\n') + 1);
}

/** The step's (uncommitted) or the thread's diff, as d and D show it, without colour. */
async function diffOf(cwd: string, thread: Thread, kind: DiffKind): Promise<Diffed> {
	const [response, args] = await Promise.all([thread.transcriptPath ? lastAssistantTextAsync(thread.transcriptPath) : undefined, diffArgs(cwd, kind, thread)]);
	if (!args) {
		const todos = thread.todos ?? [];
		const item = kind === 'step' ? approvedTodo(todos) : -1;
		return { empty: true, ...(item !== -1 && { todo: todos[item]!.subject }), response };
	}
	const { stdout: diff } = await execa('git', ['-C', cwd, ...args, '--no-color', '--no-ext-diff'], { maxBuffer: 64 * 1024 * 1024 });
	const truncated = Buffer.byteLength(diff) > MAX_DIFF_BYTES;
	return { empty: false, diff: truncated ? cutDiff(diff) : diff, truncated, response };
}
