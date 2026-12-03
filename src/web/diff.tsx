// The step's or the thread's diff (the terminal's d and D), with claude's last reply, a file at a time. A step is
// approved from here: the server stages it, claude drafts the message, and the commit form opens (forms.tsx).

import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Diffed } from '../server/commands.js';
import type { Thread } from '../state.js';
import { Notice } from './ui.js';
import { parseDiff, type DiffFile } from './model.js';
import { go, threadHash, type DiffKind, type Run } from './nav.js';

export function DiffView({ thread: t, kind, run }: { thread: Thread; kind: DiffKind; run: Run }) {
	const [diffed, setDiffed] = useState<Diffed | null | undefined>(undefined);
	const [approving, setApproving] = useState(false);
	const load = async () => {
		setDiffed(undefined);
		const reply = await run({ op: 'diff', thread: t.id, kind });
		setDiffed(reply.ok ? ((reply.data as Diffed | undefined) ?? null) : null);
	};
	useEffect(() => void load(), [t.id, kind]);
	// Parsed and drawn once per diff: the page re-renders on every change to the board, and a diff can be thousands of
	// lines. Preact doesn't diff an element it's given again unchanged.
	const files = useMemo(() => (diffed && !diffed.empty ? parseDiff(diffed.diff) : []), [diffed]);
	const fileList = useMemo(() => <Files files={files} />, [files]);

	const approve = async (withoutChanges = false) => {
		setApproving(true);
		const reply = await run({ op: 'approve', thread: t.id, withoutChanges });
		setApproving(false);
		if (reply.ok && !/cancelled/i.test(reply.message)) go(threadHash(t.id));
	};

	const title = kind === 'step' ? 'Step diff' : 'Thread diff';
	if (diffed === undefined) return <Notice title={title}>Loading…</Notice>;
	if (diffed === null) return <Notice title={title}>Couldn’t get the diff.</Notice>;
	return (
		<article class="diff-view">
			<h1>
				{title} <span class="sub">#{t.id}</span>
			</h1>
			{diffed.response && (
				<details class="response" open={kind === 'step'}>
					<summary>Claude’s last reply</summary>
					<div class="text">{diffed.response}</div>
				</details>
			)}
			{diffed.empty ? (
				<p class="sub">No {kind} changes.</p>
			) : (
				<>
					<p class="sub">
						{files.length} file{files.length === 1 ? '' : 's'}
						{diffed.truncated && ' · cut short: see the rest on the computer'}
					</p>
					{fileList}
				</>
			)}
			<div class="bar">
				{kind === 'step' && !diffed.empty && (
					<button class="primary" disabled={approving} onClick={() => void approve()}>
						{approving ? 'Approving…' : 'Approve'}
					</button>
				)}
				{kind === 'step' && diffed.empty && diffed.todo && (
					<button class="primary" disabled={approving} onClick={() => void approve(true)}>
						Mark “{diffed.todo}” done
					</button>
				)}
				<button disabled={approving} onClick={() => void load()}>
					Refresh
				</button>
			</div>
		</article>
	);
}

/** The diff's files, a file at a time. */
const Files = ({ files }: { files: DiffFile[] }) => (
	<>
		{files.map(file => (
			<details class="file" open={files.length <= 8}>
				<summary>
					<span class="path">{file.path}</span>
					<span class="add">+{file.added}</span> <span class="del">−{file.removed}</span>
				</summary>
				<pre class="lines">
					{file.lines.map(line => (
						<div class={line.kind}>{line.text || ' '}</div>
					))}
				</pre>
			</details>
		))}
	</>
);
