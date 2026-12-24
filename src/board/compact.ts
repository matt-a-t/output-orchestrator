// Compacting a thread's claude between steps: approving one is a natural point to drop the conversation behind it,
// so the next step's turns don't all re-send it. Claude hears that the step was approved once that's done.

import { setTimeout as sleep } from 'node:timers/promises';
import type { BoardCore } from '../core/core.js';
import { nextTodo } from '../boardRules.js';
import { errorMessage } from '../errors.js';
import type { CompactBox } from '../formText.js';
import { compactedSince } from '../idle.js';
import { askJev, NEEDS_CONVERSATION } from '../jev.js';
import type { Thread, Todo } from '../state.js';
import { pasteInto, threadWindowName, windowNames } from '../tmux.js';
import { approvedTodo, merged, setTodoStatus } from '../threads.js';
import { contextUse, formatTokens, lastAssistantTextAsync, worthFreshStart } from '../transcripts.js';
import type { Board } from './board.js';
import { atPrompt, wakeThread } from './claude.js';
import { tellClaude } from './messages.js';

/** A compaction that hasn't shown up in the transcript by now (they take well under a minute) has failed; claude is told anyway. */
export const COMPACT_TIMEOUT = 3 * 60_000;

// One line, and short: claude takes a long paste as an attachment, not as a command.
const MAX_SUBJECT = 200;

/** The thread's checkpoints once its step is approved, and the one claude goes on to (-1 for none). */
function afterApproval(thread: Thread): { todos: Todo[]; next: number } {
	const todos = thread.todos ?? [];
	const item = approvedTodo(todos);
	const ticked = item === -1 ? todos : setTodoStatus(todos, item, 'done');
	return { todos: ticked, next: nextTodo(ticked, merged(thread)) };
}

/**
 * The commit form's compact checkbox for approving the thread's step: on if its conversation is big enough to be worth
 * it (worthFreshStart). Undefined, for no checkbox, with no checkpoint left to go on to, no conversation yet, or while
 * it's still compacting since the last step.
 */
export function compactBox(thread: Thread): CompactBox | undefined {
	const { next } = afterApproval(thread);
	const use = thread.transcriptPath ? contextUse(thread.transcriptPath, { fresh: true }) : undefined;
	if (next === -1 || !use || thread.afterCompact) return;
	const size = use.compacted ? `~${formatTokens(use.tokens)} tokens, already compacted` : `${formatTokens(use.tokens)} tokens`;
	return { on: worthFreshStart(use), label: `compact first (${size})` };
}

/**
 * compactBox's checkbox once Jev has said whether the next step still needs the conversation, starting it off if so,
 * and its label saying what Jev thought. Without an answer it stays on. Never rejects.
 */
export async function jevBox(box: CompactBox, thread: Thread): Promise<CompactBox> {
	const reply = thread.transcriptPath ? await lastAssistantTextAsync(thread.transcriptPath) : undefined;
	const needs = await askJev({ plan: thread.plan, ...afterApproval(thread), commit: thread.drafts?.commit, reply });
	if (typeof needs !== 'number') return { ...box, label: `${box.label} · Jev didn't answer: ${needs.problem}` };
	const on = needs < NEEDS_CONVERSATION;
	const percent = Math.round((on ? 1 - needs : needs) * 100);
	return { on, label: `${box.label} · Jev: next step likely ${on ? "doesn't need" : 'needs'} this conversation (${percent}%)` };
}

/** The /compact sent before going on to checkpoint `next` of `todos`, saying what its summary should keep. */
export function compactPrompt(todos: Todo[], next: number): string {
	const subject = todos[next]!.subject.replace(/\s+/g, ' ').slice(0, MAX_SUBJECT);
	return `/compact Keep what the remaining checkpoints need: decisions made with the user, findings and gotchas, and which files matter. The plan and checkpoints are saved (oo thread show). Next is checkpoint ${next + 1}: ${subject}`;
}

/**
 * Send the thread's claude `compact` (see compactPrompt), waking it first if it's closed, and leave `prompt` for
 * startCompactions to tell it afterwards. It's kept on the thread meanwhile, so a server restart doesn't lose it.
 * `open` is whether its window is, with claude at its prompt. Returns the end of the board's message about it.
 */
export async function compactThenTell(board: Board, thread: Thread, compact: string, prompt: string, open: boolean): Promise<string> {
	const set = (sentAt?: number) => board.updateThread(thread.id, { afterCompact: { prompt, sentAt } });
	if (open) {
		set(Date.now());
		try {
			await pasteInto(threadWindowName(thread.id), compact);
		} catch (err) {
			return ` · ⚠ not compacted: ${errorMessage(err)}${await giveUp(board, thread, prompt)}`;
		}
		return ' · compacting claude, then telling it';
	}
	set();
	void wakeThread(board, thread, compact)
		.then(async woke => {
			if (woke) set(Date.now());
			else await giveUp(board, thread, prompt);
		})
		.catch(async err => {
			await giveUp(board, thread, prompt);
			board.setMessage(`✗ Couldn't wake #${thread.id}: ${errorMessage(err)}`);
		});
	return ' · waking claude to compact, then hear it';
}

/** Leave `prompt` in the inbox instead of compacting: claude hears it when it next starts. */
async function giveUp(board: Board, thread: Thread, prompt: string): Promise<string> {
	const said = await tellClaude(board, thread, prompt, 'closed');
	board.updateThread(thread.id, { afterCompact: undefined });
	return said;
}

/**
 * Tell each claude compacting before its next step (Thread's afterCompact) what was left for it, once its transcript
 * shows the compaction, or it's taking too long. If it's been given something else since, or was closed, that goes to its inbox.
 */
export function startCompactions(core: BoardCore, { every = 1000, settle = 1000, timeout = COMPACT_TIMEOUT } = {}): () => void {
	const { board } = core;
	// Threads being told right now, so they're only told once.
	const telling = new Set<string>();
	let checking = false;
	let stopped = false;
	// Being woken when the last server stopped, so whether it was ever told to compact isn't known: don't wait for it.
	for (const t of core.state().threads) {
		if (t.afterCompact && t.afterCompact.sentAt === undefined) board.updateThread(t.id, { afterCompact: { ...t.afterCompact, sentAt: Date.now() - timeout } });
	}

	const tell = async (thread: Thread, prompt: string, compacted: boolean) => {
		// The transcript shows it a little before claude's prompt takes input (and before anything queued meanwhile starts).
		if (compacted) await sleep(settle);
		// The next server tells it: the thread still has its prompt.
		if (stopped) return;
		const id = thread.id;
		let how: 'told' | 'busy' | 'closed' = 'closed';
		try {
			if (await atPrompt(board, thread)) {
				await pasteInto(threadWindowName(id), prompt);
				how = 'told';
			} else if ((await windowNames()).includes(threadWindowName(id))) how = 'busy';
		} catch {
			// Its window went as it was told: it hears it when it next starts.
		}
		const said = await tellClaude(board, thread, prompt, how);
		// Only now, so nothing before this can lose it.
		board.updateThread(id, { afterCompact: undefined });
		board.setMessage(`${compacted ? `Compacted #${id}'s claude` : `⚠ #${id}'s claude wasn't compacted`}${said}`);
	};

	const check = async () => {
		const waiting = core.state().threads.filter(t => t.afterCompact?.sentAt !== undefined && !telling.has(t.id));
		if (checking || !waiting.length) return;
		checking = true;
		try {
			const windows = await windowNames();
			for (const thread of waiting) {
				// Finished with meanwhile, so there's no next step to tell it about.
				if (thread.column === 'done' || thread.column === 'archived') {
					board.updateThread(thread.id, { afterCompact: undefined });
					continue;
				}
				const { prompt, sentAt } = thread.afterCompact!;
				const status = board.statuses()[thread.id];
				const use = thread.transcriptPath ? contextUse(thread.transcriptPath, { fresh: true }) : undefined;
				const compacted = compactedSince(use, sentAt!);
				// A turn since, or one going: it isn't compacting (any more).
				const takenUp = status === 'working' || status === 'waiting' || (!!use && !use.compacted && use.at > sentAt!);
				const closed = !windows.includes(threadWindowName(thread.id));
				if (!compacted && !takenUp && !closed && Date.now() - sentAt! < timeout) continue;
				telling.add(thread.id);
				void tell(thread, prompt, compacted)
					.catch(err => board.setMessage(`✗ Couldn't tell #${thread.id} its step was approved: ${errorMessage(err)}`))
					.finally(() => telling.delete(thread.id));
			}
		} catch {
			// tmux didn't answer: try again next time.
		} finally {
			checking = false;
		}
	};
	const timer = setInterval(() => void check(), every);
	return () => {
		stopped = true;
		clearInterval(timer);
	};
}
