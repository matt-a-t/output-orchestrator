// Saving the fields of a thread edited on its details screen (e).

import { renameBranch } from '../git.js';
import type { Priority, Thread } from '../state.js';
import { priorityOf, withPriority } from '../threads.js';
import { normalizeKey, ticketUrl } from '../tickets.js';
import type { Board, Outcome } from './board.js';

/** The fields the details screen edits: the ticket as its key, and normal priority spelled out. */
export type ThreadFields = Pick<Thread, 'title' | 'project' | 'color'> & { base: string; ticket: string; priority: Priority };

export const fieldsOf = (t: Thread): ThreadFields => ({ title: t.title, ticket: t.ticket?.key ?? '', project: t.project, color: t.color, priority: priorityOf(t), base: t.base ?? '' });

/**
 * Save `changes` to the thread's fields, the rest staying as they are now (so what claude changed meanwhile isn't
 * put back). A new ticket is looked up, and the branch follows it while that's safe (see renameBranch).
 */
export async function saveThreadFields(board: Board, threadId: string, changes: Partial<ThreadFields>): Promise<Outcome> {
	const thread = board.state().threads.find(t => t.id === threadId);
	if (!thread) return { ok: false, message: `✗ No thread #${threadId}` };
	const draft = { ...fieldsOf(thread), ...changes };
	const title = draft.title.trim();
	if (!title) return { ok: false, message: '✗ Title is empty' };
	// The branch and worktree belong to the old project's repo.
	if (draft.project !== thread.project && (thread.branch || thread.cwd)) {
		return { ok: false, message: `✗ #${thread.id} already has work in ${thread.project}; it can't move project` };
	}
	const project = board.project(draft.project);
	if (!project) return { ok: false, message: `✗ No project ${draft.project}` };
	const key = draft.ticket.trim() ? normalizeKey(project, draft.ticket) : undefined;
	if (draft.ticket.trim() && !key) {
		if (project.tracker === 'none') return { ok: false, message: `✗ ${draft.project} has no ticket tracker; set one on the projects screen (P)` };
		return { ok: false, message: `✗ Not a ${project.tracker === 'github' ? 'GitHub issue number' : 'Jira key'}: ${draft.ticket.trim()}` };
	}
	const { ticket: _, priority, ...rest } = draft;
	const fields = { ...rest, title, base: draft.base.trim() || undefined, ...withPriority(priority) };
	if (key === thread.ticket?.key) {
		board.updateThread(thread.id, { ...fields, ticket: thread.ticket });
		return { ok: true, message: `Saved #${thread.id}` };
	}
	const ticket = key ? { key, url: await ticketUrl(project, key).catch(() => '') } : undefined;
	// The branch is named after the ticket (see branchName), so follow it while that's still safe.
	const renamed = thread.branch ? await renameBranch(project.path, { ...thread, title, ticket }) : {};
	board.updateThread(thread.id, { ...fields, ticket, ...(renamed.branch ? { branch: renamed.branch } : {}) });
	// "Renamed…" or "⚠ Kept…" says it was saved too.
	return { ok: true, message: renamed.message ?? `Saved #${thread.id}` };
}
