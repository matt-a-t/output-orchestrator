// The keys whose popups (diffs, vim, the PR viewer) open in the client's tmux, before the server is sent what they
// gave: approving a step, commenting on a diff, viewing a PR.

import type { DiffKind } from '../git.js';
import { openPrInBrowser } from '../prHost.js';
import { reviewDiff, showDiff, showPr } from '../review.js';
import { openShellTab } from '../shell.js';
import type { Thread } from '../state.js';
import { approvedTodo } from '../threads.js';
import { inWorktree } from '../board/worktree.js';
import type { ClientBoard } from './board.js';

/** The thread as the board has it now, for a draft saved after the key's copy was taken. */
const latest = (board: ClientBoard, thread: Thread) => board.state().threads.find(t => t.id === thread.id) ?? thread;

/**
 * d / D: the step's (uncommitted) or whole thread's diff, approving the step from it if asked. A step with no
 * changes but a checkpoint to tick off can be approved without them.
 */
export const diffThread = (board: ClientBoard, thread: Thread, kind: DiffKind) =>
	inWorktree(
		board,
		thread,
		async cwd => {
			const result = await showDiff(cwd, kind, thread);
			if (result === 'empty') {
				const todos = latest(board, thread).todos ?? [];
				const item = approvedTodo(todos);
				if (kind === 'step' && item !== -1) {
					return board.ask(`No step changes — mark "${todos[item]!.subject}" done?`, () => void board.command({ op: 'approve', thread: thread.id, withoutChanges: true }));
				}
				return board.setMessage(`No ${kind} changes`);
			}
			// The server stages it, has claude draft the message for the commit form (in this client's popup) and commits it.
			if (result === 'approved') await board.command({ op: 'approve', thread: thread.id });
		},
		{ git: true },
	);

/** c: comment on the diff in vim and send the comments to the thread's claude, waking it if it's closed. */
export const commentOnDiff = (board: ClientBoard, thread: Thread) =>
	inWorktree(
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
	return inWorktree(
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
export const openShell = (board: ClientBoard, thread: Thread) => inWorktree(board, thread, async () => board.setMessage(await openShellTab(thread)));
