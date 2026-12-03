// The terminal board drawn on the core, until it quits: loaded only by `oo`, so nothing else loads Ink or React.

import { render } from 'ink';
import { App } from './app.js';
import { mouseStdin, reportMouse } from './mouse.js';
import type { ServerConnection } from './server/client.js';

/** The terminal board, a client of the server on `connection` (subscribed to it already), until it quits. */
export async function runBoard(connection: ServerConnection): Promise<void> {
	// Rewrite only the lines that changed: redrawing the whole full-screen frame on each keystroke flashes.
	const ink = render(<App connection={connection} />, { stdin: mouseStdin(), incrementalRendering: true });
	reportMouse();
	await ink.waitUntilExit();
}
