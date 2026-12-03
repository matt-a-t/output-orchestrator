// `oo server`: the board's core in a process of its own, served on its socket, with the terminal board (and
// `oo thread`) as its clients. `oo` starts one in a window of its own when none is running.

import { setTimeout as sleep } from 'node:timers/promises';
import { execa } from 'execa';
import { BoardCore } from '../core/core.js';
import { boardRunning, claimBoard } from '../requests.js';
import { DATA_DIR } from '../state.js';
import { OO_COMMAND, writeClaudeSettings, writeOoSkill } from '../status.js';
import { insideTmux, labelWindow, SERVER_LABEL, SERVER_WINDOW, windowNames } from '../tmux.js';
import { connectServer } from './client.js';
import { socketFile } from './protocol.js';
import { listening, startServer } from './server.js';

export const SERVER_USAGE = `  oo server                   run the board (oo starts it in its own window when none is running)
  oo server stop              stop it; the board waits for it to come back
  oo server restart           stop it and start it again in its window, e.g. after a rebuild`;

export async function serverCommand(args: string[], { dir = DATA_DIR } = {}): Promise<number> {
	const [sub, ...rest] = args;
	if (rest.length || (sub !== undefined && sub !== 'stop' && sub !== 'restart')) {
		console.error(`usage:\n${SERVER_USAGE}`);
		return 1;
	}
	if (sub === 'stop') return (await stopServer(dir)) ? 0 : 1;
	if (sub === 'restart') {
		if (!insideTmux()) return fail('run it inside tmux, e.g. in a window of the oo session');
		await stopServer(dir, { quiet: true });
		const started = await ensureServer(dir);
		if (started) console.log('Restarted the oo server');
		return started ? 0 : 1;
	}
	return runServer(dir);
}

/** The server itself, until stopped. */
async function runServer(dir: string): Promise<number> {
	// Its claudes' windows and the popups open in tmux.
	if (!insideTmux()) return fail('run it inside tmux, e.g. in a window of the oo session');
	if (boardRunning(dir)) return fail('one is already running');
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
	process.on('SIGHUP', () => void stop());
	log(`listening on ${server.file}`);
	// The server and the core's polls keep it running until stopped.
	return new Promise<number>(() => {});
}

/**
 * Start the server in its own window (SERVER_WINDOW) of this tmux session, unless one is listening already,
 * and wait for it to listen; false (having said why) if it doesn't.
 */
export async function ensureServer(dir = DATA_DIR, { timeoutMs = 15_000 } = {}): Promise<boolean> {
	const file = socketFile(dir);
	const listens = async () => {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			if (await listening(file)) return true;
			await sleep(100);
		}
		return false;
	};
	if (await listening(file)) return true;
	// One starting up (another oo got there first) is waited for.
	if (boardRunning(dir)) {
		if (await listens()) return true;
		return refuse("a board is running that doesn't listen on a socket (one from before oo server?): quit it first");
	}
	// A window left from a server that died (it shows why): replaced by this one.
	if ((await windowNames()).includes(SERVER_WINDOW)) await execa('tmux', ['kill-window', '-t', `:${SERVER_WINDOW}`], { reject: false });
	// Stopped, its window closes; failing, it stays open to show why.
	const keepOnFailure = 'status=0; "$@" || { status=$?; echo; echo "oo server exited ($status)"; exec sleep 86400; }';
	await execa('tmux', ['new-window', '-d', '-n', SERVER_WINDOW, 'sh', '-c', keepOnFailure, 'sh', ...OO_COMMAND, 'server']);
	await labelWindow(SERVER_WINDOW, SERVER_LABEL).catch(() => {});
	if (await listens()) return true;
	return refuse(`it didn't start within ${timeoutMs / 1000}s; its window (${SERVER_WINDOW}) says why`);
}

/** Ask the running server to stop, and wait for it to be gone; false (having said why) if none was running or it didn't stop. */
async function stopServer(dir: string, { quiet = false, timeoutMs = 15_000 } = {}): Promise<boolean> {
	const server = await connectServer(dir);
	if (!server) {
		if (!quiet) fail('none is running');
		return false;
	}
	const pid = server.hello?.pid;
	const response = await server.request({ op: 'shutdown' }, { timeoutMs: 10_000 });
	server.close();
	if (!response.ok) return refuse(response.message);
	const deadline = Date.now() + timeoutMs;
	// Gone once it no longer listens and its process has exited (and with it, its claim on the board).
	while (Date.now() < deadline) {
		if (!(await listening(socketFile(dir))) && !alive(pid)) {
			if (!quiet) console.log('Stopped the oo server');
			return true;
		}
		await sleep(100);
	}
	return refuse(`it didn't stop within ${timeoutMs / 1000}s`);
}

function alive(pid: number | undefined): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/** Say why not, for a step that answers whether it worked. */
function refuse(message: string): false {
	fail(message);
	return false;
}

function fail(message: string): number {
	console.error(`oo server: ${message}`);
	return 1;
}

function log(message: string): void {
	if (message) console.log(`${new Date().toLocaleTimeString()} ${message}`);
}
