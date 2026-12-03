// The page: the board one column at a time (phone width), a thread's details, and the sheets a request's questions
// and waits open in. Where it is lives in the URL's hash (#/active, #/t/12), so the phone's back button works.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Snapshot } from '../core/core.js';
import type { YesNo } from '../server/asker.js';
import type { Signal, Wait } from '../server/wire.js';
import type { Column, Thread } from '../state.js';
import type { ChannelUi, Connection } from './connection.js';
import { ALL_COLUMNS, badge, BOARD_COLUMNS, COLUMN_NAMES, currentTodo, marks, nextLine, remoteUrl, threadsIn, TODO_MARKS, undelivered, type Tone } from './model.js';

// Where the page is.

type Route = { view: 'board'; column: Column } | { view: 'thread'; id: string };

function parseRoute(hash: string): Route {
	const [, first, second] = hash.replace(/^#/, '').split('/');
	if (first === 't' && second) return { view: 'thread', id: decodeURIComponent(second) };
	const column = ALL_COLUMNS.find(c => c === first);
	return { view: 'board', column: column ?? lastColumn() };
}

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
	const [route, setRoute] = useState(() => parseRoute(location.hash));
	useEffect(() => {
		const changed = () => setRoute(parseRoute(location.hash));
		addEventListener('hashchange', changed);
		return () => removeEventListener('hashchange', changed);
	}, []);
	return route;
}

const go = (hash: string) => {
	if (location.hash !== hash) location.hash = hash;
};

// The channel: one question or wait at a time, shown as a sheet over whatever's on screen.

type Asking = { question: string; no: boolean; answer: (answer: YesNo) => void };
type Waiting = { wait: Wait; signal: (signal: Signal) => void; accept: boolean };

/** The page's ChannelUi, as state a component can draw: what's being asked, and what's being waited on. */
export function createChannel() {
	let asking: Asking[] = [];
	let waiting: Waiting | null = null;
	const listeners = new Set<() => void>();
	const changed = () => listeners.forEach(l => l());
	const ui: ChannelUi = {
		// Forms (`edit`) come with the page's forms; until then the server declines them for it.
		can: ['ask'],
		ask: (question, no) =>
			new Promise<YesNo>(resolve => {
				const entry: Asking = {
					question,
					no,
					answer: answer => {
						asking = asking.filter(a => a !== entry);
						changed();
						resolve(answer);
					},
				};
				asking = [...asking, entry];
				changed();
			}),
		edit: async () => null,
		wait: (wait, signal) => {
			waiting = wait ? { wait, signal, accept: false } : null;
			changed();
		},
	};
	return {
		ui,
		state: () => ({ asking: asking[0], waiting }),
		toggleAccept: () => {
			if (!waiting) return;
			waiting = { ...waiting, accept: !waiting.accept };
			waiting.signal({ action: 'accept', on: waiting.accept });
			changed();
		},
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
	};
}

export type Channel = ReturnType<typeof createChannel>;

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

/** The tone of a message as the board writes them: ✗ failed, ⚠ a warning. */
export const toneOf = (text: string): Tone => (text.startsWith('✗') ? 'alert' : text.startsWith('⚠') ? 'waiting' : 'muted');

// The page.

export function App({ connection, channel }: { connection: Connection; channel: Channel }) {
	const { snapshot, state } = useConnection(connection);
	const route = useRoute();
	const toasts = useToasts(connection);
	const { asking, waiting } = useChannel(channel);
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
	else if (route.view === 'thread') {
		const thread = snapshot.state.threads.find(t => t.id === route.id);
		body = thread ? <Details snapshot={snapshot} thread={thread} /> : <Notice title={`No thread #${route.id}`}>It may have been archived.</Notice>;
	} else body = <Board snapshot={snapshot} column={route.column} project={project} />;

	const projects = snapshot?.state.projects.map(p => p.name) ?? [];
	const back = route.view === 'thread';
	const threadColumn = route.view === 'thread' ? snapshot?.state.threads.find(t => t.id === route.id)?.column : undefined;
	return (
		<div class="app">
			<header class="top">
				{back ? (
					<button class="icon" aria-label="Back to the board" onClick={() => (history.length > 1 ? history.back() : go(`#/${threadColumn ?? lastColumn()}`))}>
						‹
					</button>
				) : (
					<span class="brand">oo</span>
				)}
				<span class={`dot ${state}`} title={state} />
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
			{waiting && <WaitSheet waiting={waiting} toggleAccept={channel.toggleAccept} />}
			{asking && <AskSheet asking={asking} />}
		</div>
	);
}

function Notice({ title, children }: { title: string; children?: ComponentChildren }) {
	return (
		<div class="notice">
			<h1>{title}</h1>
			<p>{children}</p>
		</div>
	);
}

// The board: tabs for the columns, one column's cards at a time; swipe to the next.

function Board({ snapshot, column, project }: { snapshot: Snapshot; column: Column; project: string | null }) {
	const [hidden, setHidden] = useState(column === 'ideas' || column === 'archived');
	const columns: readonly Column[] = hidden ? ALL_COLUMNS : BOARD_COLUMNS;
	const threads = threadsIn(snapshot, column, project);
	const swipe = useSwipe(delta => {
		const at = columns.indexOf(column);
		const next = columns[at + delta];
		if (next) go(`#/${next}`);
	});
	const tabs = useRef<HTMLElement>(null);
	useEffect(() => tabs.current?.querySelector('.current')?.scrollIntoView({ inline: 'center', block: 'nearest' }), [column]);
	return (
		<>
			<nav class="tabs" ref={tabs}>
				{columns.map(c => (
					<a href={`#/${c}`} class={c === column ? 'current' : ''} aria-current={c === column ? 'page' : undefined}>
						{COLUMN_NAMES[c]}
						<span class="count">{threadsIn(snapshot, c, project).length}</span>
					</a>
				))}
				<button class="more" onClick={() => setHidden(h => !h)} aria-pressed={hidden}>
					{hidden ? 'Less' : 'More'}
				</button>
			</nav>
			<ul class="cards" {...swipe}>
				{threads.length === 0 && <li class="empty">Nothing in {COLUMN_NAMES[column]}</li>}
				{threads.map(t => (
					<Card snapshot={snapshot} thread={t} />
				))}
			</ul>
		</>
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
			<a class={`card${t.local ? ' local' : ''}`} href={`#/t/${encodeURIComponent(t.id)}`} style={project ? `--project: var(--c-${project.color})` : undefined}>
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

// A thread's details: what it is, where it's at, its checkpoints, messages and plan.

function Details({ snapshot, thread: t }: { snapshot: Snapshot; thread: Thread }) {
	const b = badge(snapshot, t);
	const todos = t.todos ?? [];
	const current = currentTodo(todos);
	const inbox = t.inbox ?? [];
	const waiting = undelivered(inbox).length;
	const merge = snapshot.merge[t.id];
	const remote = remoteUrl(snapshot.remotes[t.id]);
	const job = snapshot.jobs.get(t.id);
	const status = useMemo(() => [b.meaning, job && `⟳ ${job.label}`, snapshot.unreviewed.has(t.id) && 'changes to review'].filter(Boolean).join(' · '), [b, job, snapshot.unreviewed, t.id]);
	return (
		<article class="details">
			<h1>
				<span class={`badge ${b.tone}`}>{b.mark}</span> #{t.id} {t.title}
			</h1>
			<p class="sub">
				{t.project} · {COLUMN_NAMES[t.column]}
				{t.local ? ' · Local' : ''}
				{t.branch ? ` · ${t.branch}` : ''}
			</p>
			<p class="sub">{status}</p>
			<p class="links">
				{t.ticket && (
					<a href={t.ticket.url} target="_blank" rel="noreferrer">
						{t.ticket.key}
					</a>
				)}
				{t.pr && (
					<a href={t.pr.url} target="_blank" rel="noreferrer">
						PR #{t.pr.number}
						{merge ? ` · ${merge.state.toLowerCase()}${merge.mergeable === 'CONFLICTING' ? ', conflicts' : ''}` : ''}
					</a>
				)}
				{remote && (
					<a href={remote} target="_blank" rel="noreferrer">
						Open in Claude
					</a>
				)}
			</p>

			{todos.length > 0 && (
				<section>
					<h2>
						Checkpoints <span class="count">{todos.filter(x => x.status === 'done').length}/{todos.length}</span>
					</h2>
					<ol class="todos">
						{todos.map((todo, i) => (
							<li class={`${todo.status}${i === current ? ' current' : ''}`}>
								<span class="todo-mark">{TODO_MARKS[todo.status]}</span>
								<span>
									{todo.afterMerge && <span class="after">after merge</span>}
									{todo.subject}
								</span>
							</li>
						))}
					</ol>
				</section>
			)}

			{inbox.length > 0 && (
				<section>
					<h2>
						Messages {waiting > 0 && <span class="count">{waiting} waiting</span>}
					</h2>
					<ul class="inbox">
						{[...inbox].reverse().map(m => (
							<li class={m.delivered ? 'delivered' : ''}>
								<div class="from">
									{m.from === 'user' ? 'You' : m.from === 'unverified' ? 'Unverified' : `#${m.from}`} · {new Date(m.ts).toLocaleString()}
									{!m.delivered && ' · waiting'}
								</div>
								<div class="text">{m.text}</div>
							</li>
						))}
					</ul>
				</section>
			)}

			{t.plan && (
				<section>
					<h2>Plan</h2>
					<pre class="plan">{t.plan}</pre>
				</section>
			)}
		</article>
	);
}

// The sheets a request's questions and waits open in.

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
