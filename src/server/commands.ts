// What the board's keys and screens do, as commands a client sends the server (see protocol.ts). Each runs the
// same action as the terminal board's key, on a board made for the one request: its messages and busy line go
// back to the client that sent it, and its questions come back as `needs`, for the client to ask and send again
// with the answer (see answers). The popups (diffs, the commit and PR forms, the editor) are the client's: it
// sends what they gave, e.g. `approve` with the commit message written.

import type { BoardCore } from '../core/core.js';
import { importThread, submitNewThread } from '../board/adding.js';
import { boardOn, onThread, type Board, type BoardUi } from '../board/board.js';
import { openThread, wake, wakeStalled } from '../board/claude.js';
import type { DetailTab } from '../board/details.js';
import { saveThreadFields, type ThreadFields } from '../board/edit.js';
import { toggleLocal } from '../board/local.js';
import { archiveThread, finishThread, moveColumn, swapThreads } from '../board/moves.js';
import { mergeThreadPr, preparePr, reviewPr, type PrReview } from '../board/pr.js';
import { removeProject, saveProject } from '../board/projects.js';
import { approveWithoutChanges, commitStep, sendComments, stageStep, updateFromMain } from '../board/review.js';
import { runCommand, stopRun } from '../board/runs.js';
import { inWorktree } from '../board/worktree.js';
import { errorMessage } from '../errors.js';
import type { NewThreadSubmit } from '../newThreadForm.js';
import { COLUMNS, type Column, type Project, type Thread } from '../state.js';
import type { OutsideThread } from '../transcripts.js';
import type { QuizRecord } from '../quiz.js';
import { forwardedMoveProblem, moveProblem } from '../threads.js';

export type Command =
	// The keys on a thread: ⏎, w, H/L (moving into PR is the client's, with prPrepare and `oo thread`'s pr), F, x, o, u.
	| { op: 'open'; thread: string }
	| { op: 'wake'; thread: string }
	| { op: 'moveColumn'; thread: string; delta: -1 | 1 }
	| { op: 'finish'; thread: string }
	| { op: 'archive'; thread: string }
	| { op: 'toggleLocal'; thread: string }
	| { op: 'rebase'; thread: string }
	// W, on the threads the client shows.
	| { op: 'wakeStalled' }
	// Approving a step (d, then a): stage it, for the client to draft its message from, then commit with the
	// message as written. Without a message, the step's checkpoint is ticked off with nothing to commit.
	| { op: 'stage'; thread: string }
	| { op: 'approve'; thread: string; message?: string; notes?: string }
	// c, once the comments are written.
	| { op: 'comment'; thread: string; text: string }
	// Moving into PR: check it can open, and where from (its data, PrPrepared), before the client writes the description.
	| { op: 'prPrepare'; thread: string }
	// The pop quiz taken before a PR that didn't open (failed, or cancelled after), kept for z.
	| { op: 'quiz'; thread: string; record: QuizRecord }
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

export const COMMAND_OPS = [
	'open',
	'wake',
	'moveColumn',
	'finish',
	'archive',
	'toggleLocal',
	'rebase',
	'wakeStalled',
	'stage',
	'approve',
	'comment',
	'prPrepare',
	'quiz',
	'merge',
	'review',
	'edit',
	'swap',
	'newThread',
	'import',
	'run',
	'saveProject',
	'removeProject',
] as const;
// Doesn't compile if an op is missing above: the server would refuse it as unknown.
const allOps: [Exclude<Command['op'], (typeof COMMAND_OPS)[number]>] extends [never] ? true : never = true;
void allOps;

export const isCommand = (request: { op: string }): request is Command => (COMMAND_OPS as readonly string[]).includes(request.op);

/** An outside claude chat to import, as the client listed it. */
export type ImportedThread = Pick<OutsideThread, 'id' | 'transcriptPath' | 'cwd' | 'title' | 'firstPrompt'>;

/** prPrepare's data: where the PR is opened from, and what to describe it against (none if it has a PR already). */
export type PrPrepared = { cwd: string; branch: string; against?: string; existing?: number };

/** What the client has on the board, and its answers to the command's questions so far, by question. */
export type CommandContext = {
	/** The threads the client shows (its filter applied), for W; all of them if not given. */
	shown?: string[];
	/** The columns the client shows (IDEAS, ARCHIVED), for where a thread moved out of sight is said to be. */
	columns?: Column[];
	/** y or n to each question asked so far (see Needs), keyed by the question. */
	answers?: Record<string, 'y' | 'n'>;
};

/** A question the command stopped at: ask it, and send the command again with its answer. `no`: n does something too. */
export type Needs = { question: string; no: boolean };

/** Where the client should look once the command is done: the end of a column, or a thread's details. */
export type Show = { column: Column } | { details: string; tab: DetailTab };

export type CommandReply = { ok: boolean; message: string; needs?: Needs; show?: Show; data?: unknown };

/** Run `command` for a client, telling it how it goes (`progress`) until the reply, and the core's clients after. */
export async function performCommand(
	core: BoardCore,
	command: Command,
	context: CommandContext,
	progress: (update: { busy?: string | null; message?: string }) => void,
): Promise<CommandReply> {
	let done = false;
	let message = '';
	let needs: Needs | undefined;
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
		ask: (question, yes, no) => {
			const answer = context.answers?.[question];
			if (answer === 'y') return void track(yes());
			if (answer === 'n') return void (no ? track(no()) : ui.setMessage('Cancelled'));
			if (!done) needs ??= { question, no: !!no };
			else core.say(`⚠ ${question} — asked after the command was answered, so not done`);
		},
		shown: () => {
			const threads = core.state().threads;
			return context.shown ? threads.filter(t => context.shown!.includes(t.id)) : threads;
		},
		shownColumns: () => context.columns ?? COLUMNS,
		showAtEnd: column => void (show = { column }),
		openDetails: (thread, tab) => void (show = { details: thread.id, tab }),
	};
	const base = boardOn(core, ui);
	const board: Board = {
		...base,
		run: (fn, label) => track(base.run(fn, label)) as Promise<void>,
		startJob: (thread, job, fn) => track(core.startJob(thread, job, fn)) as Promise<void>,
	};
	let data: unknown;
	try {
		data = await track(perform(board, command));
		// What the action started in the background (its board.run, an answered question's action) is part of it.
		while (pending.size) await Promise.allSettled([...pending]);
	} catch (err) {
		message = `✗ ${errorMessage(err)}`;
	} finally {
		done = true;
		progress({ busy: null });
	}
	const ok = !needs && !message.startsWith('✗');
	return { ok, message: needs ? needs.question : message, ...(needs && { needs }), ...(show && { show }), ...(data !== undefined && { data }) };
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

/** Run `fn` in the thread's worktree, as d, c and v do. */
const inThreadWorktree = (board: Board, id: string, fn: (cwd: string, thread: Thread) => unknown) =>
	onKey(board, id, (board, thread) => inWorktree(board, thread, async cwd => void (await fn(cwd, thread)), { git: true }));

async function perform(board: Board, command: Command): Promise<unknown> {
	switch (command.op) {
		case 'open':
			return onKey(board, command.thread, openThread);
		case 'wake':
			return onKey(board, command.thread, wake);
		case 'moveColumn':
			return onKey(
				board,
				command.thread,
				(board, thread) => {
					const index = (COLUMNS as readonly Column[]).indexOf(thread.column);
					if (index !== -1 && COLUMNS[index + command.delta] === 'pr') return board.setMessage("✗ Moving into PR is the client's: prPrepare, then pr");
					return moveColumn(board, thread, command.delta);
				},
				{ hidden: true },
			);
		case 'finish':
			return onKey(board, command.thread, finishThread);
		case 'archive':
			return onKey(board, command.thread, archiveThread, { hidden: true });
		case 'toggleLocal':
			return onKey(board, command.thread, toggleLocal);
		case 'rebase':
			return onKey(board, command.thread, updateFromMain);
		case 'wakeStalled':
			return wakeStalled(board, board.shown());
		case 'stage': {
			let staged = false;
			await inThreadWorktree(board, command.thread, async cwd => void (staged = await stageStep(board, cwd)));
			return { staged };
		}
		case 'approve':
			return inThreadWorktree(board, command.thread, (cwd, thread) =>
				command.message === undefined ? approveWithoutChanges(board, cwd, thread) : commitStep(board, cwd, thread, { message: command.message, notes: command.notes ?? '' }),
			);
		case 'comment': {
			const thread = threadOf(board, command.thread);
			return thread && onThread(() => sendComments(board, thread, command.text))(board, thread);
		}
		case 'prPrepare': {
			let prepared: PrPrepared | undefined;
			await onKey(board, command.thread, (board, thread) =>
				board.run(async () => {
					// As moving it does (see moveThread), before the client's popups.
					const problem = forwardedMoveProblem(board.project(thread.project), thread, 'pr') ?? moveProblem(board.state(), thread, 'pr');
					if (problem) return board.setMessage(problem);
					const ready = await preparePr(board, thread, text => board.setBusy(text));
					if ('problem' in ready) return board.setMessage(`✗ ${ready.problem}`);
					prepared = { cwd: ready.cwd, branch: ready.thread.branch, against: ready.against, existing: ready.existing?.number };
				}, 'checking the PR can open'),
			);
			return prepared;
		}
		case 'quiz': {
			const thread = threadOf(board, command.thread);
			return thread && board.updateThread(thread.id, { quiz: command.record });
		}
		case 'merge':
			return inThreadWorktree(board, command.thread, (cwd, thread) => (thread.pr ? mergeThreadPr(board, cwd, thread.pr.number, thread) : noPr(board, thread)));
		case 'review':
			return inThreadWorktree(board, command.thread, (cwd, thread) => (thread.pr ? reviewPr(board, cwd, thread.pr.number, command.review) : noPr(board, thread)));
		case 'edit':
			return board.run(async () => {
				const { message } = await saveThreadFields(board, command.thread, command.changes);
				board.setMessage(message);
			}, 'saving');
		case 'swap': {
			const thread = threadOf(board, command.thread);
			const neighbour = threadOf(board, command.neighbour);
			return thread && neighbour && swapThreads(board, thread, neighbour, command.delta);
		}
		case 'newThread':
			if (!board.project(command.form.project)) return board.setMessage(`✗ No project ${command.form.project}`);
			return submitNewThread(board, command.form);
		case 'import':
			if (!board.project(command.project)) return board.setMessage(`✗ No project ${command.project}`);
			return importThread(board, command.project, command.outside);
		case 'run': {
			const project = board.project(command.project);
			if (!project) return board.setMessage(`✗ No project ${command.project}`);
			const cmd = project.commands.find(c => c.name === command.command);
			if (!cmd) return board.setMessage(`✗ ${project.name} has no command ${command.command}`);
			const thread = command.thread === undefined ? undefined : threadOf(board, command.thread);
			if (command.thread !== undefined && !thread) return;
			const target = { project, thread };
			if (command.action === 'stop') return board.run(() => stopRun(board, target, cmd), `stopping ${cmd.name}`);
			return board.run(() => runCommand(board, target, cmd, command.action === 'restart'), `running ${cmd.name}`);
		}
		case 'saveProject': {
			const saved = saveProject(board.state(), command.project, command.original);
			if ('problem' in saved) return board.setMessage(`✗ ${saved.problem}`);
			board.setState(saved.state);
			return board.setMessage(saved.message);
		}
		case 'removeProject': {
			const removed = removeProject(board.state(), command.name);
			if ('problem' in removed) return board.setMessage(`✗ ${removed.problem}`);
			board.setState(removed.state);
			return board.setMessage(removed.message);
		}
	}
}

const noPr = (board: Board, thread: Thread) => board.setMessage(`✗ #${thread.id} has no PR`);
