// Moving a thread between columns, and out of them (IDEAS, Done, archived).

import { stillWorking } from '../errors.js';
import { COLUMNS, type Thread } from '../state.js';
import { doneProblem, forwardedMoveProblem, forwardsPorts, merged, moveProblem, moveWarning, priorityOf, shelveProblem, unblockedNote, unstackChildren } from '../threads.js';
import { threadWindowName } from '../tmux.js';
import type { Binding } from './bindings.js';
import { onThread, type Board } from './board.js';
import { restartClaude } from './claude.js';
import { openPrFromBoard } from './pr.js';
import { syncWorktree } from './worktree.js';

export function moveThread(board: Board, thread: Thread, column: (typeof COLUMNS)[number]) {
	if (thread.column === column) return;
	// Its branch is checked out in the project's checkout, not its worktree, until it comes back. Opening its PR works from there.
	const project = board.project(thread.project);
	if (thread.local && !forwardsPorts(project, thread) && column !== 'pr') return board.setMessage(`⚠ #${thread.id} is in Local — o brings it back to the board first`);
	// In Local by forwarding its ports, it moves freely but for Done, which removes its container.
	const forwarded = forwardedMoveProblem(project, thread, column);
	if (forwarded) return board.setMessage(forwarded);
	const problem = moveProblem(board.state(), thread, column);
	if (problem) return board.setMessage(problem);
	const status = board.statuses()[thread.id];
	// Its claude is in plan mode just while it's Planned (see launchClaude), so an open one restarts on the way in or out.
	const restart = (thread.column === 'planned') !== (column === 'planned') && board.liveWindows().has(threadWindowName(thread.id));
	if (restart && status === 'working') return board.setMessage(`⚠ ${stillWorking(thread.id)}`);
	const warning = moveWarning(board.state(), thread, column);
	if (warning) board.setMessage(warning);
	// Done closes its claude window.
	if (column === 'done' && status === 'working') return board.setMessage(`⚠ ${stillWorking(thread.id)}`);
	if (column === 'pr') return void board.run(() => openPrFromBoard(board, thread), 'opening PR');
	const move = async () => {
		const unblocked = unblockedNote(board.state(), thread.id, column);
		board.setColumn(thread.id, column);
		board.showAtEnd(column);
		const project = board.project(thread.project);
		const unstacked = merged({ column }) && project ? await unstackChildren(project, board.store, thread, true) : undefined;
		const note = [unblocked, unstacked].filter(Boolean).join(' · ');
		if (note) board.setMessage(note);
		await syncWorktree(board, { ...thread, column }, thread.column);
		if (restart) await restartClaude(board, { ...thread, column }, column === 'planned' ? 'plan' : 'auto');
	};
	// Follow-up and Done are for merged work, so not while its PR is open.
	if (!merged({ column }) || !thread.pr || !project) return void board.run(move, 'updating worktree');
	board.run(async () => {
		const problem = await doneProblem(project, thread, column);
		if (problem) return board.setMessage(problem);
		await move();
	}, 'checking PR');
}

/** H / L: one column left or right. H on an archived thread brings it back to Done, and on a Planned one shelves it in IDEAS. */
export function moveColumn(board: Board, thread: Thread, delta: number) {
	if (thread.column === 'archived') return delta < 0 && moveThread(board, thread, 'done');
	if (thread.column === 'ideas') return delta > 0 && moveThread(board, thread, 'planned');
	if (thread.column === 'planned' && delta < 0) return shelveThread(board, thread);
	const col = COLUMNS.indexOf(thread.column as (typeof COLUMNS)[number]) + delta;
	if (col < 0 || col >= COLUMNS.length) return;
	moveThread(board, thread, COLUMNS[col]!);
}

/** F: straight to Done, once asked. */
export function finishThread(board: Board, thread: Thread) {
	if (thread.column === 'done') return;
	// Imported threads keep their directory and window.
	const closes = thread.cwd ? '' : ' It closes its claude window and removes its worktree (branch kept).';
	board.ask(`Move #${thread.id} ${thread.title} to Done?${closes}`, () => moveThread(board, thread, 'done'));
}

/** H on a Planned thread: keep it in IDEAS, out of Planned. Like archiving, its claude window closes and its worktree goes (branch kept). */
export const shelveThread = (board: Board, thread: Thread) =>
	board.run(async () => {
		const problem = await shelveProblem(thread, 'ideas');
		if (problem) return board.setMessage(problem);
		if (board.statuses()[thread.id] === 'working') return board.setMessage(`⚠ ${stillWorking(thread.id)}`);
		board.setColumn(thread.id, 'ideas');
		const shown = board.shownColumns().includes('ideas');
		if (shown) board.showAtEnd('ideas');
		board.setMessage(`Moved #${thread.id} to IDEAS${shown ? '' : ' (I shows it)'}`);
		await syncWorktree(board, { ...thread, column: 'ideas' }, thread.column);
	}, 'checking for uncommitted changes');

/** x: archive the thread (an IDEAS one too), once asked, unless it has uncommitted changes. */
export const archiveThread = (board: Board, thread: Thread) =>
	thread.column !== 'archived' &&
	board.run(async () => {
		const problem = await shelveProblem(thread, 'archived');
		if (problem) return board.setMessage(problem);
		board.ask(`Archive #${thread.id}?`, () =>
			board.run(async () => {
				const unblocked = unblockedNote(board.state(), thread.id, 'archived');
				// Through setColumn, so the threads waiting on it stop waiting.
				board.setColumn(thread.id, 'archived');
				const project = board.project(thread.project);
				const unstacked = project ? await unstackChildren(project, board.store, thread, false) : undefined;
				board.setMessage([`Archived #${thread.id}`, unblocked, unstacked].filter(Boolean).join(' · '));
				await syncWorktree(board, { ...thread, column: 'archived' }, thread.column);
			}, 'archiving'),
		);
	}, 'checking for uncommitted changes');

/**
 * J / K: swap the thread with `neighbour`, the one above or below it as the client shows the column. The
 * column keeps priorities together, so only among threads of the same priority; false (having said why) if not.
 */
export function swapThreads(board: Board, thread: Thread, neighbour: Thread, delta: number): boolean {
	const [a, b] = [thread, neighbour].map(t => board.state().threads.find(x => x.id === t.id));
	if (!a || !b || a.column !== b.column) return false;
	if (priorityOf(a) !== priorityOf(b)) {
		board.setMessage(`⚠ #${a.id} is at the ${delta < 0 ? 'top' : 'bottom'} of its ${priorityOf(a)} priority threads — ! changes its priority`);
		return false;
	}
	board.setState(s => {
		const threads = [...s.threads];
		const i = threads.findIndex(t => t.id === a.id);
		const j = threads.findIndex(t => t.id === b.id);
		[threads[i], threads[j]] = [threads[j]!, threads[i]!];
		return { ...s, threads };
	});
	return true;
}

export const moveKeys: Binding[] = [
	{
		key: 'H',
		run: onThread((board, thread) => moveColumn(board, thread, -1), { hidden: true }),
		help: { section: 'Board', keys: 'H/L', what: 'move the thread a column (H: Planned → IDEAS, archived → Done; L: IDEAS → Planned)' },
	},
	{ key: 'L', run: onThread((board, thread) => moveColumn(board, thread, 1), { hidden: true }) },
	{ key: 'F', run: onThread(finishThread), help: { section: 'Board', what: 'straight to Done' } },
	{ key: 'x', run: onThread(archiveThread, { hidden: true }), help: { section: 'Board', what: 'archive (an IDEAS one too)' } },
];
