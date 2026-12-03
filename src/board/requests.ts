import { errorMessage, resultMessage } from '../errors.js';
import { RequestReader, respond, type Request, type Response } from '../requests.js';
import { draftPr, withTicket } from '../prHost.js';
import { applyRequest, forwardsPorts, moveProblem } from '../threads.js';
import type { BoardCore } from '../core/core.js';
import type { Board, Outcome } from './board.js';
import { jobProblem } from './jobs.js';
import { enterLocal, leaveLocal, localJob, localProblem } from './local.js';
import { messageRequest } from './messages.js';
import { openPr } from './pr.js';

/** Like t, except that it waits for the thread's claude instead of refusing: it's often the one asking. */
async function localRequest(board: Board, { id, thread: threadId, local }: Extract<Request, { op: 'local' }>): Promise<Response> {
	const thread = board.state().threads.find(t => t.id === threadId);
	if (!thread) return { id, ok: false, message: `No thread #${threadId}` };
	const answer = (outcome: Outcome): Response => ({ id, ...outcome, thread: thread.id });
	const entering = local === 'toggle' ? !thread.local : local;
	if (entering === !!thread.local) return answer({ ok: true, message: `#${thread.id} is already ${entering ? 'in' : 'out of'} Local` });
	const problem = jobProblem(board, thread) ?? (await localProblem(board, thread, entering));
	if (problem) return answer({ ok: false, message: problem });
	// Nothing moves under a container's claude (its Local forwards ports), so it doesn't wait for one.
	if (!thread.cwd && !forwardsPorts(board.project(thread.project), thread) && board.statuses()[thread.id] === 'working') {
		board.pendingLocal.set(thread.id, entering);
		const where = entering ? 'goes into Local' : 'comes out of Local, back to its worktree,';
		return answer({ ok: true, message: `#${thread.id} ${where} when its claude's turn ends` });
	}
	// In the background, like o: later requests wait for it, but the board's keys don't.
	let outcome: Outcome = { ok: false, message: `#${thread.id} didn't move` };
	await board.startJob(thread, localJob(board, thread, entering), async () => {
		try {
			outcome = await (entering ? enterLocal : leaveLocal)(board, thread);
		} catch (err) {
			outcome = { ok: false, message: `✗ ${errorMessage(err)}` };
		}
	});
	return answer(outcome);
}

/** Like moving to PR on the board, except the description is given (or claude's draft, unedited) and there's no popup. */
async function prRequest(board: Board, { id, thread: threadId, title, body, quiz, asWritten }: Extract<Request, { op: 'pr' }>): Promise<Response> {
	const state = board.state();
	const thread = state.threads.find(t => t.id === threadId);
	if (!thread) return { id, ok: false, message: `No thread #${threadId}` };
	// Kept whether or not the PR opens, so z can show how it went.
	if (quiz) board.updateThread(thread.id, { quiz });
	const answer = (outcome: Outcome): Response => ({ id, ...outcome, thread: thread.id });
	const problem = moveProblem(state, thread, 'pr');
	if (problem) return answer({ ok: false, message: problem });
	try {
		return answer(
			await openPr(board, thread, {
				status: text => board.setBusy(text),
				describe: async (cwd, thread, base) => {
					// The board's own PR form gave the ticket's prefix and link to edit already.
					if (asWritten && body !== undefined) return { title: title ?? thread.title, body };
					const saved = board.state().threads.find(t => t.id === thread.id)?.drafts?.pr;
					const draft =
						body !== undefined
							? { title: title ?? thread.title, body }
							: await Promise.resolve(saved ?? draftPr(cwd, thread, base)).then(
									written => written && { ...written, ...(title !== undefined && { title }) },
								);
					return withTicket(draft ?? { title: title ?? thread.title, body: thread.plan }, thread.ticket);
				},
				close: async () => {},
			}),
		);
	} finally {
		board.setBusy(null);
	}
}

/**
 * How the core applies `oo thread …` requests, from the socket or requests.jsonl: one at a time, in the order
 * they came, each saying how it went on the clients' message line.
 */
export function requestQueue(core: Pick<BoardCore, 'board'>): (request: Request) => Promise<Response> {
	let queue = Promise.resolve();
	return request => {
		const handled = queue.then(async () => {
			const { board } = core;
			const answer =
				request.op === 'local'
					? localRequest(board, request)
					: request.op === 'pr'
						? prRequest(board, request)
						: request.op === 'send'
							? messageRequest(board, request)
							: applyRequest(board.store, request);
			const response = await answer.catch((err): Response => ({ id: request.id, ok: false, message: errorMessage(err) }));
			board.setMessage(resultMessage(response).replace(/^([✗⚠] )?/, '$1oo thread: ').replaceAll('\n', ' · '));
			await board.refreshWindows().catch(() => {});
			return response;
		});
		queue = handled.then(() => {});
		return handled;
	};
}

/** Apply the requests `oo thread` appends to requests.jsonl (see requests.ts), until the returned function is called. */
export function startRequests(core: BoardCore): () => void {
	const reader = new RequestReader(core.dir);
	const poll = () => {
		for (const request of reader.read()) void core.request(request).then(response => respond(response, core.dir));
	};
	poll();
	// A timer, not watchFile: watchFile takes its first stat later, so a request written in between was never seen.
	const timer = setInterval(poll, 500);
	return () => clearInterval(timer);
}
