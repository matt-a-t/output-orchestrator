// What the commit and quiz forms (commitForm.tsx, quizForm.tsx) are opened with as editor commands, so the board's
// core can use them without loading Ink. Their text in and out is formText.ts's, re-exported here.

import { EDITOR } from './editor.js';
import { OO_COMMAND } from './status.js';
import type { FormKind } from './tmux.js';

export {
	answerReplyText,
	commitFormReply,
	commitFormText,
	parseAnswerReply,
	parseCommitForm,
	parseResultsReply,
	readCommitFormText,
	readQuizFormText,
	resultsReplyText,
	score,
	type AnswerReply,
	type CommitForm,
	type QuizFormInput,
} from './formText.js';

/**
 * The commit form as an editor command for progressPopup, which runs it as `$editor "$dir/edit.md"`: joined
 * unquoted since bash only word-splits it, which holds as long as oo's own path has no spaces.
 */
export const COMMIT_FORM = [...OO_COMMAND, 'commit-form'].join(' ');

/** The quiz form as an editor command for progressPopup (see COMMIT_FORM for why it's joined unquoted). */
export const QUIZ_FORM = [...OO_COMMAND, 'quiz-form'].join(' ');

/** The editor command a tmux ProgressPopup runs for each form. */
export const formEditor = (form: FormKind): string => ({ commit: COMMIT_FORM, pr: EDITOR, quiz: QUIZ_FORM })[form];
