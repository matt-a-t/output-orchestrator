/** @jsxRuntime automatic */
/** @jsxImportSource react */
// Renders the terminal board with made-up threads and screenshots it for the README (docs/board.png).
// npm run screenshot. It screenshots with Playwright's CLI, fetched by npx rather than a dependency of oo.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { render } from 'ink';
import { App } from '../src/app.js';
import type { Snapshot } from '../src/core/core.js';
import type { PrStatus } from '../src/prHost.js';
import type { ServerConnection } from '../src/server/client.js';
import type { Project, State, Thread, Todo } from '../src/state.js';
import type { Status } from '../src/status.js';

const COLUMNS = 180;
const ROWS = 27;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'board.png');
// The version whose Chromium is installed (npx playwright@1.63 install chromium-headless-shell).
const PLAYWRIGHT = process.env.PLAYWRIGHT_VERSION ?? '1.63';

const now = Date.now();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ago = (ms: number) => new Date(now - ms).toISOString();

// Transcripts for the cards' context and cache countdowns: one turn each, `tokens` big, `minutesAgo` old, on the 1h cache.
const transcripts = mkdtempSync(join(tmpdir(), 'oo-screenshot-'));
function transcript(id: string, tokens: number, minutesAgo: number): Pick<Thread, 'sessionId' | 'transcriptPath'> {
	const path = join(transcripts, `${id}.jsonl`);
	const usage = { input_tokens: 6, cache_read_input_tokens: tokens - 2006, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_1h_input_tokens: 2000 } };
	writeFileSync(path, JSON.stringify({ type: 'assistant', timestamp: ago(minutesAgo * MINUTE), message: { usage } }) + '\n');
	return { sessionId: `session-${id}`, transcriptPath: path };
}

const todos = (done: number, ...subjects: string[]): Todo[] =>
	subjects.map((subject, i) => ({
		subject: subject.replace(/^after merge: /, ''),
		status: i < done ? 'done' : i === done ? 'active' : 'pending',
		...(subject.startsWith('after merge: ') && { afterMerge: true }),
	}));

const project = (name: string, color: string): Project => ({
	name,
	abbrev: '',
	path: `/home/dev/${name}`,
	worktrees: true,
	color: color as Project['color'],
	wakePrompt: '',
	closeIdleAfter: 30,
	hooks: {},
	commands: [],
	tracker: 'jira',
	jiraSite: 'example.atlassian.net',
	jiraProject: 'SHOP',
});

const ticket = (key: string) => ({ key, url: `https://example.atlassian.net/browse/${key}` });

type Sample = Partial<Thread> & Pick<Thread, 'id' | 'title' | 'project' | 'column'> & { status?: Status; unreviewed?: boolean; merge?: PrStatus };

const samples: Sample[] = [
	// Planned
	{ id: '31', project: 'web', column: 'planned', title: 'Saved carts across devices', ticket: ticket('SHOP-148'), plan: 'Store carts server-side per account and merge the guest cart on sign-in.' },
	{ id: '33', project: 'api', column: 'planned', title: 'Rate-limit the search endpoint', plan: 'Token bucket per API key in Redis, 429 with Retry-After.', ...transcript('33', 23_000, 300) },
	{ id: '35', project: 'web', column: 'planned', title: 'Dark mode for checkout', priority: 'low', plan: 'Follow the design tokens the account pages already use.', updatedAt: ago(4 * DAY) },
	// Active
	{
		id: '27', project: 'web', column: 'active', title: 'Apple Pay at checkout', ticket: ticket('SHOP-142'), priority: 'high', status: 'working',
		todos: todos(2, 'Payment request button behind a flag', 'Merchant validation endpoint', 'Map the payment sheet to orders', 'Error states and retries', 'after merge: Turn the flag on in production'),
		...transcript('27', 84_000, 4),
	},
	{
		id: '29', project: 'api', column: 'active', title: 'Webhook retries with backoff', status: 'waiting', unreviewed: true,
		todos: [
			{ subject: 'Retry queue with exponential backoff', status: 'done' },
			{ subject: 'Dead-letter failed deliveries', status: 'review' },
			{ subject: 'Show delivery attempts in the admin', status: 'pending' },
		],
		...transcript('29', 61_000, 12),
	},
	{
		id: '30', project: 'web', column: 'active', title: 'Express checkout on the product page', blockedBy: ['27'], stackedOn: '27',
		todos: todos(0, 'Reuse the Apple Pay button', 'Buy-now flow skipping the cart'),
		...transcript('30', 18_000, 95),
	},
	{
		id: '32', project: 'api', column: 'active', title: 'Inventory sync from the warehouse feed', local: true, status: 'stopped',
		todos: todos(3, 'Parse the nightly CSV feed', 'Upsert stock levels in batches', 'Alert on SKUs missing from the feed'),
		...transcript('32', 172_000, 21),
	},
	// Polish
	{
		id: '25', project: 'web', column: 'polish', title: 'Order history filters', ticket: ticket('SHOP-139'), status: 'stopped',
		drafts: { commit: 'Filter order history by status and date', pr: { title: 'Order history filters', body: '' } },
		quiz: { questions: [], answers: [], grades: [], result: 'passed', score: '4/5', at: ago(30 * MINUTE) },
		...transcript('25', 47_000, 33),
	},
	{
		id: '26', project: 'api', column: 'polish', title: 'Move sessions to Redis', drafts: { commit: 'Store sessions in Redis' },
		inbox: [{ from: '33', text: 'The rate limiter will share the Redis client.', ts: ago(10 * MINUTE), delivered: false }],
		...transcript('26', 39_000, 140),
		updatedAt: ago(2 * DAY),
	},
	// PR
	{ id: '22', project: 'web', column: 'pr', title: 'Gift cards at checkout', ticket: ticket('SHOP-131'), pr: { number: 418, url: '' }, merge: { state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED' } },
	{ id: '23', project: 'api', column: 'pr', title: 'Upgrade to Postgres 17', pr: { number: 421, url: '' }, merge: { state: 'OPEN', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, updatedAt: ago(3 * DAY) },
	// Follow-up
	{
		id: '20', project: 'api', column: 'followup', title: 'Tax rates per region', ticket: ticket('SHOP-127'), status: 'stopped',
		todos: todos(2, 'Rates table and lookup', 'Apply at checkout', 'after merge: Backfill rates for open orders', 'after merge: Check totals in production'),
		...transcript('20', 52_000, 8),
	},
	// Done
	{ id: '24', project: 'web', column: 'done', title: 'Fix the flaky cart test' },
	{ id: '21', project: 'web', column: 'done', title: 'Share a wishlist by link', ticket: ticket('SHOP-125') },
	{ id: '19', project: 'api', column: 'done', title: 'Health check endpoint' },
	{ id: '18', project: 'web', column: 'done', title: 'Lighthouse fixes on the home page' },
	{ id: '16', project: 'api', column: 'done', title: 'Structured request logging' },
];

const threads: Thread[] = samples.map(({ status: _s, unreviewed: _u, merge: _m, ...t }) => ({
	plan: '',
	createdAt: ago(5 * DAY),
	updatedAt: ago(2 * 60 * MINUTE),
	branch: `oo/${t.id}`,
	...t,
}));
const state: State = { version: 1, projects: [project('web', 'cyan'), project('api', 'magenta')], threads };

const snapshot: Snapshot = {
	state,
	statuses: Object.fromEntries(samples.filter(t => t.status).map(t => [t.id, t.status!])),
	liveWindows: new Set(samples.filter(t => t.status).map(t => `oo-${t.id}`)),
	runs: new Map(),
	unreviewed: new Set(samples.filter(t => t.unreviewed).map(t => t.id)),
	merge: Object.fromEntries(samples.filter(t => t.merge).map(t => [t.id, t.merge!])),
	jobs: new Map(),
	ports: new Map(),
	remotes: {},
};

// Only what App reads of the server's connection: the snapshot, and nothing to say.
const connection = {
	hello: undefined,
	snapshot: () => snapshot,
	onChange: () => () => {},
	onSay: () => () => {},
	onClose: () => () => {},
	request: async () => ({ id: '', ok: true, message: '' }),
} as unknown as ServerConnection;

// A terminal for Ink to draw on: each frame, whole (debug), lands in `frame`.
let frame = '';
const stdout = Object.assign(
	new Writable({
		write(chunk, _encoding, done) {
			// Past the cursor show/hide and the clearing on unmount.
			if (String(chunk).includes('\n')) frame = String(chunk);
			done();
		},
	}),
	{ columns: COLUMNS, rows: ROWS, isTTY: true },
);
const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {}, ref: () => {}, unref: () => {} });

const ink = render(<App connection={connection} />, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, patchConsole: false, interactive: true });
await sleep(300);
// The cursor on Active, the wide column, and on its second card.
stdin.write('l');
await sleep(100);
stdin.write('j');
await sleep(300);
ink.unmount();

// ANSI to HTML: the SGR codes Ink and chalk write (bold, dim, inverse, the 16 colours and 24-bit ones).
const PALETTE = ['#1e2030', '#ed8796', '#a6da95', '#eed49f', '#8aadf4', '#f5bde6', '#8bd5ca', '#cad3f5', '#6e738d', '#ee99a0', '#b8e8a8', '#f5e0b0', '#a5c0fa', '#f8d0ee', '#a8e6dc', '#ffffff'];
const FG = '#cad3f5';
const BG = '#24273a';
type Style = { fg?: string; bg?: string; bold?: boolean; dim?: boolean; inverse?: boolean };
// ⧗ (blocked) is in no common monospace font, so it's drawn: a filled hourglass in the text's colour.
const HOURGLASS = '<svg viewBox="0 0 10 14" width="0.8em" height="1em" style="vertical-align:-0.15em"><path d="M1 1h8L5 7 9 13H1l4-6z" fill="currentColor"/></svg>';
// Symbols the monospace font lacks fall back to wider ones, so each is held to one cell, as the terminal does.
const escape = (s: string) =>
	s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/[^\x00-\x7f\u2500-\u257f\u2026]/gu, c => `<span class="cell">${c === '⧗' ? HOURGLASS : c}</span>`);

function toHtml(ansi: string): string {
	let style: Style = {};
	let html = '';
	const span = (text: string) => {
		if (!text) return;
		let fg = style.fg ?? FG;
		let bg = style.bg;
		if (style.inverse) [fg, bg] = [bg ?? BG, fg];
		const css = [`color:${fg}`, bg && `background:${bg}`, style.bold && 'font-weight:700', style.dim && 'opacity:.55'].filter(Boolean).join(';');
		html += `<span style="${css}">${escape(text)}</span>`;
	};
	for (const part of ansi.split(/(\x1b\[[0-9;]*m)/)) {
		const sgr = /^\x1b\[([0-9;]*)m$/.exec(part);
		if (!sgr) {
			span(part.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
			continue;
		}
		const codes = (sgr[1] || '0').split(';').map(Number);
		for (let i = 0; i < codes.length; i++) {
			const c = codes[i]!;
			if (c === 0) style = {};
			else if (c === 1) style.bold = true;
			else if (c === 2) style.dim = true;
			else if (c === 22) style.bold = style.dim = false;
			else if (c === 7) style.inverse = true;
			else if (c === 27) style.inverse = false;
			else if (c >= 30 && c <= 37) style.fg = PALETTE[c - 30];
			else if (c >= 90 && c <= 97) style.fg = PALETTE[c - 90 + 8];
			else if (c >= 40 && c <= 47) style.bg = PALETTE[c - 40];
			else if (c >= 100 && c <= 107) style.bg = PALETTE[c - 100 + 8];
			else if (c === 39) style.fg = undefined;
			else if (c === 49) style.bg = undefined;
			else if ((c === 38 || c === 48) && codes[i + 1] === 2) {
				const rgb = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
				if (c === 38) style.fg = rgb;
				else style.bg = rgb;
				i += 4;
			} else if ((c === 38 || c === 48) && codes[i + 1] === 5) {
				const n = codes[i + 2]!;
				const color = n < 16 ? PALETTE[n] : undefined;
				if (c === 38) style.fg = color;
				else style.bg = color;
				i += 2;
			}
		}
	}
	return html;
}

const lines = frame.replace(/\n$/, '').split('\n').slice(0, ROWS);
const page = `<!doctype html><meta charset="utf-8"><style>
html { zoom: 2; }
body { margin: 0; background: #181926; width: max-content; }
.window { display: inline-block; margin: 24px; border-radius: 10px; background: ${BG}; box-shadow: 0 12px 40px rgba(0,0,0,.5); overflow: hidden; }
.bar { height: 30px; background: #1e2030; display: flex; align-items: center; gap: 8px; padding: 0 14px; }
.bar i { width: 12px; height: 12px; border-radius: 50%; display: block; }
.cell { display: inline-block; width: 1ch; text-align: center; }
pre { margin: 0; padding: 14px 18px 18px; font: 14px/1.3 'DejaVu Sans Mono', 'Menlo', monospace; color: ${FG}; white-space: pre; }
</style><div class="window"><div class="bar"><i style="background:#ed8796"></i><i style="background:#eed49f"></i><i style="background:#a6da95"></i></div><pre>${lines.map(toHtml).join('\n')}</pre></div>`;

const html = join(transcripts, 'board.html');
writeFileSync(html, page);
mkdirSync(dirname(OUT), { recursive: true });
// A small viewport, so the full page is the window and its margin; the zoom makes it 2x for sharp text.
execFileSync('npx', ['-y', `playwright@${PLAYWRIGHT}`, 'screenshot', '--full-page', '--viewport-size=200,200', `file://${html}`, OUT], { stdio: 'inherit' });
console.log(`Wrote ${OUT}`);
