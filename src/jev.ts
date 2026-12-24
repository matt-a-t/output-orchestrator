// Asking Jev, TypeSafe's hosted yes/no model (docs.typesafe.ai), whether a thread's next checkpoint still needs its
// claude's conversation, to set the commit form's compact checkbox. Only for projects with `jev` on: it sends the
// thread's plan and claude's last reply outside.

import { z } from 'zod';
import type { Todo } from './state.js';

const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
/** Pinned, since the same threshold can mean something else to another version: check NEEDS_CONVERSATION when changing it. */
export const JEV_MODEL = 'jev-1.16.0';
/** At this probability or more, the conversation is taken to be needed. */
export const NEEDS_CONVERSATION = 0.5;
/** The commit form waits for the answer, so it isn't given long. */
export const JEV_TIMEOUT = 1500;

// Characters, well inside Jev's 32k tokens a question; it also judges worse the more there is to read.
const MAX_PLAN = 20_000;
const MAX_REPLY = 6000;

const QUESTION = {
	type: 'noul',
	instructions: "Does the `next_checkpoint` depend on details in the conversation that the `plan`, `checkpoints` and `commit_message` don't record?",
	criteria: {
		true: "`claudes_last_reply` has findings, decisions or open questions that the next checkpoint needs and that the plan, checkpoints and commit message leave out",
		false: 'The next checkpoint can be done from the plan, the checkpoints and the committed code',
	},
};

const ReplySchema = z.object({ answers: z.object({ needs_conversation: z.object({ noul: z.number().min(0).max(1) }) }) });

/** What Jev judges from. `todos` have the approved step ticked off, and `next` is the one claude goes on to. */
export type JevInput = { plan: string; todos: Todo[]; next: number; commit?: string; reply?: string };

/** The probability (0–1) that the next checkpoint needs the conversation, or why there's no answer. Never throws. */
export async function askJev({ plan, todos, next, commit, reply }: JevInput, { timeout = JEV_TIMEOUT } = {}): Promise<number | { problem: string }> {
	const key = process.env.TYPESAFE_API_KEY?.trim();
	if (!key) return { problem: 'TYPESAFE_API_KEY not set' };
	const state = {
		plan: plan.slice(0, MAX_PLAN),
		checkpoints: todos.map(({ subject, status }) => ({ subject, status })),
		next_checkpoint: todos[next]!.subject,
		...(commit && { commit_message: commit }),
		// The end of it is where it sums up.
		...(reply && { claudes_last_reply: reply.slice(-MAX_REPLY) }),
	};
	try {
		const response = await fetch(JEV_URL, {
			method: 'POST',
			headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: JEV_MODEL, state, questions: { needs_conversation: QUESTION } }),
			// The plan goes to TypeSafe and nowhere it might point to.
			redirect: 'error',
			signal: AbortSignal.timeout(timeout),
		});
		if (!response.ok) return { problem: response.status === 401 ? 'TypeSafe refused the key' : `HTTP ${response.status}` };
		const parsed = ReplySchema.safeParse(await response.json());
		return parsed.success ? parsed.data.answers.needs_conversation.noul : { problem: 'unexpected answer' };
	} catch (err) {
		// Only the kind of failure: an error's own message could quote the request.
		return { problem: err instanceof Error && err.name === 'TimeoutError' ? 'took too long' : err instanceof SyntaxError ? 'unexpected answer' : "couldn't reach it" };
	}
}
