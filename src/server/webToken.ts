// The secret the web page needs (web.ts): made on first use, kept private to the user in DATA_DIR/web-token.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, PRIVATE_FILE } from '../state.js';

export const tokenFile = (dir = DATA_DIR) => join(dir, 'web-token');

/** The token, made now if there's none yet. */
export function webToken(dir = DATA_DIR): string {
	try {
		const token = readFileSync(tokenFile(dir), 'utf8').trim();
		if (token) return token;
	} catch {
		// None yet.
	}
	return rotateWebToken(dir);
}

/** A new token in place of the old one, which stops working on its next check. */
export function rotateWebToken(dir = DATA_DIR): string {
	const token = randomBytes(32).toString('base64url');
	const tmp = `${tokenFile(dir)}.${process.pid}.tmp`;
	writeFileSync(tmp, `${token}\n`, { mode: PRIVATE_FILE });
	renameSync(tmp, tokenFile(dir));
	return token;
}

/** Whether `given` is the token, in a time that doesn't depend on how much of it matched. */
export function tokenMatches(given: string | undefined | null, token: string): boolean {
	if (!given || !token) return false;
	const digest = (s: string) => createHash('sha256').update(s).digest();
	return timingSafeEqual(digest(given), digest(token));
}
