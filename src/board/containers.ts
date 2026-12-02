// Threads' containers (see container.ts) across board runs: quitting the board leaves them running, like tmux
// windows, so starting it again clears out the ones nothing needs any more and picks up the others' ports.

import { containerProject, knownPorts, publishedPorts, removeContainer, strayContainers, threadContainers } from '../container.js';
import type { BoardCore } from '../core/core.js';
import type { Board } from './board.js';
import { restoreForwards } from './local.js';

/** Once, as the board starts. Redraws when it's found the ports, for the cards. No docker means nothing to do. */
export function startContainerSweep(core: BoardCore, board: Board): () => void {
	const { threads, projects } = board.state();
	// Only worth a docker call if some project uses containers.
	if (!projects.some(p => containerProject(p))) return () => {};
	void (async () => {
		const containers = await threadContainers();
		const stray = strayContainers(containers, threads, projects);
		const kept = [...containers.keys()].filter(name => !stray.includes(name));
		await Promise.all([...stray.map(removeContainer), ...kept.map(async name => knownPorts.set(name, await publishedPorts(name)))]);
		await restoreForwards(board);
		if (stray.length) board.setMessage(`Removed ${stray.length} container${stray.length === 1 ? '' : 's'} no thread needs any more`);
		core.setLive();
	})().catch(() => {});
	// Nothing to stop: it runs once, and what it finds is kept either way.
	return () => {};
}
