// The text of the forms a command fills in over its request's channel (FormKind: commit, pr, quiz): what the
// server's `input` sends, and what the client's answer must be. The terminal's forms (commitForm.tsx, quizForm.tsx,
// $EDITOR for the PR) and the web page both read and write them through here, so it imports only types: the page's
// bundle takes it as it is.

import type { Answers, Grade, Quiz } from './quiz.js';

// The commit form: JSON { message, note, compact: { on, label } } in, { message, notes, compact } back.

/**
 * What the commit form edits: the commit message, comments for claude and whether to compact its conversation
 * before it goes on. An empty message means cancelled.
 */
export type CommitForm = { message: string; notes: string; compact: boolean };

/** The form's compact checkbox: whether it starts on, and what it says. */
export type CompactBox = { on: boolean; label: string };

/** What the commit form is opened on: the drafted message, a note shown under it and the compact checkbox (left out without one). */
export function commitFormText(message: string, { note, compact }: { note?: string; compact?: CompactBox } = {}): string {
	return JSON.stringify({ message, note, compact });
}

/** commitFormText read back, for a form to show: the message to start from, and the note and compact checkbox, if any. */
export function readCommitFormText(text: string): { message: string; note?: string; compact?: CompactBox } {
	try {
		const { message, note, compact } = JSON.parse(text) as { message?: unknown; note?: unknown; compact?: Partial<CompactBox> };
		return {
			message: typeof message === 'string' ? message : '',
			...(typeof note === 'string' && note && { note }),
			...(typeof compact?.label === 'string' && { compact: { on: compact.on === true, label: compact.label } }),
		};
	} catch {
		return { message: '' };
	}
}

/** The answer to the commit form: what was written (an empty message cancels). */
export const commitFormReply = (form: CommitForm): string => JSON.stringify({ message: form.message, notes: form.notes, compact: form.compact });

/**
 * Read back the commit form once submitted; null if it was cancelled or the message left empty. A client from
 * before the compact checkbox doesn't answer it, which leaves it off.
 */
export function parseCommitForm(text: string): CommitForm | null {
	try {
		const { message, notes, compact } = JSON.parse(text) as Partial<CommitForm>;
		return message?.trim() ? { message: message.trim(), notes: notes?.trim() ?? '', compact: compact === true } : null;
	} catch {
		return null;
	}
}

// The pop quiz: JSON QuizFormInput in; { answers } or { skipped: true } back from answering, { open } from the results.

/**
 * What the quiz form is opened on: the quiz to answer, or how it went, before the PR opens (results, which asks
 * whether to go on). The board's details screen shows it again afterwards (QuizReview).
 */
export type QuizFormInput = { mode: 'answer'; title: string; quiz: Quiz } | { mode: 'results'; title: string; quiz: Quiz; answers: Answers; grades: Grade[] };

/** What the answer form gives back: the answers, skipped, or null if it was cancelled. */
export type AnswerReply = { answers: Answers } | 'skipped' | null;

/** The quiz form's input, for a form to show; null if it isn't one. */
export function readQuizFormText(text: string): QuizFormInput | null {
	try {
		const input = JSON.parse(text) as Partial<QuizFormInput>;
		if (typeof input.title !== 'string' || !Array.isArray(input.quiz)) return null;
		if (input.mode === 'answer') return input as QuizFormInput;
		if (input.mode === 'results' && Array.isArray(input.answers) && Array.isArray(input.grades)) return input as QuizFormInput;
		return null;
	} catch {
		return null;
	}
}

/** The answer to the quiz's answer form: the answers, skipped, or cancelled (null). */
export const answerReplyText = (reply: AnswerReply): string =>
	JSON.stringify(reply === null ? { cancelled: true } : reply === 'skipped' ? { skipped: true } : { answers: reply.answers });

export function parseAnswerReply(text: string, quiz: Quiz): AnswerReply {
	try {
		const json = JSON.parse(text) as { answers?: unknown; skipped?: unknown };
		if (json.skipped === true) return 'skipped';
		const answers = json.answers;
		if (!Array.isArray(answers) || answers.length !== quiz.length) return null;
		const ok = quiz.every((q, i) => (q.kind === 'text' ? typeof answers[i] === 'string' : answers[i] === null || (Number.isInteger(answers[i]) && answers[i] >= 0 && answers[i] < q.choices.length)));
		return ok ? { answers: answers as Answers } : null;
	} catch {
		return null;
	}
}

/** The answer to the results form: go on to the PR (anyway, after a wrong answer), or not. */
export const resultsReplyText = (open: boolean): string => JSON.stringify({ open });

/** Whether the results form said to go on to the PR (open it anyway, if any answer was wrong); false if cancelled. */
export function parseResultsReply(text: string): boolean {
	try {
		return (JSON.parse(text) as { open?: unknown }).open === true;
	} catch {
		return false;
	}
}

export const score = (grades: Grade[]) => `${grades.filter(g => g.correct).length}/${grades.length}`;

// The PR: its title on the first line, its body after, and `# ` lines as notes for whoever's editing it.

export type PrDraft = { title: string; body: string };

// The notes prText always adds, which a form of its own doesn't need to show.
const PR_HELP = [/^Line 1: PR title\./, /^Leave the title empty to cancel\./];

/** The lines of `text` minus those starting with `# `, which are notes for whoever's editing it. */
export function uncommented(text: string): string[] {
	return text.split('\n').filter(l => !l.startsWith('# '));
}

/** The text to edit for a PR: its title (first line), its body (the rest), and `# ` notes such as `note`. */
export function prText(draft: PrDraft, branch: string, note?: string): string {
	return [
		draft.title,
		'',
		draft.body,
		'',
		...(note ? [`# ${note}`] : []),
		`# Line 1: PR title. Everything after: body. The branch ${branch} is pushed on save.`,
		'# Leave the title empty to cancel.',
		'',
	].join('\n');
}

/** prText read back, for a form to show: the draft, and its notes other than the usual help. */
export function readPrText(text: string): PrDraft & { notes: string[] } {
	const notes = text
		.split('\n')
		.filter(l => l.startsWith('# '))
		.map(l => l.slice(2))
		.filter(note => !PR_HELP.some(help => help.test(note)));
	return { ...(parsePr(text) ?? { title: '', body: '' }), notes };
}

/**
 * The answer to the PR form: the title and body as written (an empty title cancels). A body line starting with
 * `# ` would be taken for a note, so it's given a leading space, which Markdown ignores.
 */
export const prReplyText = (draft: PrDraft): string =>
	[draft.title.replace(/\n/g, ' '), '', draft.body.replace(/^# /gm, ' # ')].join('\n');

/** Read back prText once edited. Returns null if the title is left empty. */
export function parsePr(text: string): PrDraft | null {
	const lines = uncommented(text);
	const title = lines.shift()?.trim() ?? '';
	if (!title) return null;
	return { title, body: lines.join('\n').trim() };
}
