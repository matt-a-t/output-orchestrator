// How `oo thread …` changes the board while it's running. The board keeps state in memory and
// overwrites state.json whenever it saves, so nothing else may write that file meanwhile: the CLI
// sends it a request over its socket (see server/), or where that can't be reached (from a thread's
// container), appends one to requests.jsonl, which the board applies, appending a response.
import { randomUUID } from 'node:crypto';
import type { TicketRequest } from './tickets.js';
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { JsonlReader } from './jsonl.js';
import { connectServer } from './server/client.js';
import type { TodoItem } from './threads.js';
import type { QuizRecord } from './quiz.js';
import { DATA_DIR, ensureDataDir, PRIVATE_FILE, type Column, type Priority, type Thread, type TodoStatus } from './state.js';

/** Thread ids and project names are resolved by the CLI, so the board doesn't need its cwd. */
export type Request =
	// `from`: the thread whose branch it builds on, and is blocked by (see stackedOn).
	| { id: string; op: 'add'; project: string; title: string; plan: string; ticket?: TicketRequest; from?: string }
	// `fresh`: once its claude stops, swap it for a fresh one on the thread's plan (see Thread's freshStart).
	| { id: string; op: 'move'; thread: string; column: Column; fresh?: boolean }
	// Only the board can do this one (it checks out, moves claude and runs hooks); 'toggle' is what o does.
	| { id: string; op: 'local'; thread: string; local: boolean | 'toggle' }
	// Board-only too (it pushes, opens the PR and runs hooks); without a body, claude drafts the PR, and the title too unless given.
	// `quiz`: the pop quiz a client took before writing the description, kept on the thread for z (see popQuiz).
	// `asWritten`: the title and body are final, the ticket's prefix and link already in them or taken out by hand.
	| { id: string; op: 'pr'; thread: string; title?: string; body?: string; quiz?: QuizRecord; asWritten?: boolean }
	| { id: string; op: 'plan'; thread: string; plan: string }
	// Set or replace the thread's ticket, or with null clear it; the branch follows it while that's safe (see renameBranch).
	| { id: string; op: 'ticket'; thread: string; ticket: TicketRequest | null }
	| { id: string; op: 'priority'; thread: string; priority: Priority }
	// Save (or with null, clear) the messages the commit and PR forms open with; one left out stays as it is.
	| { id: string; op: 'draft'; thread: string; commit?: string | null; pr?: { title: string; body: string } | null }
	| { id: string; op: 'todos'; thread: string; items: TodoItem[] }
	// `item` counts from 1, as `oo thread show` lists them.
	| { id: string; op: 'todo'; thread: string; item: number; status: TodoStatus }
	// `from` is the sending thread's id, or UNVERIFIED_SENDER (see Message); `wake` (board-only) resumes a closed claude to hear it.
	| { id: string; op: 'send'; thread: string; from: string; text: string; wake?: boolean }
	// The thread's first `count` undelivered messages have been put to its claude.
	| { id: string; op: 'delivered'; thread: string; count: number }
	| { id: string; op: 'block'; thread: string; blocker: string }
	// Without a blocker, it clears them all.
	| { id: string; op: 'unblock'; thread: string; blocker?: string };
export type Response = { id: string; ok: boolean; message: string; thread?: string };

export const requestsFile = (dir = DATA_DIR) => join(dir, 'requests.jsonl');
export const responsesFile = (dir = DATA_DIR) => join(dir, 'responses.jsonl');
const pidFile = (dir: string) => join(dir, 'board.pid');

// The board touches its pid file this often, for `oo` in a thread's container, which can't see the board's process.
const HEARTBEAT_MS = 2000;
// A pid file touched within this long is a running board's.
const FRESH_MS = 10_000;
let heartbeat: NodeJS.Timeout | undefined;

/** Record that this process is the board, until it exits; requests from before it started are dropped. */
export function claimBoard(dir = DATA_DIR): void {
	ensureDataDir(dir);
	writeFileSync(requestsFile(dir), '', { mode: PRIVATE_FILE });
	writeFileSync(responsesFile(dir), '', { mode: PRIVATE_FILE });
	writeFileSync(pidFile(dir), String(process.pid), { mode: PRIVATE_FILE });
	clearInterval(heartbeat);
	heartbeat = setInterval(() => {
		try {
			const now = new Date();
			if (boardPid(dir) === process.pid) utimesSync(pidFile(dir), now, now);
		} catch {}
	}, HEARTBEAT_MS);
	heartbeat.unref();
	process.on('exit', () => releaseBoard(dir));
}

export function releaseBoard(dir = DATA_DIR): void {
	clearInterval(heartbeat);
	heartbeat = undefined;
	// Only if it's still ours.
	if (boardPid(dir) === process.pid) rmSync(pidFile(dir), { force: true });
}

function boardPid(dir: string): number | undefined {
	try {
		return Number(readFileSync(pidFile(dir), 'utf8').trim()) || undefined;
	} catch {}
}

/** Whether this process runs in a docker container, where the host's pids mean nothing. */
const IN_CONTAINER = existsSync('/.dockerenv');

/**
 * Whether a board is running; a pid file left by one that died doesn't count. On the host its pid says so; in a
 * thread's container, which has pids of its own (the board's might even be one of them), its heartbeat does.
 */
export function boardRunning(dir = DATA_DIR, { inContainer = IN_CONTAINER, now = Date.now() } = {}): boolean {
	const pid = boardPid(dir);
	if (!pid) return false;
	if (inContainer) return fresh(dir, now);
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		// EPERM: it exists but isn't ours to signal.
		return (err as NodeJS.ErrnoException).code === 'EPERM';
	}
}

function fresh(dir: string, now: number): boolean {
	try {
		return now - statSync(pidFile(dir)).mtimeMs < FRESH_MS;
	} catch {
		return false;
	}
}

const REQUEST_OPS = ['add', 'move', 'local', 'pr', 'plan', 'ticket', 'priority', 'draft', 'todos', 'todo', 'send', 'delivered', 'block', 'unblock'] as const;
// Doesn't compile if an op is missing above: the board would refuse its requests as unknown.
const allOps: [Exclude<Request['op'], (typeof REQUEST_OPS)[number]>] extends [never] ? true : never = true;
void allOps;

export const isKnownOp = (op: string): op is Request['op'] => (REQUEST_OPS as readonly string[]).includes(op);
const isAnyRequest = (r: any) => typeof r.id === 'string' && typeof r.op === 'string';
const isResponse = (r: any) => typeof r.id === 'string' && typeof r.ok === 'boolean';

/** What the board says to a request from a CLI built after it started. */
export const unknownOp = (op: string) => `The running board doesn't know \`oo thread ${op}\`; restart it (oo server restart) to pick up the new version`;

/**
 * The board's side: new requests since the last read. One it doesn't know (from a CLI built after the
 * board started) is answered here, so the CLI fails with that instead of waiting out its timeout.
 */
export class RequestReader {
	private readonly reader: JsonlReader<{ id: string; op: string }>;

	constructor(private readonly dir = DATA_DIR) {
		this.reader = new JsonlReader(requestsFile(dir), isAnyRequest);
	}

	read(): Request[] {
		return this.reader.read().filter((request): request is Request => {
			if (isKnownOp(request.op)) return true;
			respond({ id: request.id, ok: false, message: unknownOp(request.op) }, this.dir);
			return false;
		});
	}
}

export function respond(response: Response, dir = DATA_DIR): void {
	appendFileSync(responsesFile(dir), JSON.stringify(response) + '\n', { mode: PRIVATE_FILE });
}

export type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

/**
 * The CLI's side: send the request and wait for the board's response, over its socket if it can be reached,
 * else through requests.jsonl. Gives up after `timeoutMs` (creating a worktree can take a while) or as soon as
 * the board stops running.
 */
export async function sendRequest(
	request: DistributiveOmit<Request, 'id'>,
	{ dir = DATA_DIR, timeoutMs = 30_000, pollMs = 100 } = {},
): Promise<Response> {
	const server = await connectServer(dir);
	if (server) {
		try {
			return await server.request(request, { timeoutMs });
		} finally {
			server.close();
		}
	}
	return sendRequestFile(request, { dir, timeoutMs, pollMs });
}

/** What a request gets when the board stops before answering it. */
export const CLOSED_BEFORE_ANSWERING = 'The board closed before answering';
/** What a request gets when the board takes longer than `timeoutMs` to answer it. */
// The board applies requests one at a time, so this one may be queued behind a slow pr, local or hook.
export const noAnswerWithin = (timeoutMs: number) => `The board didn't answer within ${timeoutMs / 1000}s; it may be busy with another request and still apply this one`;

/** sendRequest through requests.jsonl, for a board whose socket can't be reached. */
async function sendRequestFile(
	request: DistributiveOmit<Request, 'id'>,
	{ dir = DATA_DIR, timeoutMs = 30_000, pollMs = 100 } = {},
): Promise<Response> {
	const id = randomUUID();
	// Read from the current end, so a large old file isn't scanned every time.
	const reader = new JsonlReader<Response>(responsesFile(dir), isResponse);
	reader.read();
	appendFileSync(requestsFile(dir), JSON.stringify({ ...request, id }) + '\n', { mode: PRIVATE_FILE });
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const response = reader.read().find(r => r.id === id);
		if (response) return response;
		if (!boardRunning(dir)) return { id, ok: false, message: CLOSED_BEFORE_ANSWERING };
		await sleep(pollMs);
	}
	return { id, ok: false, message: noAnswerWithin(timeoutMs) };
}
