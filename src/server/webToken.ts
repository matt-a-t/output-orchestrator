// The secret the web page needs (web.ts): made on first use, kept private to the user in DATA_DIR/private/web-token.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, ensurePrivateDir, PRIVATE_FILE, privateDir } from '../state.js';

export const tokenFile = (dir = DATA_DIR) => join(privateDir(dir), 'web-token');
/** Where it was before the private dir. */
const oldTokenFile = (dir: string) => join(dir, 'web-token');

/** The token, made now if there's none yet. One from before the private dir is moved there, so signed-in pages stay signed in. */
export function webToken(dir = DATA_DIR): string {
	const token = readToken(tokenFile(dir));
	if (token) return token;
	const old = readToken(oldTokenFile(dir));
	if (!old) return rotateWebToken(dir);
	ensurePrivateDir(dir);
	renameSync(oldTokenFile(dir), tokenFile(dir));
	return old;
}

function readToken(file: string): string {
	try {
		return readFileSync(file, 'utf8').trim();
	} catch {
		return '';
	}
}

/** A new token in place of the old one, which stops working on its next check. */
export function rotateWebToken(dir = DATA_DIR): string {
	const token = randomBytes(32).toString('base64url');
	ensurePrivateDir(dir);
	const tmp = `${tokenFile(dir)}.${process.pid}.tmp`;
	writeFileSync(tmp, `${token}\n`, { mode: PRIVATE_FILE });
	renameSync(tmp, tokenFile(dir));
	rmSync(oldTokenFile(dir), { force: true });
	return token;
}

/** Whether `given` is the token, in a time that doesn't depend on how much of it matched. */
export function tokenMatches(given: string | undefined | null, token: string): boolean {
	if (!given || !token) return false;
	const digest = (s: string) => createHash('sha256').update(s).digest();
	return timingSafeEqual(digest(given), digest(token));
}
