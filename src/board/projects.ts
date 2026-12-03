// Adding, changing and removing projects (the projects screen, P, and `oo project`).

import { hasWorktree, worktreePath } from '../git.js';
import { isHome, projectProblem, type Project, type State } from '../state.js';

/** The state with `project` saved: added, or in place of the one named `original`; or why it can't be. */
export function saveProject(state: State, project: Project, original?: string): { problem: string } | { state: State; message: string } {
	const problem = projectProblem(state, project, original);
	if (problem) return { problem };
	const old = original === undefined ? undefined : state.projects.find(p => p.name === original);
	if (original !== undefined && !old) return { problem: `No project ${original}` };
	const local = old && state.threads.find(t => t.project === old.name && t.local);
	// The checkout is holding that thread's branch.
	if (old && local && old.path !== project.path) return { problem: `Bring #${local.id} back from Local before changing the path` };
	return {
		state: {
			...state,
			projects: old ? state.projects.map(p => (p === old ? project : p)) : [...state.projects, project],
			threads: state.threads.map(t =>
				// Existing worktrees stay where they are, under the old name.
				old && t.project === old.name ? { ...t, project: project.name, worktree: hasWorktree(t) ? worktreePath(t) : t.worktree } : t,
			),
		},
		message: old ? `Saved ${project.name}` : `Added ${project.name}`,
	};
}

/** Why the project can't be removed, if it can't: the home project, or one with threads not yet archived. */
export function removeProblem(state: State, name: string): string | undefined {
	const project = state.projects.find(p => p.name === name);
	if (!project) return `No project ${name}`;
	if (isHome(project)) return `${name} is the built-in home project and can't be removed`;
	if (state.threads.some(t => t.project === name && t.column !== 'archived')) return `${name} still has unarchived threads`;
}

/** The state without the project, or why it can't be removed. */
export function removeProject(state: State, name: string): { problem: string } | { state: State; message: string } {
	const problem = removeProblem(state, name);
	if (problem) return { problem };
	return { state: { ...state, projects: state.projects.filter(p => p.name !== name) }, message: `Removed ${name}` };
}
