#!/usr/bin/env node
// Claude hook, run as the user sends a message: a thread in Planned whose claude is still in plan mode is
// reminded to end planning with ExitPlanMode (see promptSubmitted). Must never fail or block claude.
import { readFileSync } from 'node:fs';

try {
	const input = JSON.parse(readFileSync(0, 'utf8'));
	// Most messages aren't in plan mode: skip loading the rest of oo for them, since claude waits on this hook.
	if (input?.permission_mode === 'plan') {
		const { defaultContext, promptSubmitted } = await import('./threadCommand.js');
		const nudge = promptSubmitted(input, defaultContext());
		if (nudge) {
			console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `oo board: ${nudge}` } }));
		}
	}
} catch {}
