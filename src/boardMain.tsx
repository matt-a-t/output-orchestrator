// The terminal board drawn on the core, until it quits: loaded only by `oo`, so nothing else loads Ink or React.

import { render } from 'ink';
import { App } from './app.js';
import type { BoardCore } from './core/core.js';
import { mouseStdin, reportMouse } from './mouse.js';

export async function runBoard(core: BoardCore): Promise<void> {
	// Rewrite only the lines that changed: redrawing the whole full-screen frame on each keystroke flashes.
	const ink = render(<App core={core} />, { stdin: mouseStdin(), incrementalRendering: true });
	reportMouse();
	// After the first paint: the first statuses poll reads the whole events file.
	setImmediate(() => core.start());
	await ink.waitUntilExit();
}
