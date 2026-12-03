// What `oo view` (viewer.tsx) is opened on, apart from the viewer itself, so callers needn't load Ink.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OO_COMMAND } from './status.js';
import { shellQuote } from './tmux.js';

/** A key that closes the viewer with `status`, for the caller to act on (approve, restyle…). */
export type ViewKey = { key: string; status: number; hint: string };

/** What `oo view` shows, written by the caller to spec.json in the viewer's directory. */
export type ViewSpec = {
	cwd: string;
	// The diff: `git diff` and its revisions (as diffArgs gives them), or a patch file, e.g. a PR's.
	args?: string[];
	patch?: string;
	// For a patch, the `git fetch` arguments that get what it's a diff of and the `git diff` ones for it then, so +/- can re-run it.
	fetch?: { args: string[]; diff: string[] };
	// More delta options (the PR viewer's magenta headers) and the colour of the tab bar's current tab.
	delta?: string[];
	accent?: string;
	// Tab 1: its name in the tab bar and its text.
	intro: { label: string; text: string };
	keys: ViewKey[];
	// The board key that opened it (d, D or v), which closes it too.
	closeKey?: string;
};

/** A shell command running the viewer on `spec`, from the directory `dir` it keeps its files in. */
export function viewerShellCommand(dir: string, spec: ViewSpec): string {
	writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
	return [...OO_COMMAND, 'view', dir].map(shellQuote).join(' ');
}
