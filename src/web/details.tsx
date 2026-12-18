// A thread's details: what it is and where it's at, what can be done with it (the terminal's keys on a thread, as
// buttons), a comment for its claude, its checkpoints, messages and plan.

import { useState } from 'preact/hooks';
import { folders, normalizeFolder, senderLabel, shownTodo, TODO_MARKS, todoProgress, undelivered } from '../boardRules.js';
import type { Snapshot } from '../core/core.js';
import type { Thread } from '../state.js';
import { threadHash, type Run } from './nav.js';
import { badge, claudeOpen, claudeWorking, COLUMN_NAMES, hasConflicts, neighbours, remoteUrl } from './model.js';

export function Details({ snapshot, thread: t, run }: { snapshot: Snapshot; thread: Thread; run: Run }) {
	const b = badge(snapshot, t);
	const todos = t.todos ?? [];
	const current = shownTodo(todos);
	const inbox = t.inbox ?? [];
	const waiting = undelivered(inbox).length;
	const merge = snapshot.merge[t.id];
	const job = snapshot.jobs.get(t.id);
	// The folder ‹ Ideas files a Planned thread in, or Save refiles an idea in: as the Folder field has it.
	const [folder, setFolder] = useState(t.folder ?? '');
	const [folderOf, setFolderOf] = useState({ id: t.id, folder: t.folder });
	if (folderOf.id !== t.id || folderOf.folder !== t.folder) {
		// Another thread, or this one refiled: start again from where it is.
		setFolderOf({ id: t.id, folder: t.folder });
		setFolder(t.folder ?? '');
	}
	const status = [b.meaning, job && `⟳ ${job.label}`, snapshot.unreviewed.has(t.id) && 'changes to review'].filter(Boolean).join(' · ');
	return (
		<article class="details">
			<h1>
				<span class={`badge ${b.tone}`}>{b.mark}</span> #{t.id} {t.title}
			</h1>
			<p class="sub">
				{t.project} · {COLUMN_NAMES[t.column]}
				{t.folder ? ` · ${t.folder}/` : ''}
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
						{merge ? ` · ${merge.state.toLowerCase()}${hasConflicts(merge) ? ', conflicts' : ''}` : ''}
					</a>
				)}
			</p>

			{(t.column === 'ideas' || t.column === 'planned') && <FolderField snapshot={snapshot} thread={t} run={run} folder={folder} setFolder={setFolder} />}
			<Actions snapshot={snapshot} thread={t} run={run} folder={folder} />
			<RemoteLink snapshot={snapshot} thread={t} />
			<CommentBox thread={t} run={run} open={claudeOpen(snapshot, t)} />

			{todos.length > 0 && (
				<section>
					<h2>
						Checkpoints <span class="count">{todoProgress(todos)}</span>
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
									{senderLabel(m.from)} · {new Date(m.ts).toLocaleString()}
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
function Actions({ snapshot, thread: t, run, folder }: { snapshot: Snapshot; thread: Thread; run: Run; folder: string }) {
	const { left, right } = neighbours(t.column);
	const working = claudeWorking(snapshot, t);
	const todos = t.todos ?? [];
	const toReview = snapshot.unreviewed.has(t.id) || todos.some(x => x.status === 'review');
	const finished = t.column === 'done' || t.column === 'archived';
	const busy = snapshot.jobs.has(t.id);
	const merge = snapshot.merge[t.id];
	// Ready by GitHub's reckoning (checks passed, approved where that's required).
	const mergeable = merge?.state === 'OPEN' && merge.mergeable === 'MERGEABLE' && merge.mergeStateStatus === 'CLEAN';
	const send = (request: Parameters<Run>[0]) => () => void run(request);
	return (
		// Disabled, every button in it, while the thread's busy in the background.
		<fieldset class="actions" aria-label="Actions" disabled={busy}>
			{toReview && (
				<a class="button primary" href={`${threadHash(t.id)}/diff/step`}>
					Review the step
				</a>
			)}
			{!finished && !working && (
				<button onClick={send({ op: 'wake', thread: t.id })}>
					Wake claude
				</button>
			)}
			{t.branch && <a class="button" href={`${threadHash(t.id)}/diff/thread`}>Thread diff</a>}
			{left && (
				// Shelving it files it in the Folder field's folder ('' for none), as H's picker does in the terminal.
				<button onClick={send({ op: 'moveColumn', thread: t.id, delta: -1, ...(left === 'ideas' && { folder: normalizeFolder(folder) ?? '' }) })}>
					‹ {COLUMN_NAMES[left]}
				</button>
			)}
			{/* Into PR opens (or pushes to) its PR: the pop quiz, then its description to edit. */}
			{right && (
				<button class={right === 'pr' ? 'primary' : ''} onClick={send({ op: 'moveColumn', thread: t.id, delta: 1 })}>
					{right !== 'pr' ? COLUMN_NAMES[right] : t.pr ? 'Push to the PR' : 'Open the PR'} ›
				</button>
			)}
			{right === 'pr' && !t.pr && (
				<button onClick={send({ op: 'openPr', thread: t.id, skipQuiz: true })} title="With the saved or claude's description, unedited">
					Open it without the quiz
				</button>
			)}
			{t.column === 'pr' && t.pr && (
				<>
					<button onClick={send({ op: 'openPr', thread: t.id })} title="Push the branch to its PR">
						Push
					</button>
					<button
						class={mergeable ? 'primary' : ''}
						disabled={hasConflicts(merge)}
						onClick={() => confirm(`Merge PR #${t.pr!.number}, ${t.title}?`) && void run({ op: 'merge', thread: t.id })}
					>
						Merge
					</button>
				</>
			)}
			{!finished && t.column !== 'ideas' && (
				<button onClick={send({ op: 'toggleLocal', thread: t.id })}>
					{t.local ? 'Leave Local' : 'Local'}
				</button>
			)}
			{t.branch && !finished && (
				<button class={t.rebaseFrom ? 'primary' : ''} onClick={send({ op: 'rebase', thread: t.id })}>
					Rebase
				</button>
			)}
			<button onClick={send({ op: 'open', thread: t.id })} title="Open its claude's window on the computer">
				Open in tmux
			</button>
			{(t.column === 'pr' || t.column === 'followup') && (
				<button onClick={send({ op: 'finish', thread: t.id })}>
					Done
				</button>
			)}
			{t.column !== 'archived' && (
				<button class="quiet" onClick={send({ op: 'archive', thread: t.id })}>
					Archive
				</button>
			)}
		</fieldset>
	);
}

/**
 * The IDEAS folder it's filed in (web/auth), typed or picked from the ones in use. On an idea Save refiles it there;
 * on a Planned thread ‹ Ideas shelves it there.
 */
function FolderField({ snapshot, thread: t, run, folder, setFolder }: { snapshot: Snapshot; thread: Thread; run: Run; folder: string; setFolder: (folder: string) => void }) {
	const [saving, setSaving] = useState(false);
	const id = `folder-${t.id}`;
	const idea = t.column === 'ideas';
	const changed = (normalizeFolder(folder) ?? '') !== (t.folder ?? '');
	const save = async (e: Event) => {
		e.preventDefault();
		if (!idea || !changed) return;
		setSaving(true);
		await run({ op: 'folder', thread: t.id, folder: normalizeFolder(folder) });
		setSaving(false);
	};
	return (
		<form class="folder-field" onSubmit={save}>
			<label for={id}>{idea ? 'Folder' : 'Folder ‹ Ideas files it in'}</label>
			<input id={id} list={`${id}-list`} value={folder} placeholder="none" autocapitalize="off" autocomplete="off" onInput={e => setFolder((e.target as HTMLInputElement).value)} />
			<datalist id={`${id}-list`}>
				{folders(snapshot.state.threads).map(f => (
					<option value={f} />
				))}
			</datalist>
			{idea && (
				<button class="primary" type="submit" disabled={saving || !changed}>
					{saving ? 'Saving…' : 'Save'}
				</button>
			)}
		</form>
	);
}

/** Its claude in the Claude app, through Remote Control when that's on for it. */
function RemoteLink({ snapshot, thread: t }: { snapshot: Snapshot; thread: Thread }) {
	const url = remoteUrl(snapshot, t);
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

/** A comment for the thread's claude: pasted in if its window is open, else it's woken with it (the terminal's c). */
function CommentBox({ thread: t, run, open }: { thread: Thread; run: Run; open: boolean }) {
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
		<form class="comment" onSubmit={submit}>
			<label for={`comment-${t.id}`}>Tell claude</label>
			<textarea id={`comment-${t.id}`} rows={3} value={text} onInput={e => setText((e.target as HTMLTextAreaElement).value)} placeholder={open ? 'Pasted into its window' : 'Wakes it with this'} />
			<button class="primary" type="submit" disabled={sending || !text.trim()}>
				{sending ? 'Sending…' : 'Send'}
			</button>
		</form>
	);
}
