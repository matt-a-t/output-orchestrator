// `oo server`: the board's core in a process of its own, served on its socket, with the terminal board (and
// `oo thread`) as its clients. `oo` starts one in a window of its own when none is running.

import { setTimeout as sleep } from 'node:timers/promises';
import { execa } from 'execa';
import { BoardCore } from '../core/core.js';
import { errorMessage } from '../errors.js';
import { boardRunning, claimBoard } from '../requests.js';
import { DATA_DIR } from '../state.js';
import { OO_COMMAND, writeClaudeSettings, writeOoSkill } from '../status.js';
import { insideTmux, labelWindow, SERVER_LABEL, SERVER_WINDOW } from '../tmux.js';
import { connectServer } from './client.js';
import { oldSocketFile, socketFile } from './protocol.js';
import { listening, startServer } from './server.js';
import { startWeb, type WebServer } from './web.js';
import { webPort } from './webCommand.js';
import { webToken } from './webToken.js';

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
		// Started again where it ran, not in whichever tmux session this was run from.
		const session = await serverSession();
		await stopServer(dir, { quiet: true });
		const started = await ensureServer(dir, { session });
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
			await web?.close();
			await server.close();
			core.stop();
		})().then(() => process.exit(0)));
	let web: WebServer | undefined;
	const server = await startServer(core, { onShutdown: () => void stop() });
	core.onSay(log);
	core.start();
	process.on('SIGINT', () => void stop());
	process.on('SIGTERM', () => void stop());
	process.on('SIGHUP', () => void stop());
	log(`listening on ${server.file}`);
	// For the web page (oo web); a port that's taken leaves the board as it is, without it.
	const port = webPort();
	if (port) {
		webToken(dir);
		web = await startWeb(server.hub, { port, token: () => webToken(dir) }).catch((err: unknown) => {
			log(`the web page isn't served: ${errorMessage(err)}`);
			return undefined;
		});
		if (web) log(`serving the web page on http://127.0.0.1:${web.port} (oo web for its link)`);
	}
	// The server and the core's polls keep it running until stopped.
	return new Promise<number>(() => {});
}

/**
 * Start the server in its own window (SERVER_WINDOW) of this tmux session, unless one is listening already,
 * and wait for it to listen; false (having said why) if it doesn't.
 */
export async function ensureServer(dir = DATA_DIR, { timeoutMs = 15_000, session }: { timeoutMs?: number; session?: string } = {}): Promise<boolean> {
	const file = socketFile(dir);
	const listens = () => waitUntil(() => listening(file), timeoutMs);
	if (await listening(file)) return true;
	// One starting up (another oo got there first) is waited for.
	if (boardRunning(dir)) {
		if (await listens()) return true;
		return refuse("a board is running that doesn't listen on its socket (one from an older build?): run oo server restart, or quit it if it's from before oo server");
	}
	// A window left from a server that died (it shows why): replaced by this one.
	const left = await serverSession();
	if (left) await execa('tmux', ['kill-window', '-t', `${left}:${SERVER_WINDOW}`], { reject: false });
	// Stopped, its window closes; failing, it stays open to show why.
	const keepOnFailure = 'status=0; "$@" || { status=$?; echo; echo "oo server exited ($status)"; exec sleep 86400; }';
	// It runs every claude, hook, git and gh call, so it gets this shell's environment (tokens, PATH), as the
	// board did when it ran them itself; tmux would give it the session's instead.
	const env = Object.entries(process.env).flatMap(([name, value]) => (value === undefined || name === 'TMUX' || name === 'TMUX_PANE' ? [] : ['-e', `${name}=${value}`]));
	const target = session ?? left;
	await execa('tmux', ['new-window', '-d', ...(target ? ['-t', `${target}:`] : []), '-n', SERVER_WINDOW, ...env, 'sh', '-c', keepOnFailure, 'sh', ...OO_COMMAND, 'server']);
	await labelWindow(target ? `${target}:${SERVER_WINDOW}` : SERVER_WINDOW, SERVER_LABEL).catch(() => {});
	if (await listens()) return true;
	return refuse(`it didn't start within ${timeoutMs / 1000}s; its window (${SERVER_WINDOW}) says why`);
}

/** Ask the running server to stop, and wait for it to be gone; false (having said why) if none was running or it didn't stop. */
export async function stopServer(dir: string, { quiet = false, timeoutMs = 15_000 } = {}): Promise<boolean> {
	let file = socketFile(dir);
	let server = await connectServer(dir);
	if (!server) {
		// One from a build before the private dir listens where it used to be.
		file = oldSocketFile(dir);
		server = await connectServer(dir, { file });
	}
	if (!server) {
		if (!quiet) fail('none is running');
		return false;
	}
	const response = await server.request({ op: 'shutdown' }, { timeoutMs: 10_000 });
	server.close();
	if (!response.ok) return refuse(response.message);
	// Gone once it no longer listens and its process has exited, and with it, its claim on the board.
	const gone = await waitUntil(async () => !(await listening(file)) && !boardRunning(dir), timeoutMs);
	if (!gone) return refuse(`it didn't stop within ${timeoutMs / 1000}s`);
	if (!quiet) console.log('Stopped the oo server');
	return true;
}

/** The tmux session (its id) the server's window is in, if there is one. */
async function serverSession(): Promise<string | undefined> {
	const { stdout } = await execa('tmux', ['list-windows', '-a', '-F', '#{session_id}\t#{window_name}'], { reject: false });
	return stdout
		.split('\n')
		.map(line => line.split('\t'))
		.find(([, name]) => name === SERVER_WINDOW)?.[0];
}

/** Whether `done` comes true, checking every 100ms, within `timeoutMs`. */
async function waitUntil(done: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await done()) return true;
		await sleep(100);
	}
	return false;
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
