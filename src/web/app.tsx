// The page: the board one column at a time (phone width), a thread's details and diffs, and the sheets a request's
// questions, forms and waits open in. Where it is lives in the URL's hash (#/active, #/t/12, #/t/12/diff/step), so
// the phone's back button works.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Snapshot } from '../core/core.js';
import { ALL_COLUMNS, COLUMNS, hidden, isFolderRow, type Column, type FolderRow } from '../boardRules.js';
import { resultMessage } from '../errors.js';
import type { Thread } from '../state.js';
import type { Asking, Channel, Waiting } from './channel.js';
import type { Connection } from './connection.js';
import { Details } from './details.js';
import { DiffView } from './diff.js';
import { EditSheet } from './forms.js';
import { go, threadHash, type DiffKind, type Run } from './nav.js';
import { Notice } from './ui.js';
import { badge, columnHash, COLUMN_NAMES, folderHash, ideaRows, marks, nextLine, parseRoute, threadsIn, toneOf, type Route, type Tone } from './model.js';

// Where the page is (model.ts's parseRoute), and what's kept between visits.

const COLUMN_KEY = 'oo-column';
const PROJECT_KEY = 'oo-project';

/** Per-viewer conveniences only: the page works the same without them (private windows, cleared storage). */
function stored(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function store(key: string, value: string | null) {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// Not kept, then.
	}
}

function lastColumn(): Column {
	const column = stored(COLUMN_KEY);
	return ALL_COLUMNS.find(c => c === column) ?? 'active';
}

function useRoute(): Route {
	const [route, setRoute] = useState(() => parseRoute(location.hash, lastColumn()));
	useEffect(() => {
		const changed = () => setRoute(parseRoute(location.hash, lastColumn()));
		addEventListener('hashchange', changed);
		return () => removeEventListener('hashchange', changed);
	}, []);
	return route;
}



// The channel (channel.ts): one question or wait at a time, shown as a sheet over whatever's on screen.

function useChannel(channel: Channel) {
	const [state, setState] = useState(channel.state);
	useEffect(() => channel.subscribe(() => setState(channel.state())), [channel]);
	return state;
}

// The connection's snapshot and what the server says.

function useConnection(connection: Connection) {
	const [, setTick] = useState(0);
	useEffect(() => connection.onChange(() => setTick(n => n + 1)), [connection]);
	return { snapshot: connection.snapshot, state: connection.state };
}

type Toast = { id: number; text: string; tone: Tone };

function useToasts(connection: Connection) {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const next = useRef(0);
	const show = (text: string, tone: Tone = 'muted') => {
		if (!text) return;
		const id = ++next.current;
		setToasts(t => [...t.slice(-2), { id, text, tone }]);
		setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 6000);
	};
	useEffect(() => connection.onSay(text => show(text, toneOf(text))), [connection]);
	return { toasts, show, dismiss: (id: number) => setToasts(t => t.filter(x => x.id !== id)) };
}

// Sending a command: its busy line while it runs, and what it said after.

function useRun(connection: Connection, show: (text: string, tone?: Tone) => void) {
	const [busy, setBusy] = useState<string | null>(null);
	const run: Run = async (request, context) => {
		setBusy('…');
		const reply = await connection.request(request, { context, onProgress: p => p.busy !== undefined && setBusy(p.busy ?? null) });
		setBusy(null);
		const message = resultMessage(reply);
		show(message, toneOf(message));
		return reply;
	};
	return { run, busy };
}

// The page.

export function App({ connection, channel }: { connection: Connection; channel: Channel }) {
	const { snapshot, state } = useConnection(connection);
	const route = useRoute();
	const toasts = useToasts(connection);
	const { run, busy } = useRun(connection, toasts.show);
	const { asking, editing, waiting } = useChannel(channel);
	const [project, setProject] = useState<string | null>(() => stored(PROJECT_KEY));

	useEffect(() => {
		if (route.view === 'board') store(COLUMN_KEY, route.column);
	}, [route]);
	const pickProject = (name: string | null) => {
		setProject(name);
		store(PROJECT_KEY, name);
	};

	let body: ComponentChildren;
	if (state === 'unauthorized') body = <Notice title="Not signed in">Open the link <code>oo web</code> prints on your computer, then come back.</Notice>;
	else if (!snapshot) body = <Notice title={state === 'closed' ? 'Can’t reach oo' : 'Connecting…'}>{state === 'closed' ? 'Is oo server running? Trying again…' : ''}</Notice>;
	else if (route.view === 'board') body = <Board snapshot={snapshot} column={route.column} folder={route.folder} project={project} />;
	else {
		const thread = snapshot.state.threads.find(t => t.id === route.id);
		if (!thread) body = <Notice title={`No thread #${route.id}`}>It may have been archived.</Notice>;
		else if (route.view === 'diff') body = <DiffView thread={thread} kind={route.kind} run={run} />;
		else body = <Details snapshot={snapshot} thread={thread} run={run} />;
	}

	const projects = snapshot?.state.projects.map(p => p.name) ?? [];
	const back = route.view !== 'board';
	const upThread = route.view === 'thread' ? snapshot?.state.threads.find(t => t.id === route.id) : undefined;
	const up = route.view === 'diff' ? threadHash(route.id) : upThread ? columnHash(upThread.column, upThread.folder) : columnHash(lastColumn());
	return (
		<div class="app">
			<header class="top">
				{back ? (
					<button class="icon" aria-label="Back" onClick={() => (history.length > 1 ? history.back() : go(up))}>
						‹
					</button>
				) : (
					<span class="brand">oo</span>
				)}
				<span class={`dot ${state}`} title={state} />
				{busy && <span class="busy">{busy}</span>}
				<span class="spacer" />
				{!back && projects.length > 1 && (
					<select aria-label="Project" value={project ?? ''} onChange={e => pickProject((e.target as HTMLSelectElement).value || null)}>
						<option value="">All projects</option>
						{projects.map(p => (
							<option value={p}>{p}</option>
						))}
					</select>
				)}
			</header>
			<main>{body}</main>
			<div class="toasts" aria-live="polite">
				{toasts.toasts.map(t => (
					<button class={`toast ${t.tone}`} onClick={() => toasts.dismiss(t.id)}>
						{t.text}
					</button>
				))}
			</div>
			{/* A form takes the place of the wait it follows, as in the terminal's popup. */}
			{waiting && !editing && <WaitSheet waiting={waiting} toggleAccept={channel.toggleAccept} />}
			{editing && <EditSheet key={editing.id} editing={editing} />}
			{asking && <AskSheet key={asking.id} asking={asking} />}
		</div>
	);
}


// The board: tabs for the columns, one column's cards at a time; swipe to the next.

function Board({ snapshot, column, folder, project }: { snapshot: Snapshot; column: Column; folder: string; project: string | null }) {
	const [showHidden, setShowHidden] = useState(hidden(column));
	const columns: readonly Column[] = showHidden ? ALL_COLUMNS : COLUMNS;
	// Ideas shows a folder at a time, its subfolders first; the other columns, all their threads.
	const ideas = column === 'ideas' ? ideaRows(snapshot, project, folder) : undefined;
	const rows: (Thread | FolderRow)[] = ideas ? ideas.rows : threadsIn(snapshot, column, project);
	const swipe = useSwipe(delta => {
		const at = columns.indexOf(column);
		const next = columns[at + delta];
		if (next) go(columnHash(next));
	});
	const tabs = useRef<HTMLElement>(null);
	useEffect(() => tabs.current?.querySelector('.current')?.scrollIntoView({ inline: 'center', block: 'nearest' }), [column]);
	return (
		<>
			<nav class="tabs" ref={tabs}>
				{columns.map(c => (
					<a href={columnHash(c)} class={c === column ? 'current' : ''} aria-current={c === column ? 'page' : undefined}>
						{COLUMN_NAMES[c]}
						<span class="count">{threadsIn(snapshot, c, project).length}</span>
					</a>
				))}
				<button class="more" onClick={() => setShowHidden(h => !h)} aria-pressed={showHidden}>
					{showHidden ? 'Less' : 'More'}
				</button>
			</nav>
			{ideas?.path && <Breadcrumb path={ideas.path} />}
			<ul class="cards" {...swipe}>
				{rows.length === 0 && <li class="empty">Nothing in {COLUMN_NAMES[column]}</li>}
				{rows.map(row => (isFolderRow(row) ? <FolderLink row={row} /> : <Card snapshot={snapshot} thread={row} />))}
			</ul>
		</>
	);
}

/** Where in Ideas the tab is: Ideas › web › auth, each but the last a link up to it. */
function Breadcrumb({ path }: { path: string }) {
	const segments = path.split('/');
	return (
		<nav class="crumbs" aria-label="Folder">
			<a href={folderHash('')}>Ideas</a>
			{segments.map((name, i) => {
				const here = segments.slice(0, i + 1).join('/');
				return (
					<>
						<span class="sep">›</span>
						{i === segments.length - 1 ? <span aria-current="page">{name}</span> : <a href={folderHash(here)}>{name}</a>}
					</>
				);
			})}
		</nav>
	);
}

/** A folder inside the one Ideas is showing, with how many ideas it holds (nested ones too). */
function FolderLink({ row }: { row: FolderRow }) {
	return (
		<li>
			<a class="card folder" href={folderHash(row.folder)}>
				<span class="folder-mark">▸</span>
				<span class="title">{row.name}</span>
				<span class="count">{row.count}</span>
			</a>
		</li>
	);
}

/** A horizontal swipe on the element: -1 for one to the right (back a column), 1 for one to the left. */
function useSwipe(onSwipe: (delta: -1 | 1) => void) {
	const start = useRef<{ x: number; y: number } | null>(null);
	return {
		onTouchStart: (e: TouchEvent) => {
			const touch = e.touches[0];
			start.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
		},
		onTouchEnd: (e: TouchEvent) => {
			const from = start.current;
			const touch = e.changedTouches[0];
			start.current = null;
			if (!from || !touch) return;
			const dx = touch.clientX - from.x;
			const dy = touch.clientY - from.y;
			if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) onSwipe(dx < 0 ? 1 : -1);
		},
	};
}

function Card({ snapshot, thread: t }: { snapshot: Snapshot; thread: Thread }) {
	const b = badge(snapshot, t);
	const project = snapshot.state.projects.find(p => p.name === t.project);
	const line = nextLine(t);
	return (
		<li>
			<a class={`card${t.local ? ' local' : ''}`} href={threadHash(t.id)} style={project ? `--project: var(--c-${project.color})` : undefined}>
				<div class="head">
					<span class={`badge ${b.tone}`} title={b.meaning}>
						{b.mark}
					</span>
					<span class="id">#{t.id}</span>
					<span class="title">{t.title}</span>
				</div>
				<div class="meta">
					{marks(snapshot, t).map(m => (
						<span class={`mark ${m.tone}`} title={m.title}>
							{m.text}
						</span>
					))}
					{t.ticket && <span class="mark muted">{t.ticket.key}</span>}
					{t.pr && <span class="mark muted">PR #{t.pr.number}</span>}
					<span class="project">{t.project}</span>
				</div>
				{line && <div class="next">{line}</div>}
			</a>
		</li>
	);
}

// The sheets a request's questions and waits open in (its forms' are forms.tsx's).

function AskSheet({ asking }: { asking: Asking }) {
	return (
		<div class="sheet-back" role="dialog" aria-modal="true" aria-label={asking.question}>
			<div class="sheet">
				<p class="question">{asking.question}</p>
				<div class="buttons">
					<button class="primary" onClick={() => asking.answer('y')}>
						Yes
					</button>
					{asking.no && <button onClick={() => asking.answer('n')}>No</button>}
					<button class="quiet" onClick={() => asking.answer(null)}>
						Cancel
					</button>
				</div>
			</div>
		</div>
	);
}

function WaitSheet({ waiting, toggleAccept }: { waiting: Waiting; toggleAccept: () => void }) {
	const { wait, signal } = waiting;
	return (
		<div class="sheet-back" role="dialog" aria-modal="true" aria-label={wait.title}>
			<div class="sheet">
				<p class="sheet-title">{wait.title.trim()}</p>
				<p class="question">
					<span class="spinner" aria-hidden="true" /> {wait.text}
				</p>
				<div class="buttons">
					{wait.accept && (
						<button class={waiting.accept ? 'primary' : ''} aria-pressed={waiting.accept} onClick={toggleAccept}>
							{waiting.accept ? 'Will take it as it is' : 'Take it as it is'}
						</button>
					)}
					{wait.skip && <button onClick={() => signal({ action: 'skip' })}>{wait.skip}</button>}
					{wait.cancel && (
						<button class="quiet" onClick={() => signal({ action: 'cancel' })}>
							Cancel
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
