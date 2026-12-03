// The keys whose popups (diffs, the commit and PR forms, vim, the PR viewer) open in the client's tmux, before
// the server is sent what they gave: approving a step, commenting on a diff, opening and viewing a PR.

import { quizMessage } from '../board/pr.js';
import { EDITOR, parsePr, prText } from '../editor.js';
import { resultMessage, unknownProject } from '../errors.js';
import { COMMIT_FORM, type CommitForm } from '../popupForms.js';
import { draftPr, openPrInBrowser, withTicket } from '../prHost.js';
import { popQuiz, type QuizOutcome, type QuizRecord } from '../quiz.js';
import { reviewDiff, showDiff, showPr, writeCommit } from '../review.js';
import type { PrPrepared } from '../server/commands.js';
import { openShellTab } from '../shell.js';
import type { Thread } from '../state.js';
import { approvedTodo, noRepo, threadDir } from '../threads.js';
import { CLOSED, progressPopup, type ProgressPopup } from '../tmux.js';
import type { ClientBoard } from './board.js';

/** The thread as the board has it now, for a draft saved after the key's copy was taken. */
const latest = (board: ClientBoard, thread: Thread) => board.state().threads.find(t => t.id === thread.id) ?? thread;

/** Run fn in the thread's worktree (or an imported thread's directory), if it has one; `git` if fn needs the thread's branch. */
export const inThreadDir = (board: ClientBoard, thread: Thread, fn: (cwd: string) => Promise<void>, { git = false, label }: { git?: boolean; label?: string } = {}) =>
	board.run(async () => {
		const reason = git && noRepo(board.state(), thread);
		if (reason) return board.setMessage(`⚠ ${reason} — it has no branch of its own for git to work on`);
		const dir = threadDir(board.state(), thread);
		if (dir) return fn(dir);
		if (thread.local) return board.setMessage(`✗ ${unknownProject(thread.project)}`);
		board.setMessage(`#${thread.id} has no worktree — open it or move it out of Planned`);
	}, label);

/**
 * d / D: the step's (uncommitted) or whole thread's diff, approving the step from it if asked. A step with no
 * changes but a checkpoint to tick off can be approved without them.
 */
export const diffThread = (board: ClientBoard, thread: Thread, kind: 'step' | 'thread') =>
	inThreadDir(
		board,
		thread,
		async cwd => {
			const result = await showDiff(cwd, kind, thread);
			if (result === 'empty') {
				const todos = latest(board, thread).todos ?? [];
				const item = approvedTodo(todos);
				if (kind === 'step' && item !== -1) {
					return board.ask(`No step changes — mark "${todos[item]!.subject}" done?`, () => void board.command({ op: 'approve', thread: thread.id }));
				}
				return board.setMessage(`No ${kind} changes`);
			}
			if (result === 'approved') await approveStep(board, cwd, thread);
		},
		{ git: true },
	);

/**
 * Approve the step: the server stages everything, claude drafts the message, and once it's edited in the commit
 * form the server commits it and tells claude to move on (see commitStep).
 */
async function approveStep(board: ClientBoard, cwd: string, thread: Thread) {
	const staged = await board.command({ op: 'stage', thread: thread.id });
	if (!(staged.data as { staged?: boolean } | undefined)?.staged) return;
	const progress = progressPopup(' commit ', COMMIT_FORM);
	try {
		const form: CommitForm | null = await writeCommit(progress, cwd, latest(board, thread));
		if (!form) return board.setMessage('⚠ Commit cancelled (changes left staged)');
		progress.status('committing');
		await board.command({ op: 'approve', thread: thread.id, message: form.message, notes: form.notes });
	} finally {
		await progress.close();
	}
}

/** c: comment on the diff in vim and send the comments to the thread's claude, waking it if it's closed. */
export const commentOnDiff = (board: ClientBoard, thread: Thread) =>
	inThreadDir(
		board,
		thread,
		async cwd => {
			const feedback = await reviewDiff(cwd, thread);
			if (feedback === null) return board.setMessage('No changes');
			if (!feedback) return board.setMessage('No comments');
			await board.command({ op: 'comment', thread: thread.id, text: feedback });
		},
		{ git: true },
	);

/** v: view the thread's PR, to merge or review it. */
export function viewThreadPr(board: ClientBoard, thread: Thread) {
	const { pr } = thread;
	if (!pr) return board.setMessage(`#${thread.id} has no PR`);
	return inThreadDir(
		board,
		thread,
		async cwd => {
			const picked = await showPr(cwd, pr.number);
			if (picked === 'closed') return;
			if (picked.action === 'merge') return void (await board.command({ op: 'merge', thread: thread.id }));
			const { event, body, comments } = picked;
			await board.command({ op: 'review', thread: thread.id, review: { event, body, comments } });
		},
		{ git: true, label: `loading PR #${pr.number}` },
	);
}

/** b: open the thread's PR in the browser. */
export function browsePr(board: ClientBoard, thread: Thread) {
	const { pr } = thread;
	if (!pr) return board.setMessage(`#${thread.id} has no PR`);
	return board.run(async () => {
		await openPrInBrowser(pr);
		board.setMessage(`Opened PR #${pr.number} in the browser`);
	}, 'opening PR in the browser');
}

/** M-s: a shell on the thread's worktree in a new terminal tab (see openShellTab). */
export const openShell = (board: ClientBoard, thread: Thread) => inThreadDir(board, thread, async () => board.setMessage(await openShellTab(thread)));

/**
 * Moving into PR: once the server says the PR can open, a pop quiz on the changes (which has to be passed, or
 * overridden), then claude drafts the PR in a popup and the user edits it there; the server pushes and opens it.
 * A thread that has a PR already is just pushed.
 */
export const openPr = (board: ClientBoard, thread: Thread) =>
	board.run(async () => {
		const prepared = await board.command({ op: 'prPrepare', thread: thread.id });
		const ready = prepared.data as PrPrepared | undefined;
		if (!prepared.ok || !ready) return;
		if (ready.existing !== undefined) return finishPr(board, thread, {}, null);
		const written = await describePr(board, { ...latest(board, thread), branch: ready.branch }, ready);
		if (!written.draft) {
			if (written.record) await board.command({ op: 'quiz', thread: thread.id, record: written.record });
			return board.setMessage(quizMessage('Cancelled', written.quiz));
		}
		await finishPr(board, thread, { ...written.draft, quiz: written.record }, written.quiz);
	}, 'opening PR');

async function finishPr(board: ClientBoard, thread: Thread, pr: { title?: string; body?: string; quiz?: QuizRecord }, quiz: QuizOutcome | null) {
	board.setBusy('pushing and opening the PR');
	const reply = await board.request({ op: 'pr', thread: thread.id, ...pr });
	if (reply.ok) board.showAtEnd('pr');
	board.setMessage(quizMessage(resultMessage(reply), quiz));
}

/** The pop quiz, then the PR's title and description as edited (null: cancelled or failed), in one popup. */
async function describePr(
	board: ClientBoard,
	thread: Thread,
	{ cwd, against }: PrPrepared,
): Promise<{ draft: { title: string; body: string } | null; quiz: QuizOutcome | null; record?: QuizRecord }> {
	let progress: ProgressPopup | undefined;
	const popup = () => (progress ??= progressPopup(' pull request ', EDITOR));
	const base = against!;
	try {
		const quiz = await popQuiz(popup(), cwd, thread, base);
		// Kept whether or not the PR opens, so z can show how it went.
		const record = quiz?.result !== 'skipped' ? quiz?.record : undefined;
		if (!quiz || quiz.result === 'failed') return { draft: null, quiz, record };
		const saved = thread.drafts?.pr;
		const written = saved ?? (await popup().cancellable('claude is writing the PR description', signal => draftPr(cwd, thread, base, signal)));
		if (written === CLOSED) return { draft: null, quiz, record };
		if (written && !saved && popup().accepted()) return { draft: withTicket(written, thread.ticket), quiz, record };
		const edited = await popup().edit(
			written
				? prText(withTicket(written, thread.ticket), thread.branch!)
				: prText(withTicket({ title: thread.title, body: thread.plan }, thread.ticket), thread.branch!, "claude couldn't write the PR description; this is from the thread."),
		);
		return { draft: edited === CLOSED ? null : parsePr(edited), quiz, record };
	} finally {
		await progress?.close();
	}
}
