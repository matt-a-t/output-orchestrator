// A thread's details: what it is and where it's at, what can be done with it (the terminal's keys on a thread, as
// buttons), a message for its claude, its checkpoints, messages and plan.

import { useState } from 'preact/hooks';
import type { Snapshot } from '../core/core.js';
import type { Thread } from '../state.js';
import { threadHash, type Run } from './nav.js';
import { badge, claudeOpen, COLUMN_NAMES, currentTodo, neighbours, remoteUrl, TODO_MARKS, undelivered } from './model.js';

export function Details({ snapshot, thread: t, run }: { snapshot: Snapshot; thread: Thread; run: Run }) {
	const b = badge(snapshot, t);
	const todos = t.todos ?? [];
	const current = currentTodo(todos);
	const inbox = t.inbox ?? [];
	const waiting = undelivered(inbox).length;
	const merge = snapshot.merge[t.id];
	const job = snapshot.jobs.get(t.id);
	const status = [b.meaning, job && `⟳ ${job.label}`, snapshot.unreviewed.has(t.id) && 'changes to review'].filter(Boolean).join(' · ');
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
			</p>

			<Actions snapshot={snapshot} thread={t} run={run} />
			<RemoteLink snapshot={snapshot} thread={t} />
			<MessageBox thread={t} run={run} open={claudeOpen(snapshot, t)} />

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

/** What the terminal's keys do on a thread, as the buttons that make sense for where it is. */
function Actions({ snapshot, thread: t, run }: { snapshot: Snapshot; thread: Thread; run: Run }) {
	const { left, right } = neighbours(t.column);
	const working = claudeOpen(snapshot, t) && snapshot.statuses[t.id] === 'working';
	const todos = t.todos ?? [];
	const toReview = snapshot.unreviewed.has(t.id) || todos.some(x => x.status === 'review');
	const finished = t.column === 'done' || t.column === 'archived';
	const busy = snapshot.jobs.has(t.id);
	const merge = snapshot.merge[t.id];
	// Ready by GitHub's reckoning (checks passed, approved where that's required).
	const mergeable = merge?.state === 'OPEN' && merge.mergeable === 'MERGEABLE' && merge.mergeStateStatus === 'CLEAN';
	const send = (request: Parameters<Run>[0]) => () => void run(request);
	return (
		<section class="actions" aria-label="Actions">
			{toReview && (
				<a class="button primary" href={`${threadHash(t.id)}/diff/step`}>
					Review the step
				</a>
			)}
			{!finished && !working && (
				<button disabled={busy} onClick={send({ op: 'wake', thread: t.id })}>
					Wake claude
				</button>
			)}
			{t.branch && <a class="button" href={`${threadHash(t.id)}/diff/thread`}>Thread diff</a>}
			{left && (
				<button disabled={busy} onClick={send({ op: 'moveColumn', thread: t.id, delta: -1 })}>
					‹ {COLUMN_NAMES[left]}
				</button>
			)}
			{right && right !== 'pr' && (
				<button disabled={busy} onClick={send({ op: 'moveColumn', thread: t.id, delta: 1 })}>
					{COLUMN_NAMES[right]} ›
				</button>
			)}
			{right === 'pr' && (
				<>
					<button class="primary" disabled={busy} onClick={send({ op: 'openPr', thread: t.id })} title="The pop quiz, then the PR's description to edit">
						{t.pr ? 'Push to the PR ›' : 'Open the PR ›'}
					</button>
					{!t.pr && (
						<button disabled={busy} onClick={send({ op: 'openPr', thread: t.id, skipQuiz: true })} title="With the saved or claude's description, unedited">
							Open it without the quiz
						</button>
					)}
				</>
			)}
			{t.column === 'pr' && t.pr && (
				<>
					<button disabled={busy} onClick={send({ op: 'openPr', thread: t.id })} title="Push the branch to its PR">
						Push
					</button>
					<button
						class={mergeable ? 'primary' : ''}
						disabled={busy || merge?.mergeable === 'CONFLICTING'}
						onClick={() => confirm(`Merge PR #${t.pr!.number}, ${t.title}?`) && void run({ op: 'merge', thread: t.id })}
					>
						Merge
					</button>
				</>
			)}
			{!finished && t.column !== 'ideas' && (
				<button disabled={busy} onClick={send({ op: 'toggleLocal', thread: t.id })}>
					{t.local ? 'Leave Local' : 'Local'}
				</button>
			)}
			{t.branch && !finished && (
				<button class={t.rebaseFrom ? 'primary' : ''} disabled={busy} onClick={send({ op: 'rebase', thread: t.id })}>
					Rebase
				</button>
			)}
			<button disabled={busy} onClick={send({ op: 'open', thread: t.id })} title="Open its claude's window on the computer">
				Open in tmux
			</button>
			{(t.column === 'pr' || t.column === 'followup') && (
				<button disabled={busy} onClick={send({ op: 'finish', thread: t.id })}>
					Done
				</button>
			)}
			{t.column !== 'archived' && (
				<button class="quiet" disabled={busy} onClick={send({ op: 'archive', thread: t.id })}>
					Archive
				</button>
			)}
		</section>
	);
}

/** Its claude in the Claude app, through Remote Control when that's on for it. */
function RemoteLink({ snapshot, thread: t }: { snapshot: Snapshot; thread: Thread }) {
	const url = remoteUrl(snapshot.remotes[t.id]);
	if (url) {
		return (
			<p class="remote">
				<a class="button" href={url} target="_blank" rel="noreferrer">
					Open in Claude
				</a>
			</p>
		);
	}
	if (!claudeOpen(snapshot, t)) return null;
	return (
		<p class="remote note">
			Remote Control isn’t on for this claude, so the Claude app can’t open it. Set <code>"remoteControlAtStartup": true</code> in{' '}
			<code>~/.claude/settings.json</code> on the computer; claudes started after that can be opened from here. (
			<a href="https://claude.ai/code" target="_blank" rel="noreferrer">
				claude.ai/code
			</a>
			)
		</p>
	);
}

/** A message for the thread's claude: pasted in if its window is open, else it's woken with it (the terminal's c). */
function MessageBox({ thread: t, run, open }: { thread: Thread; run: Run; open: boolean }) {
	const [text, setText] = useState('');
	const [sending, setSending] = useState(false);
	const submit = async (e: Event) => {
		e.preventDefault();
		if (!text.trim()) return;
		setSending(true);
		const reply = await run({ op: 'comment', thread: t.id, text: text.trim() });
		setSending(false);
		if (reply.ok) setText('');
	};
	return (
		<form class="message" onSubmit={submit}>
			<label for={`message-${t.id}`}>Tell claude</label>
			<textarea id={`message-${t.id}`} rows={3} value={text} onInput={e => setText((e.target as HTMLTextAreaElement).value)} placeholder={open ? 'Pasted into its window' : 'Wakes it with this'} />
			<button class="primary" type="submit" disabled={sending || !text.trim()}>
				{sending ? 'Sending…' : 'Send'}
			</button>
		</form>
	);
}
