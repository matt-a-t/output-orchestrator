// Adding threads from the board: a new one from the `n` form, or one imported from a claude chat outside it (N).

import { errorMessage } from '../errors.js';
import { runNewThreadHook } from '../hooks.js';
import type { NewThreadSubmit } from '../newThreadForm.js';
import type { Project, Thread } from '../state.js';
import { addThread, createWorktree, withPriority } from '../threads.js';
import { fetchTicket, ticketUrl } from '../tickets.js';
import { recentlyActive, type OutsideThread } from '../transcripts.js';
import type { Board } from './board.js';
import { launchClaude } from './claude.js';

/**
 * Create the thread from the form, titled and planned from its ticket when it has one, then run the
 * project's new thread hook and start its claude in the background on the initial prompt, if there
 * is one. With a prompt, the worktree comes first so the hook runs in it.
 */
export const submitNewThread = (board: Board, { project: name, ticketKey, title, prompt, priority }: NewThreadSubmit) =>
	board.run(async () => {
		const project = board.project(name)!;
		const thread = await threadFromForm(board, project, { title, ...withPriority(priority) }, ticketKey);
		if (!thread) return;
		const change = prompt && !thread.cwd ? await createWorktree(project, thread) : undefined;
		if (change?.patch) board.updateThread(thread.id, change.patch);
		const created = { ...thread, ...change?.patch };
		const ran = await runNewThreadHook(project, created, prompt);
		if (prompt) await launchClaude(board, created, created.cwd ?? change!.path, { background: true, prompt });
		const done = `Created #${thread.id}${thread.ticket ? ` for ${thread.ticket.key}` : ''}`;
		if (ran || prompt) board.setMessage([done, ran, prompt && 'started claude on your prompt'].filter(Boolean).join(' · '));
	}, ticketKey ? `reading ${ticketKey}` : 'creating thread');

async function threadFromForm(board: Board, project: Project, fields: NewFields, ticketKey?: string): Promise<Thread | undefined> {
	const { title } = fields;
	if (!ticketKey) return createThread(board, project.name, fields);
	const ticket = await fetchTicket(project, ticketKey).catch((err: unknown) => {
		board.setMessage(`⚠ Couldn't read ${ticketKey}: ${errorMessage(err)}`);
		return undefined;
	});
	// Its description stays on the ticket, not the plan: anyone can file an issue, and claude follows plans.
	if (ticket) return createThread(board, project.name, { ...fields, title: title || ticket.summary, ticket: { ...ticket, key: ticketKey } });
	// Without the ticket there's nothing to title the thread after.
	if (!title) return void board.setMessage(`✗ Couldn't read ${ticketKey}, so it needs a title — press n to try again`);
	const url = await ticketUrl(project, ticketKey).catch(() => '');
	return createThread(board, project.name, { ...fields, ticket: { key: ticketKey, url } });
}

// What the form sets on the new thread besides its project.
type NewFields = Pick<Thread, 'title' | 'priority'> & Partial<Pick<Thread, 'ticket'>>;

function createThread(board: Board, project: string, fields: NewFields) {
	const { thread } = addThread(board.state(), { project, ...fields, origin: 'board' });
	board.setState(s => ({ ...s, threads: [...s.threads, thread] }));
	board.showAtEnd('planned');
	const { ticket } = thread;
	const outsider = ticket?.outsider ? ` · ⚠ ${ticket.key} is by ${ticket.author ?? 'someone'}, not a collaborator` : '';
	board.setMessage(`Created #${thread.id}${ticket ? ` for ${ticket.key}` : ''} — e to add a plan${outsider}`);
	return thread;
}

/** N: add a claude chat from outside the board as a Planned thread, unless it's already one. */
/** What importing a thread needs of the claude thread it's made from. */
export type ImportedThread = Pick<OutsideThread, 'id' | 'transcriptPath' | 'cwd' | 'title' | 'firstPrompt'>;

export function importThread(board: Board, project: string, outside: ImportedThread) {
	const linked = board.state().threads.find(t => t.sessionId === outside.id);
	if (linked) return board.setMessage(`That thread is already imported as #${linked.id}`);
	const { thread } = addThread(board.state(), {
		title: outside.title,
		plan: outside.title === outside.firstPrompt ? '' : outside.firstPrompt,
		project,
		sessionId: outside.id,
		transcriptPath: outside.transcriptPath,
		cwd: outside.cwd,
		origin: 'import',
	});
	board.setState(s => ({ ...s, threads: [...s.threads, thread] }));
	board.showAtEnd('planned');
	board.setMessage(
		recentlyActive(outside.transcriptPath)
			? `⚠ Imported #${thread.id}, but it looks active elsewhere — close it there before ⏎`
			: `Imported #${thread.id} — ⏎ resumes it`,
	);
}
