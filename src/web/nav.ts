// What the page's views share: moving between them (the URL's hash) and sending a command.

import type { CommandContext } from '../server/commands.js';
import type { Reply, ServerRequest } from '../server/wire.js';

export type { DiffKind } from '../git.js';

export const go = (hash: string) => {
	if (location.hash !== hash) location.hash = hash;
};

export const threadHash = (id: string) => `#/t/${encodeURIComponent(id)}`;

/** Send `request`, showing its busy line and then its message; resolves with its reply. */
export type Run = (request: ServerRequest, context?: CommandContext) => Promise<Reply>;
