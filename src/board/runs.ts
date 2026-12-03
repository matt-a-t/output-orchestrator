// The project's commands (r), run for a thread in its worktree or for the project's own checkout.

import { openRun, restartCommand, runSessionName, startCommand, stopCommand } from '../commands.js';
import { containerName, containerProject, ensureContainer } from '../container.js';
import type { Project, ProjectCommand, Thread } from '../state.js';
import { inCheckout, threadDir } from '../threads.js';
import type { Board } from './board.js';

/** Who a run is for: the thread whose worktree it runs in, or none for the project's own checkout. */
export type RunTarget = { project: Project; thread?: Thread };

/**
 * The highlighted thread's runs, if it has somewhere to run them (not before its worktree is made,
 * or while it's in IDEAS or archived); otherwise the project checkout's.
 */
export function runTarget(board: Pick<Board, 'state'>, project: Project, thread: Thread | undefined): RunTarget {
	return thread && thread.project === project.name && threadDir(board.state(), thread) ? { project, thread } : { project };
}

export const where = ({ project, thread }: RunTarget) =>
	thread ? `#${thread.id}${inCheckout(project, thread) ? ' (in Local, the project checkout)' : thread.local ? ' (in Local, on its forwarded ports)' : ''}` : `${project.name}'s checkout`;

/**
 * Run `cmd` for the target: start it, run it again if it's finished, or (`restart`) start it over if
 * it's going. A window opens on it unless one's already on it; a running one opens another, since
 * ⏎ on it is asking to see it.
 */
export async function runCommand(board: Board, target: RunTarget, cmd: ProjectCommand, restart: boolean) {
	const { project, thread } = target;
	const session = runSessionName(project, thread, cmd);
	const cwd = (thread && threadDir(board.state(), thread)) || project.path;
	const status = board.runs().get(session);
	const title = `${thread ? `#${thread.id} ` : ''}${cmd.name}`;
	// A thread's runs go in its container, if its project has them; the project checkout's stay on the host.
	const withContainer = containerProject(project);
	let container: string | undefined;
	if (thread && withContainer && (!status || restart || !status.running)) {
		await ensureContainer(withContainer, thread, cwd);
		container = containerName(thread);
	}
	let did: string;
	if (!status) {
		await startCommand(session, project, thread, cmd, cwd, container);
		did = `Started ${cmd.name} for ${where(target)}`;
	} else if (restart || !status.running) {
		await restartCommand(session, project, thread, cmd, cwd, container);
		did = `${status.running ? 'Restarted' : 'Ran'} ${cmd.name} again for ${where(target)}`;
	} else {
		did = `${cmd.name} is running for ${where(target)}`;
	}
	const showing = status && status.attached > 0 && (restart || !status.running);
	const opened = showing ? 'in its open window' : await openRun(session, title);
	await board.refreshWindows();
	board.setMessage(opened.startsWith('✗') ? `${did}; ${opened}` : `${did} — ${opened}`);
}

/** Stop `cmd`'s run for the target. */
export async function stopRun(board: Board, { project, thread }: RunTarget, cmd: ProjectCommand) {
	await stopCommand(runSessionName(project, thread, cmd));
	await board.refreshWindows();
	board.setMessage(`Stopped ${cmd.name} for ${where({ project, thread })}`);
}
