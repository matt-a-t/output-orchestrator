// The board's core served over HTTP and a WebSocket, for the web page (src/web/): the page's files, and at /ws a
// client of the hub (hub.ts) per socket, one JSON message per WebSocket message.
//
// It listens on 127.0.0.1 only; the phone reaches it through `tailscale serve`, which adds HTTPS. Everything needs the
// token (webToken.ts): `/?token=…` trades it for a cookie and redirects to `/`, so it's not left in the address bar.

import { createReadStream, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type { Hub } from './hub.js';
import type { ClientMessage } from './wire.js';
import { tokenMatches } from './webToken.js';

export const DEFAULT_WEB_PORT = 7420;

/** The built page: dist/web, from dist/server as from src/server (run with tsx). */
export const WEB_DIR = fileURLToPath(new URL('../../dist/web/', import.meta.url));

const COOKIE = 'oo_token';
const PING_MS = 30_000;
const MAX_MESSAGE = 1024 * 1024;

const TYPES: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.map': 'application/json; charset=utf-8',
};

export type WebServer = {
	port: number;
	close: () => Promise<void>;
};

/**
 * Serve the page and the hub on `host`:`port` (0 for any free port) until `close`; rejects if it can't listen.
 * `token` is asked on every check, so a rotated one takes effect at once.
 */
export async function startWeb(
	hub: Hub,
	{ host = '127.0.0.1', port = DEFAULT_WEB_PORT, token, staticDir = WEB_DIR }: { host?: string; port?: number; token: () => string; staticDir?: string },
): Promise<WebServer> {
	const root = resolve(staticDir);
	const authorized = (req: IncomingMessage, url: URL) =>
		tokenMatches(cookies(req)[COOKIE], token()) || tokenMatches(url.searchParams.get('token'), token());

	const server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://localhost');
		if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Method not allowed');
		if (!authorized(req, url)) return plain(res, 401, 'Unauthorized: open the link `oo web` prints');
		if (url.searchParams.has('token')) {
			// Traded for a cookie, and gone from the address bar and history.
			url.searchParams.delete('token');
			res.writeHead(303, {
				Location: url.pathname + url.search,
				'Set-Cookie': cookie(token(), secure(req)),
				'Cache-Control': 'no-store',
			});
			return res.end();
		}
		serveFile(root, url.pathname, req, res);
	});

	const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
	server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		// Node takes its own error listener off the socket before handing it over, and ws adds one only once it
		// accepts it: a client that goes away while being refused would otherwise be an uncaught error, ending the server.
		socket.on('error', () => socket.destroy());
		const url = new URL(req.url ?? '/', 'http://localhost');
		const refuse = (status: string) => {
			socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		};
		if (url.pathname !== '/ws') return refuse('404 Not Found');
		if (!sameOrigin(req)) return refuse('403 Forbidden');
		if (!authorized(req, url)) return refuse('401 Unauthorized');
		sockets.handleUpgrade(req, socket, head, ws => attach(hub, ws));
	});

	// A phone that went away without closing its socket is noticed by the pong it doesn't send.
	const alive = new WeakSet<WebSocket>();
	sockets.on('connection', ws => {
		alive.add(ws);
		ws.on('pong', () => alive.add(ws));
	});
	const pinging = setInterval(() => {
		for (const ws of sockets.clients) {
			if (!alive.has(ws)) {
				ws.terminate();
				continue;
			}
			alive.delete(ws);
			ws.ping();
		}
	}, PING_MS);
	pinging.unref();

	await new Promise<void>((done, fail) => {
		server.once('error', fail);
		server.listen(port, host, () => {
			server.off('error', fail);
			done();
		});
	}).catch(err => {
		clearInterval(pinging);
		throw err;
	});
	const address = server.address();
	return {
		port: typeof address === 'object' && address ? address.port : port,
		close: () =>
			new Promise(done => {
				clearInterval(pinging);
				for (const ws of sockets.clients) ws.terminate();
				sockets.close();
				server.close(() => done());
				server.closeAllConnections();
			}),
	};
}

function attach(hub: Hub, ws: WebSocket): void {
	const client = hub.attach({
		send: line => {
			if (ws.readyState === WebSocket.OPEN) ws.send(line);
		},
		close: () => ws.terminate(),
	});
	ws.on('message', (data, binary) => {
		if (binary) return;
		let message: ClientMessage;
		try {
			message = JSON.parse(data.toString()) as ClientMessage;
		} catch {
			return;
		}
		if (message && typeof message === 'object') client.receive(message);
	});
	ws.on('close', client.drop);
	ws.on('error', client.drop);
}

/** The page's own files, and nothing outside `root`. */
function serveFile(root: string, pathname: string, req: IncomingMessage, res: ServerResponse): void {
	let path: string;
	try {
		path = resolve(join(root, decodeURIComponent(pathname === '/' ? '/index.html' : pathname)));
	} catch {
		return plain(res, 400, 'Bad request');
	}
	if (!path.startsWith(root + sep)) return plain(res, 404, 'Not found');
	if (!isFile(path)) {
		if (pathname === '/') return plain(res, 404, 'The page isn’t built: run `npm run build` in oo’s checkout');
		return plain(res, 404, 'Not found');
	}
	res.writeHead(200, {
		'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream',
		// The page names no build in its files' names, so each load asks again.
		'Cache-Control': path.endsWith('.html') ? 'no-store' : 'no-cache',
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'no-referrer',
		'X-Frame-Options': 'DENY',
	});
	if (req.method === 'HEAD') return void res.end();
	// Gone since the check (a rebuild clears dist/web): the response is cut short rather than the server ending.
	createReadStream(path)
		.on('error', () => res.destroy())
		.pipe(res);
}

function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function plain(res: ServerResponse, status: number, text: string): void {
	res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
	res.end(`${text}\n`);
}

function cookies(req: IncomingMessage): Record<string, string> {
	const out: Record<string, string> = {};
	for (const part of (req.headers.cookie ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at === -1) continue;
		out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
	}
	return out;
}

/** Kept a year, so a page added to the home screen stays signed in; Secure except over plain HTTP to this machine. */
function cookie(token: string, isSecure: boolean): string {
	return `${COOKIE}=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict${isSecure ? '; Secure' : ''}`;
}

function secure(req: IncomingMessage): boolean {
	if (req.headers['x-forwarded-proto'] === 'https') return true;
	return !isLocalHost(hostOf(req.headers.host));
}

function isLocalHost(host: string | undefined): boolean {
	return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

const hostOf = (host: string | undefined) => host?.replace(/:\d+$/, '').toLowerCase();

/**
 * Whether a WebSocket upgrade comes from the page itself, not another site's page in the same browser: its Origin is
 * the host it asked for (or the one `tailscale serve` was asked for). A client that isn't a browser sends none.
 */
function sameOrigin(req: IncomingMessage): boolean {
	const origin = req.headers.origin;
	if (origin === undefined) return true;
	let host: string;
	try {
		host = new URL(origin).host.toLowerCase();
	} catch {
		return false;
	}
	const forwarded = req.headers['x-forwarded-host'];
	const asked = [req.headers.host, ...(Array.isArray(forwarded) ? forwarded : [forwarded])].filter((h): h is string => !!h).map(h => h.toLowerCase());
	return asked.includes(host);
}
