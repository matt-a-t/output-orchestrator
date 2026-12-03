// A thread's pull request: opening it, keeping up with its merge status, and showing it.

import { existsSync } from 'node:fs';
import { errorMessage, resultMessage, unknownProject } from '../errors.js';
import { currentRef, defaultBranch, isDirty, pushBranch, pushState, stackStart } from '../git.js';
import { parsePr, prText } from '../editor.js';
import { createPr, draftPr, findPr, mergePr, prStatus, submitReview, withTicket, type ReviewComment, type ReviewEvent } from '../prHost.js';
import { runColumnHook } from '../hooks.js';
import { popQuiz, type QuizOutcome } from '../quiz.js';
import { USER_SENDER, type Thread } from '../state.js';
import { followUpPrompt } from '../threadCommand.js';
import { CLOSED, threadWindowName, type ProgressPopup } from '../tmux.js';
import { contextUse, worthFreshStart } from '../transcripts.js';
import { applyRequest, followUps, forwardedMoveProblem, inCheckout, moveProblem, unblockedNote, unstackChildren, withDrafts } from '../threads.js';
import { closeClaude } from './claude.js';
import { type Board, type Outcome } from './board.js';
import { leaveLocalForDone, localProblem } from './local.js';
import { wakeToHear } from './messages.js';
import { createWorktree, syncWorktree } from './worktree.js';

/** How opening a PR says how it's going and gets its title and description (null: cancelled). */
export type PrSteps = {
	status: (text: string) => void;
	describe: (cwd: string, thread: Thread, base: string) => Promise<{ title: string; body: string } | null>;
	close: () => Promise<void>;
};

/** Where a thread's PR is opened from, once preparePr has checked it can be: what describe needs, and the PR it already has. */
export type PrReady = { cwd: string; thread: Thread & { branch: string }; existing?: Thread['pr']; into?: string; against?: string };

/**
 * Check the thread's PR can be opened, and find where from: the checkout or worktree (reopened, coming back
 * from Done), its PR if it has one, and otherwise what it goes into and the base to describe it against.
 */
export async function preparePr(board: Board, thread: Thread, status: (text: string) => void = () => {}): Promise<PrReady | { problem: string }> {
	const project = board.project(thread.project);
	if (!project) return { problem: unknownProject(thread.project) };
	if (thread.cwd) {
		if (!existsSync(thread.cwd)) return { problem: `${thread.cwd} no longer exists` };
		// An imported thread has no branch of its own until now: it's whatever its directory is on.
		if (!thread.branch) {
			const branch = await currentRef(thread.cwd);
			const base = await defaultBranch(thread.cwd);
			if (/^[0-9a-f]{40}$/.test(branch) || branch === base) {
				return { problem: `${thread.cwd} is on ${branch} — switch #${thread.id}'s work onto a branch there first` };
			}
			thread = { ...thread, branch, base };
		}
	}
	if (!thread.branch) return { problem: `#${thread.id} has no branch yet — open it first` };
	// In Local its branch is checked out in the project's checkout, so the PR is opened from there. Otherwise
	// this reopens the worktree if the thread is coming back from Done.
	const cwd = thread.cwd ?? (inCheckout(project, thread) ? project.path : await createWorktree(board, project, thread));
	if (await isDirty(cwd)) return { problem: `#${thread.id} has uncommitted changes — approve them (d, then a) or discard them first` };
	const ready = { cwd, thread: { ...thread, branch: thread.branch } };
	status('looking for a PR');
	const existing = thread.pr ?? (await findPr(cwd, thread.branch));
	if (existing) return { ...ready, existing };
	// One building on another thread's branch goes into it, which GitHub needs to have in full.
	const into = (thread.stackedOn && thread.base) || undefined;
	if (into) {
		status(`checking ${into} is pushed`);
		const pushed = await pushState(cwd, into);
		const parent = `#${thread.stackedOn}`;
		if (pushed === 'missing') return { problem: `#${thread.id} builds on ${parent}'s ${into}, which isn't pushed — open ${parent}'s PR first` };
		if (pushed === 'behind') return { problem: `${parent}'s ${into} has commits that aren't pushed — push them (${parent}'s PR, or git push) first, or #${thread.id}'s PR shows them too` };
	}
	// The PR goes into the default branch or the parent's (see createPr), so describe the changes against that.
	const target = into ? undefined : await defaultBranch(cwd);
	const against = into ? await stackStart(cwd, into) : target ? `origin/${target}` : (thread.base ?? 'HEAD');
	return { ...ready, into, against };
}

/**
 * Push the thread's branch and open its PR (unless it has one already), then move it to PR.
 * `steps` says how it's going and writes the title and description; null from `describe` is cancelled.
 */
export async function openPr(board: Board, thread: Thread, steps: PrSteps): Promise<Outcome> {
	const project = board.project(thread.project);
	if (!project) return { ok: false, message: unknownProject(thread.project) };
	let ready: PrReady | { problem: string };
	let pr: Thread['pr'];
	try {
		ready = await preparePr(board, thread, steps.status);
		if ('problem' in ready) return { ok: false, message: ready.problem };
		const { cwd, existing, into, against } = ready;
		thread = ready.thread;
		pr = existing;
		if (!pr) {
			const draft = await steps.describe(cwd, thread, against!);
			if (!draft) return { ok: true, message: 'Cancelled' };
			steps.status(`pushing ${thread.branch}`);
			await pushBranch(cwd, thread.branch!);
			steps.status('opening PR');
			pr = await createPr(cwd, thread, draft.title, draft.body, into);
		} else {
			steps.status(`pushing ${thread.branch}`);
			await pushBranch(cwd, thread.branch!);
		}
	} finally {
		await steps.close();
	}
	const { existing } = ready;
	const branch = thread.branch!;
	// The saved PR draft is used up, whether it went into this PR or there already was one.
	const drafts = withDrafts(board.state().threads.find(t => t.id === thread.id)?.drafts, { pr: null });
	const patch = { pr, branch, base: thread.base, drafts };
	board.setColumn(thread.id, 'pr', patch);
	board.showAtEnd('pr');
	const opened = `${existing ? 'Pushed' : 'Opened'} PR #${pr.number}: ${pr.url}`;
	const ran = await runColumnHook(project, thread.column, { ...thread, ...patch, column: 'pr' });
	// A push may have fixed (or caused) conflicts, so don't wait for the next poll to show it.
	void checkPr(board, { ...thread, ...patch, column: 'pr' });
	return { ok: true, message: ran ? `${opened}; ${ran}` : opened };
}

/**
 * The PR's title and description without a form: `given` (`oo thread pr`'s), else the thread's saved draft, else
 * claude's, else its title and plan; with the ticket's prefix and link.
 */
export async function unwrittenPr(board: Board, cwd: string, thread: Thread, base: string, given: { title?: string; body?: string } = {}) {
	const { title, body } = given;
	const saved = board.state().threads.find(t => t.id === thread.id)?.drafts?.pr;
	const draft =
		body !== undefined
			? { title: title ?? thread.title, body }
			: await Promise.resolve(saved ?? draftPr(cwd, thread, base)).then(written => written && { ...written, ...(title !== undefined && { title }) });
	return withTicket(draft ?? { title: title ?? thread.title, body: thread.plan }, thread.ticket);
}

/**
 * In `popup` (the client's), the pop quiz, then the PR's title and description: claude's draft (or the saved one)
 * edited in the PR form, or claude's as it is if a was pressed while it wrote. The quiz is kept on the thread
 * straight away, whether or not the PR opens, for z. A null draft is cancelled or failed.
 */
export async function describePr(
	board: Board,
	popup: ProgressPopup,
	cwd: string,
	thread: Thread & { branch: string },
	base: string,
): Promise<{ draft: { title: string; body: string } | null; quiz: QuizOutcome | null }> {
	try {
		const quiz = await popQuiz(popup, cwd, thread, base);
		if (quiz && quiz.result !== 'skipped' && quiz.record) board.updateThread(thread.id, { quiz: quiz.record });
		if (!quiz || quiz.result === 'failed') return { draft: null, quiz };
		const saved = board.state().threads.find(t => t.id === thread.id)?.drafts?.pr;
		const written = saved ?? (await popup.cancellable('claude is writing the PR description', signal => draftPr(cwd, thread, base, signal)));
		if (written === CLOSED) return { draft: null, quiz };
		if (written && !saved && popup.accepted()) return { draft: withTicket(written, thread.ticket), quiz };
		const edited = await popup.edit(
			written
				? prText(withTicket(written, thread.ticket), thread.branch)
				: prText(withTicket({ title: thread.title, body: thread.plan }, thread.ticket), thread.branch, "claude couldn't write the PR description; this is from the thread."),
			'pr',
		);
		return { draft: edited === CLOSED ? null : parsePr(edited), quiz };
	} finally {
		await popup.close();
	}
}

/** What opening a PR from the board asks with: the client's popup, whether it can show it, and its y/n questions. */
export type PrAsking = { popup: ProgressPopup; shows: boolean; ask: (question: string) => Promise<'y' | 'n' | null> };

export const CANT_SHOW_PR_FORM = "Can't show the PR form here — open it with claude's description and skip the pop quiz?";

/**
 * Moving into PR on the board: the pop quiz (which has to be passed, or overridden), then the description written
 * in the client's PR form; the PR is pushed and opened, and the thread moved to PR. A thread with a PR already is
 * just pushed. `skipQuiz` (or a client that can't show the form, which is asked first) opens it with the saved or
 * claude's description, unedited, once confirmed.
 */
export async function openPrFromBoard(board: Board, thread: Thread, { popup, shows, ask }: PrAsking, { skipQuiz = false } = {}) {
	const problem = forwardedMoveProblem(board.project(thread.project), thread, 'pr') ?? moveProblem(board.state(), thread, 'pr');
	if (problem) return board.setMessage(problem);
	let quiz: QuizOutcome | null = null;
	const outcome = await openPr(board, thread, {
		status: text => board.setBusy(text),
		describe: async (cwd, thread, base) => {
			if (skipQuiz || !shows) {
				const draft = thread.drafts?.pr ? 'its saved description' : "claude's description";
				const question = skipQuiz ? `Open #${thread.id}'s PR without the pop quiz, with ${draft}?` : CANT_SHOW_PR_FORM;
				if ((await ask(question)) !== 'y') return null;
				board.setBusy(thread.drafts?.pr ? 'opening PR' : 'claude is writing the PR description');
				return unwrittenPr(board, cwd, thread, base);
			}
			const written = await describePr(board, popup, cwd, { ...thread, branch: thread.branch! }, base);
			quiz = written.quiz;
			return written.draft;
		},
		close: () => popup.close(),
	});
	board.setMessage(quizMessage(resultMessage(outcome), quiz));
}

/** The status line after opening a PR from the board, with how its quiz went. */
export function quizMessage(message: string, quiz: QuizOutcome | null): string {
	if (!quiz) return message;
	if (quiz.result === 'failed') return `⚠ Pop quiz failed (${quiz.score}) — PR not opened`;
	if (quiz.result === 'skipped') {
		if (quiz.reason === 'claude') return `${message} · ⚠ no pop quiz: claude couldn't write one`;
		return `${message} · ${quiz.reason === 'small' ? `no pop quiz: only ${quiz.lines} lines changed` : 'pop quiz skipped'}`;
	}
	return `${message} · pop quiz ${quiz.score}${quiz.result === 'overridden' ? ', opened anyway' : ''}`;
}

/**
 * Record the merge status of the thread's PR, or move the thread on if it's merged: to Follow-up, waking its
 * claude, if it has after-merge checkpoints left, else to Done (cleaning up its worktree). A large conversation
 * (worthFreshStart) isn't resumed for them: a fresh claude reads the plan and checkpoints instead, since the
 * PR has usually sat long enough for the cache to go cold, and the after-merge steps don't need all of it.
 */
export async function checkPr(board: Board, thread: Thread) {
	const project = board.project(thread.project);
	if (thread.column !== 'pr' || !thread.pr || !project) return;
	// gh failing (offline, logged out) just means trying again next time.
	const status = await prStatus(project.path, thread.pr).catch(() => undefined);
	if (!status) return;
	if (status.state !== 'MERGED') {
		// While GitHub is still working out mergeability, keep what we knew so the card doesn't flicker.
		if (status.mergeable !== 'UNKNOWN') board.setMerge(m => ({ ...m, [thread.id]: status }));
		return;
	}
	let left: string | undefined;
	if (thread.local) {
		// Its branch is in the project's checkout, so that has to go back to main first; the next poll tries again.
		// Leaving Local carries uncommitted changes back to the worktree, but Done has none, so they'd be left on main.
		const problem =
			(await localProblem(board, thread, false)) ??
			(inCheckout(project, thread) && (await isDirty(project.path)) ? `#${thread.id} has uncommitted changes — approve them (d, then a) or discard them first` : undefined);
		if (problem) return board.setMessage(`⚠ #${thread.id}'s PR #${thread.pr.number} merged, but it stays in PR until it can leave Local: ${problem}`);
		if (board.statuses()[thread.id] === 'working') return;
		try {
			left = await leaveLocalForDone(board, thread);
		} catch (err) {
			return board.setMessage(`✗ ${errorMessage(err)}`);
		}
	}
	board.setMerge(({ [thread.id]: _, ...rest }) => rest);
	const todos = board.state().threads.find(t => t.id === thread.id)?.todos ?? [];
	const followUp = followUps(todos).length;
	const column = followUp ? 'followup' : 'done';
	const unblocked = unblockedNote(board.state(), thread.id, column);
	board.setColumn(thread.id, column);
	const unstacked = await unstackChildren(project, board.store, thread, true).catch(() => undefined);
	const moved = followUp ? `Follow-up (${followUp} after-merge checkpoint${followUp === 1 ? '' : 's'})` : 'Done';
	board.setMessage([`#${thread.id}'s PR #${thread.pr.number} merged → ${moved}`, left, unblocked, unstacked].filter(Boolean).join('; '));
	const fail = (err: unknown) => board.setMessage(`✗ ${errorMessage(err)}`);
	// Follow-up keeps the worktree (or makes it again, after Local) for its claude to carry on in.
	await syncWorktree(board, { ...thread, local: undefined, column }).catch(fail);
	if (!followUp) return;
	// Through its inbox: an open claude hears it once its turn ends, and a closed one is woken to hear it now.
	await applyRequest(board.store, { id: 'merged', op: 'send', thread: thread.id, from: USER_SENDER, text: followUpPrompt(todos, thread.pr) });
	const latest = board.state().threads.find(t => t.id === thread.id);
	if (!latest) return;
	const fresh = !!latest.transcriptPath && worthFreshStart(contextUse(latest.transcriptPath, { fresh: true }));
	// One open and at its prompt is closed for the fresh one; one still working hears it at its turn's end as usual.
	const quiet = ['stopped', 'idle'].includes(board.statuses()[latest.id] ?? '');
	if (fresh && quiet && board.liveWindows().has(threadWindowName(latest.id))) await closeClaude(board, latest).catch(fail);
	await wakeToHear(board, latest, { fresh }).catch(fail);
}

const REVIEW_DONE: Record<string, string> = { approve: 'Approved', 'request-changes': 'Requested changes on', comment: 'Commented on' };

/** What a PR review submits: approve, request changes or comment, with its text and comments on lines. */
export type PrReview = { event: ReviewEvent; body: string; comments: ReviewComment[] };

/** Submit a review of PR `number`, as written in the PR viewer. */
export async function reviewPr(board: Board, cwd: string, number: number, { event, body, comments }: PrReview) {
	board.setBusy(`reviewing PR #${number}`);
	await submitReview(cwd, number, event, body, comments);
	const lines = comments.length;
	board.setMessage(`${REVIEW_DONE[event]} PR #${number}${lines ? ` with ${lines} line comment${lines === 1 ? '' : 's'}` : ''}`);
}

/** Merge PR `number`, moving `thread`, if it's the thread's, on at once (see checkPr). */
export async function mergeThreadPr(board: Board, cwd: string, number: number, thread?: Thread) {
	board.setBusy(`merging PR #${number}`);
	const method = await mergePr(cwd, number);
	board.setMessage(`Merged PR #${number} (${method})`);
	// Straight to Done rather than on the next poll.
	if (thread) await checkPr(board, thread);
}

