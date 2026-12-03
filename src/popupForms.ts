// What the commit and quiz forms (commitForm.tsx, quizForm.tsx) are opened on and give back, apart from
// the forms themselves, so the board's core can use them without loading Ink.

import type { Answers, Grade, Quiz } from './quiz.js';
import { EDITOR } from './editor.js';
import { OO_COMMAND } from './status.js';
import type { FormKind } from './tmux.js';

/**
 * The commit form as an editor command for progressPopup, which runs it as `$editor "$dir/edit.md"`: joined
 * unquoted since bash only word-splits it, which holds as long as oo's own path has no spaces.
 */
export const COMMIT_FORM = [...OO_COMMAND, 'commit-form'].join(' ');

/** What the commit form edits: the commit message and comments for claude. An empty message means cancelled. */
export type CommitForm = { message: string; notes: string };

/** What the commit form is opened on: the drafted message and a note shown under it. */
export function commitFormText(message: string, note?: string): string {
	return JSON.stringify({ message, note });
}

/** Read back the commit form once submitted; null if it was cancelled or the message left empty. */
export function parseCommitForm(text: string): CommitForm | null {
	try {
		const { message, notes } = JSON.parse(text) as Partial<CommitForm>;
		return message?.trim() ? { message: message.trim(), notes: notes?.trim() ?? '' } : null;
	} catch {
		return null;
	}
}

/** The quiz form as an editor command for progressPopup (see COMMIT_FORM for why it's joined unquoted). */
export const QUIZ_FORM = [...OO_COMMAND, 'quiz-form'].join(' ');

/**
 * What the quiz form is opened on: the quiz to answer, or how it went, before the PR opens (results, which asks
 * whether to go on). The board's details screen shows it again afterwards (QuizReview).
 */
export type QuizFormInput = { mode: 'answer'; title: string; quiz: Quiz } | { mode: 'results'; title: string; quiz: Quiz; answers: Answers; grades: Grade[] };

/** What the answer form gives back: the answers, skipped, or null if it was cancelled. */
export type AnswerReply = { answers: Answers } | 'skipped' | null;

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

/** Whether the results form said to go on to the PR (open it anyway, if any answer was wrong); false if cancelled. */
export function parseResultsReply(text: string): boolean {
	try {
		return (JSON.parse(text) as { open?: unknown }).open === true;
	} catch {
		return false;
	}
}

export const score = (grades: Grade[]) => `${grades.filter(g => g.correct).length}/${grades.length}`;

/** The editor command a tmux ProgressPopup runs for each form. */
export const formEditor = (form: FormKind): string => ({ commit: COMMIT_FORM, pr: EDITOR, quiz: QUIZ_FORM })[form];
