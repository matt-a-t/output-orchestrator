// `oo web`: the links to the board's web page (web.ts), here and on the tailnet, for the phone.

import { execa } from 'execa';
import { DATA_DIR } from '../state.js';
import { DEFAULT_WEB_PORT } from './web.js';
import { rotateWebToken, webToken } from './webToken.js';

export const WEB_USAGE = `  oo web                      the web page's links (with its token), here and over tailscale serve, for the phone
  oo web rotate               a new token: pages signed in with the old one are refused when they next connect`;

/** The port the server serves the page on: OO_WEB_PORT, else DEFAULT_WEB_PORT; 0 when it's turned off. */
export function webPort(env = process.env): number {
	const set = env.OO_WEB_PORT?.trim();
	if (!set) return DEFAULT_WEB_PORT;
	const port = Number(set);
	return Number.isInteger(port) && port >= 0 && port < 65536 ? port : DEFAULT_WEB_PORT;
}

export async function webCommand(args: string[], { dir = DATA_DIR } = {}): Promise<number> {
	const [sub, ...rest] = args;
	if (rest.length || (sub !== undefined && sub !== 'rotate')) {
		console.error(`usage:\n${WEB_USAGE}`);
		return 1;
	}
	const port = webPort();
	if (!port) {
		console.error('oo web: the web page is turned off (OO_WEB_PORT=0)');
		return 1;
	}
	const token = sub === 'rotate' ? rotateWebToken(dir) : webToken(dir);
	if (sub === 'rotate') console.log('Made a new token: open the link below again on each device.\n');
	const query = `/?token=${token}`;

	if (!(await serving(port))) console.log(`Nothing answers on port ${port} yet: the oo server serves the page (oo server restart).\n`);
	console.log(`On this machine:\n  http://127.0.0.1:${port}${query}\n`);

	const name = await tailnetName();
	if (!name) {
		console.log('For the phone, install Tailscale on this machine and the phone, then run oo web again.');
		return 0;
	}
	const url = `https://${name}${query}`;
	console.log(`For the phone, over your tailnet (once, if you haven't):\n  tailscale serve --bg ${port}\n`);
	console.log(`then open:\n  ${url}\n`);
	const qr = await execa('qrencode', ['-t', 'ansiutf8', url], { reject: false });
	if (qr.exitCode === 0 && qr.stdout) console.log(qr.stdout);
	else console.log('(install qrencode to get it as a QR code to scan)');
	return 0;
}

/** This machine's name on the tailnet, from `tailscale status`; undefined without Tailscale. */
async function tailnetName(): Promise<string | undefined> {
	const status = await execa('tailscale', ['status', '--json'], { reject: false, timeout: 5000 });
	if (status.exitCode !== 0) return undefined;
	try {
		const name = (JSON.parse(status.stdout) as { Self?: { DNSName?: string } }).Self?.DNSName;
		return name?.replace(/\.$/, '') || undefined;
	} catch {
		return undefined;
	}
}

/** Whether the page is served on `port`: it asks for the token, without one. */
async function serving(port: number): Promise<boolean> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000), redirect: 'manual' });
		return response.status === 401;
	} catch {
		return false;
	}
}
