// Reviewing a thread's changes: diffs, comments, approving a step, and rebasing it on main.

import type { CommitForm } from '../formText.js';
import { nextTodo } from '../boardRules.js';
import { errorMessage, stillWorking } from '../errors.js';
import { commit, currentRef, forcePushBranch, hasStaged, rebaseInProgress, rebaseOnto, rebaseTarget, stageAll } from '../git.js';
import type { Thread } from '../state.js';
import { approvedPrompt } from '../threadCommand.js';
import { approvedTodo, conflictPrompt, merged, setTodoStatus, withDrafts } from '../threads.js';
import { pasteInto, threadWindowName, windowNames } from '../tmux.js';
import type { Board } from './board.js';
import { atPrompt, resumeId, stalled, wakeThread } from './claude.js';
import { compactPrompt, compactThenTell } from './compact.js';
import { tellClaude } from './messages.js';
import { checkPr } from './pr.js';
import { inWorktree } from './worktree.js';

/**
 * Approve the step with its message already written (by a client, in its own commit form, after stageStep):
 * commit what stageStep staged, the changes that were reviewed (not any claude made since), tick off its
 * checkpoint and tell claude to move on, with `compact` compacting its conversation first.
 */
export async function commitStep(board: Board, cwd: string, thread: Thread, form: CommitForm, { compact = false } = {}) {
	const waiting = await canTell(board, thread);
	if (!(await hasStaged(cwd))) return board.setMessage('Nothing to commit');
	await commit(cwd, `${form.message}\n`);
	const done = await finishStep(board, thread, waiting, form.message, form.notes, compact);
	board.setMessage(`Committed step on ${thread.branch ?? cwd}${done}${form.notes ? ' (with your comments)' : ''}`);
}

/** Stage the step's changes, for its commit message to be written from; whether there were any. */
export async function stageStep(board: Board, cwd: string): Promise<boolean> {
	const staged = await stageAll(cwd);
	if (!staged) board.setMessage('Nothing to commit');
	return staged;
}

/** y after d on a step with no changes: tick off its checkpoint and tell claude, with nothing to commit. */
export async function approveWithoutChanges(board: Board, cwd: string, thread: Thread) {
	const done = await finishStep(board, thread, await canTell(board, thread));
	board.setMessage(`Marked step done on ${thread.branch ?? cwd}${done}`);
}

/** Whether the thread's claude can be told something now: at its prompt, and not compacting (which its status doesn't show). */
const canTell = async (board: Board, thread: Thread) =>
	!board.state().threads.find(t => t.id === thread.id)?.afterCompact && (await atPrompt(board, thread));

/**
 * The rest of approving a step, committed or not: tick off its checkpoint, drop its commit draft and
 * tell claude, compacting it first with `compact` if there's a next step to go on to. Returns the end of the
 * board's message about both.
 */
async function finishStep(board: Board, thread: Thread, waiting: boolean, commitSubject?: string, notes = '', compact = false): Promise<string> {
	// Approving the step is what ticks off the checkpoint claude handed over.
	const stored = board.state().threads.find(t => t.id === thread.id);
	const todos = stored?.todos ?? [];
	const item = approvedTodo(todos);
	const ticked = item === -1 ? todos : setTodoStatus(todos, item, 'done');
	// The draft was for this step, so the next one can't reuse it.
	board.updateThread(thread.id, { todos: ticked, drafts: withDrafts(stored?.drafts, { commit: null }) });
	const prompt = approvedPrompt(ticked, item, commitSubject, notes, merged(thread));
	const window = threadWindowName(thread.id);
	const open = (await windowNames()).includes(window);
	const next = nextTodo(ticked, merged(thread));
	const said = async (): Promise<string> => {
		if (!prompt) return '';
		// Still compacting since the last step (or being woken to): this waits its turn behind what that left for it.
		if (stored?.afterCompact) return tellClaude(board, thread, prompt, 'busy');
		// A closed claude with no conversation to resume starts afresh, with nothing to compact.
		if (compact && next !== -1 && (open ? waiting : resumeId(thread))) return compactThenTell(board, thread, compactPrompt(ticked, next), prompt, open);
		if (!open) return wakeToTell(board, thread, prompt);
		if (waiting) await pasteInto(window, prompt);
		return `${await tellClaude(board, thread, prompt, waiting ? 'told' : 'busy')}${compact && !waiting ? ', not compacted' : ''}`;
	};
	return `${item === -1 ? '' : ` · ✓ ${todos[item]!.subject}`}${await said()}`;
}

/**
 * Resume a closed claude in the background to hear `prompt` (it may have been closed for sitting idle, see
 * startIdleClose), putting it in the inbox instead if it doesn't start, e.g. while "resume anyway?" is asked.
 * Returns the end of the board's message about it.
 */
function wakeToTell(board: Board, thread: Thread, prompt: string): string {
	void wakeThread(board, thread, prompt)
		.then(async woke => void (woke || (await tellClaude(board, thread, prompt, 'closed'))))
		.catch(err => board.setMessage(`✗ Couldn't wake #${thread.id}: ${errorMessage(err)}`));
	return ' · waking claude to hear it';
}

/** Put comments on the diff to the thread's claude, waking it to hear them if it's closed. */
export async function sendComments(board: Board, thread: Thread, feedback: string) {
	const window = threadWindowName(thread.id);
	if (!(await windowNames()).includes(window)) return board.setMessage(`Sent comments to #${thread.id}${wakeToTell(board, thread, feedback)}`);
	await pasteInto(window, feedback);
	board.setMessage(`Sent comments to #${thread.id}`);
}

/**
 * u: rebase the thread's branch on origin's default branch, or the branch it builds on (see rebaseTarget),
 * keeping uncommitted changes, and push it if it has a PR. Conflicts are left for the thread's claude to resolve (and push).
 */
export const updateFromMain = (board: Board, thread: Thread) =>
	inWorktree(
		board,
		thread,
		async cwd => {
			const status = board.statuses()[thread.id];
			if (status === 'working' && !stalled(board, thread)) return board.setMessage(`⚠ ${stillWorking(thread.id)}`);
			// The conflict prompt would land as its answer.
			if (status === 'waiting') return board.setMessage(`⚠ #${thread.id}'s claude is waiting on a question — answer it first`);
			if (await rebaseInProgress(cwd)) return board.setMessage(`⚠ #${thread.id} is already partway through a rebase — finish or abort it first`);
			const branch = thread.branch ?? (await currentRef(cwd));
			if (/^[0-9a-f]{40}$/.test(branch)) return board.setMessage(`⚠ ${cwd} isn't on a branch`);
			const upstream = await rebaseTarget(cwd, thread);
			// After the thread it built on merged, only its own commits move (see rebaseFrom).
			const rebased = await rebaseOnto(cwd, upstream, thread.rebaseFrom);
			if (thread.rebaseFrom) board.updateThread(thread.id, { rebaseFrom: undefined });
			if (rebased.result === 'up-to-date') return board.setMessage(`#${thread.id} is already on ${upstream}`);
			if (rebased.result === 'conflicts') {
				const count = `${rebased.files.length} file${rebased.files.length === 1 ? '' : 's'}`;
				if (!(await wakeThread(board, thread, conflictPrompt(upstream, rebased.files, !!thread.pr)))) return;
				return board.setMessage(`⚠ Rebasing #${thread.id} on ${upstream} conflicts in ${count} — handed to claude`);
			}
			if (!thread.pr) return board.setMessage(`Rebased #${thread.id} on ${upstream}`);
			await forcePushBranch(cwd, branch);
			board.setMessage(`Rebased #${thread.id} on ${upstream} and pushed`);
			// The push may have fixed the PR's conflicts, so don't wait for the next poll to show it.
			void checkPr(board, thread);
		},
		{ git: true, label: 'rebasing' },
	);
