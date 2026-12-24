import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { TestContext } from 'node:test';
import { execa } from 'execa';
import { boardOn, type Board, type BoardData, type BoardUi } from './board/board.js';
import type { ClientBoard } from './client/board.js';
import type { Reply } from './server/protocol.js';
import { jobTracker } from './board/jobs.js';
import type { PrStatus } from './prHost.js';
import { COLUMNS, saveState, type State, type Thread } from './state.js';
import { setColumn } from './threads.js';

// Moves to Done/archived close the thread's tmux window; point tmux at a socket dir with no server
// so tests can't touch the real board's windows.
delete process.env.TMUX;
process.env.TMUX_TMPDIR = mkdtempSync(join(tmpdir(), 'oo-tmux-'));

/**
 * A data dir with state.json holding project "p" (at `<dir>/p`, with a `sub` folder) and `threads`.
 * Give threads a `cwd` (like imported ones) so they have a directory without git worktrees.
 */
export function fixture(threads: Partial<Thread>[] = []): { dir: string; project: string; state: State } {
	const dir = mkdtempSync(join(tmpdir(), 'oo-test-'));
	const project = join(dir, 'p');
	mkdirSync(join(project, 'sub'), { recursive: true });
	const now = new Date().toISOString();
	const state: State = {
		version: 1,
		projects: [{ name: 'p', abbrev: '', path: project, worktrees: true, color: 'cyan', wakePrompt: '', closeIdleAfter: 30, hooks: {}, commands: [], tracker: 'none', jiraSite: '', jiraProject: '', jev: false }],
		threads: threads.map((t, i) => ({
			id: String(i + 1),
			title: `thread ${i + 1}`,
			plan: '',
			project: 'p',
			column: 'planned',
			createdAt: now,
			updatedAt: now,
			...t,
		})),
	};
	saveState(state, join(dir, 'state.json'));
	return { dir, project, state };
}

/** Collect what's printed with console.log/error during the test. */
export function capture(t: TestContext): { out: () => string; err: () => string } {
	const out: string[] = [];
	const err: string[] = [];
	t.mock.method(console, 'log', (...args: unknown[]) => void out.push(args.join(' ')));
	t.mock.method(console, 'error', (...args: unknown[]) => void err.push(args.join(' ')));
	return { out: () => out.join('\n'), err: () => err.join('\n') };
}

// Tests stand in for gh with fakeGh. Should the real one be reached anyway, it has no login to act with.
process.env.GH_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'oo-gh-config-'));
for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete process.env[name];

/** A Board over `state` held in memory, recording what it says. Pass `overrides` for anything a test needs to see or steer. */
export function fakeBoard(state: State, overrides: Partial<Board> = {}): Board & { messages: string[]; merge: () => Record<string, PrStatus> } {
	let current = state;
	let merge: Record<string, PrStatus> = {};
	const messages: string[] = [];
	const setState: Board['setState'] = next => void (current = typeof next === 'function' ? next(current) : next);
	const say = (message: string) => void messages.push(message);
	const { jobs, startJob } = jobTracker(say);
	const data: BoardData = {
		store: { get: () => current, update: fn => void (current = fn(current)) },
		state: () => current,
		setState,
		updateThread: (id, patch) => setState(s => ({ ...s, threads: s.threads.map(t => (t.id === id ? { ...t, ...patch } : t)) })),
		setColumn: (id, column, patch = {}) => setState(s => setColumn(s, id, column, patch)),
		project: name => current.projects.find(p => p.name === name),
		statuses: () => ({}),
		statusSince: new Map(),
		liveWindows: () => new Set(),
		sessionStarts: new Map(),
		refreshWindows: async () => {},
		runs: () => new Map(),
		recheckUnreviewed: () => {},
		setMerge: next => void (merge = typeof next === 'function' ? next(merge) : next),
		pendingLocal: new Map(),
		jobs,
		startJob,
		ports: () => new Map(),
	};
	const ui: BoardUi = {
		setMessage: say,
		setBusy: () => {},
		ask: question => say(question),
		shown: () => current.threads,
		shownColumns: () => COLUMNS,
		showAtEnd: () => {},
	};
	return { ...boardOn({ ...data, ...overrides }, { ...ui, ...overrides }), ...overrides, messages, merge: () => merge };
}

/**
 * fakeBoard as a client sees it (see client/board.ts): the commands and requests it sends are recorded, and
 * answered with `reply`.
 */
export function fakeClientBoard(
	state: State,
	overrides: Partial<ClientBoard> = {},
	reply: Omit<Reply, 'id'> = { ok: true, message: '' },
): ClientBoard & { messages: string[]; sent: unknown[] } {
	const board = fakeBoard(state);
	const sent: unknown[] = [];
	const answer = async (request: unknown): Promise<Reply> => {
		sent.push(request);
		return { id: '', ...reply };
	};
	return { ...board, openDetails: () => {}, pickFolder: () => {}, command: answer, request: answer, ...overrides, messages: board.messages, sent };
}

/** Run git in `cwd`, with an identity so commits work anywhere. */
export const git = (cwd: string, ...args: string[]) => execa('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...args]);

/**
 * fixture(), with project "p" a git repo on main with one commit, pushed to a bare repo on disk as its
 * origin (`<dir>/origin.git`), so pushes and pulls work offline. Threads without a `worktree` get one
 * under `<dir>/worktrees`, so nothing lands in the real data dir.
 */
export async function gitFixture(threads: Partial<Thread>[] = []): Promise<{ dir: string; project: string; origin: string; state: State }> {
	const { dir, project, state } = fixture(threads);
	for (const t of state.threads) if (!t.cwd) t.worktree ??= join(dir, 'worktrees', t.id);
	const origin = join(dir, 'origin.git');
	await execa('git', ['init', '-q', '--bare', '-b', 'main', origin]);
	await execa('git', ['init', '-q', '-b', 'main', project]);
	writeFileSync(join(project, 'README'), 'hello\n');
	await git(project, 'add', 'README');
	await git(project, 'commit', '-q', '-m', 'init');
	await git(project, 'remote', 'add', 'origin', origin);
	await git(project, 'push', '-q', '-u', 'origin', 'main');
	return { dir, project, origin, state };
}

/** What a fake command prints for a call whose arguments start with the key, e.g. `'pr view'`. */
export type FakeAnswer = { stdout?: string; exitCode?: number };

/**
 * Put a fake `name` (gh, tmux) first on PATH for this test. It answers calls whose arguments start with one
 * of `answers`' keys (the longest that matches) and fails any other, so it never hands off to the real one.
 * `calls()` lists each call's arguments, `inputs()` what was piped to calls with `--body-file -` (or tmux's
 * `load-buffer`, i.e. what was pasted), and `answer`
 * changes the answers for the calls after it.
 */
export function fakeCommand(
	t: TestContext,
	name: string,
	answers: Record<string, FakeAnswer>,
): { calls: () => string[][]; inputs: () => string[]; answer: (answers: Record<string, FakeAnswer>) => void } {
	const bin = mkdtempSync(join(tmpdir(), `oo-fake-${name}-`));
	const log = join(bin, 'calls.jsonl');
	const answersFile = join(bin, 'answers.json');
	writeFileSync(answersFile, JSON.stringify(answers));
	const script = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
// Only read stdin when it's what the call is about, so a call with nothing piped in doesn't hang.
const body = args.findIndex((a, i) => a === '--body-file' && args[i + 1] === '-');
const input = body === -1 && args[0] !== 'load-buffer' ? undefined : readFileSync(0, 'utf8');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + '\\n');
const answers = JSON.parse(readFileSync(${JSON.stringify(answersFile)}, 'utf8'));
const line = args.join(' ');
const key = Object.keys(answers).filter(k => line === k || line.startsWith(k + ' ')).sort((a, b) => b.length - a.length)[0];
if (key === undefined) {
	process.stderr.write(${JSON.stringify(`fake ${name}: no answer for: `)} + line + '\\n');
	process.exit(1);
}
process.stdout.write(answers[key].stdout ?? '');
process.exit(answers[key].exitCode ?? 0);
`;
	writeFileSync(join(bin, name), script, { mode: 0o755 });
	process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
	// Take out just this one, so fakes for other commands in the same test can come off in any order.
	t.after(() => void (process.env.PATH = process.env.PATH!.split(delimiter).filter(p => p !== bin).join(delimiter)));
	const logged = (): { args: string[]; input?: string }[] =>
		existsSync(log)
			? readFileSync(log, 'utf8')
					.split('\n')
					.filter(Boolean)
					.map(l => JSON.parse(l))
			: [];
	return {
		calls: () => logged().map(c => c.args),
		inputs: () => logged().flatMap(c => (c.input === undefined ? [] : [c.input])),
		answer: answers => writeFileSync(answersFile, JSON.stringify(answers)),
	};
}

/** A fake gh for this test (see fakeCommand). */
export const fakeGh = (t: TestContext, answers: Record<string, FakeAnswer>) => fakeCommand(t, 'gh', answers);

/**
 * A fake tmux for this test with just `windows` open (by default none, so closing a thread's claude finds
 * nothing to close). Starting a claude isn't faked, so a test must never get that far.
 */
export const fakeTmux = (t: TestContext, windows: string[] = []) => fakeCommand(t, 'tmux', { 'list-windows': { stdout: windows.join('\n') } });

/** Jira's answers to /myself and the create call, recording what was sent; JIRA_* set for the call. */
export function mockJira(t: TestContext, created: () => Response = () => Response.json({ key: 'AV-77' })) {
	const calls: { url: string; method: string; body?: any }[] = [];
	for (const [name, value] of [['JIRA_EMAIL', 'me@example.com'], ['JIRA_API_TOKEN', 'token']] as const) {
		const was = process.env[name];
		process.env[name] = value;
		t.after(() => void (was === undefined ? delete process.env[name] : (process.env[name] = was)));
	}
	t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
		calls.push({ url, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined });
		if (url.endsWith('/myself')) return Response.json({ accountId: 'acc-1' });
		return created();
	});
	return calls;
}

/** Jev answering with the probability (or response) given, and TYPESAFE_API_KEY set to `key` for the test; records what was sent. */
export function mockJev(t: TestContext, answer: number | ((signal: AbortSignal) => Response | Promise<Response>), { key }: { key?: string } = { key: 'test-key' }) {
	const was = process.env.TYPESAFE_API_KEY;
	if (key === undefined) delete process.env.TYPESAFE_API_KEY;
	else process.env.TYPESAFE_API_KEY = key;
	t.after(() => void (was === undefined ? delete process.env.TYPESAFE_API_KEY : (process.env.TYPESAFE_API_KEY = was)));
	const calls: { url: string; auth?: string; body: any }[] = [];
	t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
		calls.push({ url, auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(String(init.body)) });
		return typeof answer === 'number' ? Response.json({ model: 'jev-1.16.0', answers: { needs_conversation: { type: 'noul', noul: answer } } }) : answer(init.signal!);
	});
	return calls;
}
