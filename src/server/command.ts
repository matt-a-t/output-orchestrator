// `oo server`: the board's core in a process of its own, with no terminal board, served on its socket.

import { BoardCore } from '../core/core.js';
import { boardRunning, claimBoard } from '../requests.js';
import { DATA_DIR } from '../state.js';
import { writeClaudeSettings, writeOoSkill } from '../status.js';
import { insideTmux } from '../tmux.js';
import { connectServer } from './client.js';
import { startServer } from './server.js';

export const SERVER_USAGE = `  oo server                   run the board without the terminal board (inside tmux), until stopped
  oo server stop              stop the running oo server`;

export async function serverCommand(args: string[], { dir = DATA_DIR } = {}): Promise<number> {
	const [sub, ...rest] = args;
	if (rest.length || (sub !== undefined && sub !== 'stop')) {
		console.error(`usage:\n${SERVER_USAGE}`);
		return 1;
	}
	if (sub === 'stop') return stopServer(dir);
	// Its claudes' windows and the popups open in tmux.
	if (!insideTmux()) {
		console.error('oo server: run it inside tmux, e.g. in a window of the oo session');
		return 1;
	}
	if (boardRunning(dir)) {
		console.error('oo server: a board is already running (the terminal board, or another oo server)');
		return 1;
	}
	writeClaudeSettings();
	writeOoSkill();
	claimBoard(dir);
	const core = new BoardCore(dir);
	let stopping: Promise<void> | undefined;
	const stop = () =>
		(stopping ??= (async () => {
			log('stopping');
			await server.close();
			core.stop();
		})().then(() => process.exit(0)));
	const server = await startServer(core, { onShutdown: () => void stop() });
	core.onSay(log);
	core.start();
	process.on('SIGINT', () => void stop());
	process.on('SIGTERM', () => void stop());
	log(`listening on ${server.file}`);
	// The server and the core's polls keep it running until stopped.
	return new Promise<number>(() => {});
}

async function stopServer(dir: string): Promise<number> {
	const server = await connectServer(dir);
	if (!server) {
		console.error('oo server: none is running');
		return 1;
	}
	const response = await server.request({ op: 'shutdown' }, { timeoutMs: 10_000 });
	server.close();
	(response.ok ? console.log : console.error)(response.message);
	return response.ok ? 0 : 1;
}

function log(message: string): void {
	if (message) console.log(`${new Date().toLocaleTimeString()} ${message}`);
}
