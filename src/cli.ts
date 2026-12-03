#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { execa } from 'execa';
import { BoardCore } from './core/core.js';
import { claimBoard } from './requests.js';
import { removeProject, saveProject } from './board/projects.js';
import { connectServer } from './server/client.js';
import type { Command } from './server/commands.js';
import { SERVER_USAGE, serverCommand } from './server/command.js';
import { listening, startServer, type BoardServer } from './server/server.js';
import { socketFile } from './server/protocol.js';
import { COLORS, DEFAULT_CLOSE_IDLE_AFTER, isRepo, loadState, saveState } from './state.js';
import { THREAD_USAGE, threadCommand } from './threadCommand.js';
import { deltaCommand, noStyling } from './delta.js';
import { OO_COMMAND, writeClaudeSettings, writeOoSkill } from './status.js';
import { forThread, shellKey, threadShell } from './container.js';
import { openShellTab } from './shell.js';
import { threadDir } from './threads.js';
import { BOARD_LABEL, BOARD_WINDOW, attachBoard, bindBoardKeys, enableTmuxMouse, insideTmux, labelWindow, MIN_TMUX, renameCurrentWindow, selectExistingBoard, shellQuote, tmuxVersionOk } from './tmux.js';

const USAGE = `usage:
  oo                          open the board (starts/attaches the "oo" tmux session if needed)
  oo project add <path> [name]
  oo project list
  oo project rm <name>
  oo shell <id> [--here]      a shell on the thread's worktree in a new terminal tab (--here: in this one)
  oo delta                    set up delta's diff styling (shows what it adds first)
${SERVER_USAGE}
${THREAD_USAGE}`;

/** Through the server if one is running (it owns state.json then), else straight to state.json. */
async function changeProjects(command: Extract<Command, { op: 'saveProject' | 'removeProject' }>, said?: string): Promise<number> {
	const server = await connectServer();
	let outcome: { ok: boolean; message: string };
	if (server) {
		const reply = await server.request(command);
		server.close();
		outcome = { ok: reply.ok, message: reply.message.replace(/^✗ /, '') };
	} else {
		const state = loadState();
		const changed = command.op === 'saveProject' ? saveProject(state, command.project) : removeProject(state, command.name);
		if ('state' in changed) saveState(changed.state);
		outcome = 'problem' in changed ? { ok: false, message: changed.problem } : { ok: true, message: changed.message };
	}
	if (outcome.ok) console.log(said ?? outcome.message);
	else console.error(outcome.message);
	return outcome.ok ? 0 : 1;
}

async function projectCommand(args: string[]): Promise<number> {
	const state = loadState();
	const [sub, ...rest] = args;
	if (sub === 'add' && rest[0]) {
		const path = resolve(rest[0]);
		const project = {
			name: rest[1] ?? basename(path),
			abbrev: '',
			path,
			worktrees: isRepo(path),
			color: COLORS[state.projects.length % COLORS.length]!,
			wakePrompt: '',
			closeIdleAfter: DEFAULT_CLOSE_IDLE_AFTER,
			hooks: {},
			commands: [],
			tracker: 'none' as const,
			jiraSite: '',
			jiraProject: '',
		};
		return changeProjects({ op: 'saveProject', project }, `Added ${project.name} → ${path}${project.worktrees ? '' : ' (not a git repo: threads run there directly)'}`);
	}
	if (sub === 'list') {
		for (const p of state.projects) console.log(`${p.name}\t${p.path}${p.worktrees ? '' : '\t(no worktrees)'}`);
		return 0;
	}
	if (sub === 'rm' && rest[0]) return changeProjects({ op: 'removeProject', name: rest[0] });
	console.error(USAGE);
	return 1;
}

/** The output of `<cmd> <versionFlag>`, or null if it isn't installed. */
async function version(cmd: string, versionFlag = '--version'): Promise<string | null> {
	const result = await execa(cmd, [versionFlag], { reject: false });
	return (result as { code?: string }).code === 'ENOENT' ? null : result.stdout;
}

const REQUIRED = [
	['git', 'https://git-scm.com/downloads'],
	['claude', 'https://docs.anthropic.com/en/docs/claude-code'],
] as const;
const OPTIONAL = [
	['gh', 'moving a thread to PR on GitHub', 'https://cli.github.com'],
	['delta', 'reviewing diffs (d, D, v)', 'https://github.com/dandavison/delta'],
	['vim', 'commenting on diffs (o, c)', 'https://www.vim.org'],
] as const;

/**
 * Check the tools oo shells out to before starting the board: false (having said why) if a required
 * one is missing. `warn` also mentions missing optional ones, which only some actions need.
 */
async function checkTools(warn: boolean): Promise<boolean> {
	const minTmux = MIN_TMUX.join('.');
	const [tmux, required, optional] = await Promise.all([
		version('tmux', '-V'),
		Promise.all(REQUIRED.map(([cmd]) => version(cmd))),
		warn ? Promise.all(OPTIONAL.map(([cmd]) => version(cmd))) : [],
	]);
	const problems: string[] = [];
	if (tmux === null) problems.push(`tmux ${minTmux}+ is not installed: https://github.com/tmux/tmux/wiki/Installing`);
	else if (!tmuxVersionOk(tmux)) problems.push(`${tmux} is too old, oo needs ${minTmux} or later for popups`);
	REQUIRED.forEach(([cmd, url], i) => {
		if (required[i] === null) problems.push(`${cmd} is not installed: ${url}`);
	});
	optional.forEach((found, i) => {
		const [cmd, forWhat, url] = OPTIONAL[i]!;
		if (found === null) console.warn(`oo: ${cmd} is not installed, which ${forWhat} needs: ${url}`);
	});
	const deltaFound = optional[OPTIONAL.findIndex(([cmd]) => cmd === 'delta')];
	if (deltaFound && (await noStyling())) console.warn('oo: delta has no header styles set, so files and hunks look alike: run oo delta');
	for (const problem of problems) console.error(`oo: ${problem}`);
	return problems.length === 0;
}

/**
 * `oo shell <id>`, for M-s in a thread's window: a shell on its worktree in a new terminal tab. With `--here`
 * (what that tab runs), the shell itself in this terminal: in the thread's container, for a container project.
 */
async function shellCommand([id, ...rest]: string[]): Promise<number> {
	const state = loadState();
	const thread = state.threads.find(t => t.id === id);
	const cwd = thread && threadDir(state, thread);
	if (!thread || !cwd || rest.some(arg => arg !== '--here')) {
		console.error(thread && !rest.length ? `#${id} has no worktree` : 'usage: oo shell <id> [--here]');
		return 1;
	}
	if (!rest.includes('--here')) {
		// Printed either way, for the tmux key to show.
		const message = await openShellTab(thread);
		console.log(message);
		return message.startsWith('✗') ? 1 : 0;
	}
	const project = state.projects.find(p => p.name === thread.project);
	try {
		const shell = await forThread(project, thread, cwd, threadShell(project), { OO_THREAD_ID: id }, { key: shellKey(id) });
		const [program, ...shellArgs] = shell.command;
		const result = await execa(program!, shellArgs, { cwd, env: shell.env, stdio: 'inherit', reject: false });
		return result.exitCode ?? 1;
	} catch (err) {
		console.error(`oo: ${(err as Error).message}`);
		return 1;
	}
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'project') {
	process.exit(await projectCommand(args));
} else if (cmd === 'thread') {
	process.exit(await threadCommand(args));
} else if (cmd === 'shell') {
	process.exit(await shellCommand(args));
} else if (cmd === 'delta') {
	process.exit(await deltaCommand());
} else if (cmd === 'server') {
	process.exit(await serverCommand(args));
	// Ink and React are loaded only by what draws with them, so `oo server` and `oo thread` run without.
} else if (cmd === 'view') {
	process.exit(await (await import('./viewer.js')).viewCommand(args));
} else if (cmd === 'commit-form') {
	process.exit(await (await import('./commitForm.js')).commitFormCommand(args));
} else if (cmd === 'quiz-form') {
	process.exit(await (await import('./quizForm.js')).quizFormCommand(args));
} else if (cmd) {
	console.error(USAGE);
	process.exit(1);
} else {
	// Outside tmux warnings stay readable in your shell; inside, they'd only be pushed up by the board.
	if (!(await checkTools(!insideTmux()))) process.exit(1);
	if (!insideTmux()) {
		// Re-run this same script (dist or tsx) as the board inside tmux.
		process.exit(await attachBoard([process.execPath, ...process.execArgv, process.argv[1]!]));
	}
	if (await selectExistingBoard()) process.exit(0);
	await renameCurrentWindow(BOARD_WINDOW);
	await labelWindow(BOARD_WINDOW, BOARD_LABEL);
	// Not just `oo`, so the keys don't depend on it being on tmux's PATH.
	await bindBoardKeys([...OO_COMMAND, 'shell'].map(shellQuote).join(' '));
	await enableTmuxMouse();
	// The board is a client of the oo server: the running one, or else one run in this process while it's open.
	let own: { core: BoardCore; server: BoardServer } | undefined;
	if (!(await listening(socketFile()))) {
		writeClaudeSettings();
		writeOoSkill();
		claimBoard();
		const core = new BoardCore();
		own = { core, server: await startServer(core) };
	}
	const connection = await connectServer();
	if (!connection) {
		console.error("oo: couldn't reach the oo server");
		process.exit(1);
	}
	await connection.subscribe();
	// After the first paint: the first statuses poll reads the whole events file.
	if (own) setTimeout(() => own.core.start(), 50);
	await (await import('./boardMain.js')).runBoard(connection);
	connection.close();
	if (own) {
		await own.server.close();
		// Stops the polls and loops, saving changes made in the last tick before quitting.
		own.core.stop();
	}
}
