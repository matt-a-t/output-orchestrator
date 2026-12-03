import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandsText, parseCommands } from './commands.js';
import type { ProjectCommand } from './state.js';
import { popup, shellQuote } from './tmux.js';
import { uncommented } from './formText.js';

// The PR's text is formText.ts's.
export { parsePr, prText, type PrDraft } from './formText.js';

export const EDITOR = process.env.VISUAL || process.env.EDITOR || 'vim';

/** Run `editor` on a file holding `text` in a popup; returns what the file holds once it exits. */
async function editInPopup(text: string, editor: string, title: string): Promise<string> {
	const dir = mkdtempSync(join(tmpdir(), 'oo-'));
	const file = join(dir, 'edit.md');
	writeFileSync(file, text);
	try {
		await popup(`${editor} ${shellQuote(file)}`, { title });
		return readFileSync(file, 'utf8');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Edit `text` in $EDITOR in a popup; returns its lines minus those starting with `# `. */
async function editLines(text: string, title: string): Promise<string[]> {
	return uncommented(await editInPopup(text, EDITOR, title));
}

// The note under a plan being edited. Plans are markdown, so `# ` starts a heading there, not a note.
const planNote = (thread: string) => `<!-- oo: the plan for ${thread}. This line is dropped when you save. -->`;

/** The plan as written in the editor: everything but the note editPlan put under it. */
export function planFromEditor(text: string): string {
	return text
		.split('\n')
		.filter(line => !/^<!-- oo: .* -->$/.test(line))
		.join('\n')
		.trim();
}

/** Edit a thread's plan in $EDITOR. */
export async function editPlan(plan: string, thread: string): Promise<string> {
	return planFromEditor(await editInPopup([plan, '', planNote(thread), ''].join('\n'), EDITOR, ' plan '));
}

/** Edit a project's commands in $EDITOR, one `name: command` a line. */
export async function editCommands(commands: ProjectCommand[], project: string): Promise<ReturnType<typeof parseCommands>> {
	const help = [
		`# ${project}'s commands, run with r on the board: one "name: command" a line, e.g.`,
		'#   dev: npm run dev',
		'#   test: npm test -- --watch',
		"# Each runs in the thread's worktree (the project checkout in Local, or with no thread), in a new terminal",
		'# window, with OO_THREAD_ID, OO_THREAD_TITLE, OO_PROJECT, OO_BRANCH and OO_COMMAND_NAME set.',
		'# Lines starting with "# " are ignored.',
	];
	return parseCommands(await editLines([commandsText(commands), '', ...help, ''].join('\n'), ' commands '));
}
