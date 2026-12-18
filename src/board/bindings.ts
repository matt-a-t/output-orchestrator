// The board's keys for acting on threads, each listed next to what it does and its line on the ?
// screen (keys.ts builds those rows from BINDINGS). KEYS.md describes them too; keys.test.ts checks it has them.
// Most send the server a command (see server/commands.ts); those with popups run them here first (client/flows.ts).

import type { Key } from 'ink';
import type { ClientBoard } from '../client/board.js';
import { browsePr, commentOnDiff, diffThread, openShell, viewThreadPr } from '../client/flows.js';
import type { Command } from '../server/commands.js';
import type { Thread } from '../state.js';
import { onThread } from './board.js';
import type { DetailTab } from './details.js';

/** A binding's row on the ? screen: `keys` labels a row covering a pair (`'d / D'`), whose other key leaves `help` off. */
export type BindingHelp = { section: 'Board' | 'Reviewing'; keys?: string; what: string };

/**
 * `key` is the character typed, or ⏎ for Enter. A `meta` binding needs Alt held; the rest match
 * with or without it, after the `meta` ones have had their chance.
 */
export type Binding = { key: string; meta?: boolean; run: (board: ClientBoard, thread: Thread | undefined) => unknown; help?: BindingHelp };

/** A key that sends the server a command on the highlighted thread. */
const sends = (command: (thread: Thread) => Command, options?: { hidden?: boolean }) =>
	onThread<ClientBoard>((board, thread) => board.command(command(thread)), options);

/** H / L: one column left or right; into PR, the server opens its PR, with the pop quiz and the PR form in this client's popup. */
const moves = (delta: -1 | 1) => sends(t => ({ op: 'moveColumn', thread: t.id, delta }), { hidden: true });

/** H: on a Planned thread, shelve it in IDEAS in the folder picked; on an IDEAS one, pick its folder; else one column left. */
const shelves = onThread<ClientBoard>(
	(board, thread) => (thread.column === 'planned' || thread.column === 'ideas' ? board.pickFolder(thread) : moves(-1)(board, thread)),
	{ hidden: true },
);

// IDEAS and archived threads have details too.
const opens = (tab: DetailTab) => onThread<ClientBoard>((board, thread) => board.openDetails(thread, tab), { hidden: true });

// In the order the ? screen lists them.
export const BINDINGS: Binding[] = [
	{ key: '⏎', run: sends(t => ({ op: 'open', thread: t.id })), help: { section: 'Board', what: 'open (or resume) its claude' } },
	{
		key: 'w',
		run: sends(t => ({ op: 'wake', thread: t.id })),
		help: { section: 'Board', keys: 'w / W', what: 'wake it ("keep going", or start it on its thread) / every thread closed mid-work' },
	},
	{ key: 'W', run: board => board.command({ op: 'wakeStalled' }) },
	{ key: 's', meta: true, run: onThread(openShell), help: { section: 'Reviewing', keys: 'M-s', what: 'a shell on its worktree in a new terminal tab' } },
	{
		key: 'H',
		run: shelves,
		help: {
			section: 'Board',
			keys: 'H/L',
			what: 'move the thread a column (H: Planned → IDEAS in the folder you pick, on an idea: refile it, archived → Done; L: IDEAS → Planned)',
		},
	},
	{ key: 'L', run: moves(1) },
	{
		key: 'S',
		run: sends(t => ({ op: 'openPr', thread: t.id, skipQuiz: true })),
		help: { section: 'Board', what: "open its PR skipping the pop quiz, with its saved or claude's description as it is (asks first)" },
	},
	{ key: 'F', run: sends(t => ({ op: 'finish', thread: t.id })), help: { section: 'Board', what: 'straight to Done' } },
	{ key: 'x', run: sends(t => ({ op: 'archive', thread: t.id }), { hidden: true }), help: { section: 'Board', what: 'archive (an IDEAS one too)' } },
	{ key: 'o', run: sends(t => ({ op: 'toggleLocal', thread: t.id })), help: { section: 'Board', what: 'into / out of Local' } },
	{ key: 'e', run: opens('overview'), help: { section: 'Board', what: "the thread's details, on its fields to edit" } },
	{ key: 't', run: opens('steps'), help: { section: 'Board', what: "the thread's details, on its steps" } },
	{ key: 'z', run: opens('quiz'), help: { section: 'Reviewing', what: "the thread's details, on its last pop quiz: your answers and how they were graded" } },
	{ key: 'd', run: onThread<ClientBoard>((board, thread) => diffThread(board, thread, 'step')), help: { section: 'Reviewing', keys: 'd / D', what: 'step / whole thread diff' } },
	{ key: 'D', run: onThread<ClientBoard>((board, thread) => diffThread(board, thread, 'thread')) },
	{ key: 'c', run: onThread(commentOnDiff), help: { section: 'Reviewing', what: 'comment on the diff in vim' } },
	{
		key: 'u',
		run: sends(t => ({ op: 'rebase', thread: t.id })),
		help: { section: 'Board', what: 'rebase on origin/main, or the branch it builds on (pushes a PR; conflicts go to claude)' },
	},
	{ key: 'v', run: onThread(viewThreadPr), help: { section: 'Reviewing', what: 'view the PR (m merges it)' } },
	{ key: 'b', run: onThread(browsePr, { hidden: true }), help: { section: 'Reviewing', what: 'open the PR in your browser' } },
];

/** Run the binding for this keypress on the highlighted `thread`; returns whether there was one. */
export function runBinding(board: ClientBoard, input: string, key: Key, thread: Thread | undefined): boolean {
	const matches = (b: Binding) => (b.key === '⏎' ? key.return : input === b.key);
	const binding = BINDINGS.find(b => b.meta && key.meta && matches(b)) ?? BINDINGS.find(b => !b.meta && matches(b));
	binding?.run(board, thread);
	return !!binding;
}
