// The forms a command fills in over its request's channel (the server's `input`), drawn by the page: their text in
// and out is formText.ts's, the same as the terminal's forms read and write.

import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { answerReplyText, commitFormReply, prReplyText, readCommitFormText, readPrText, readQuizFormText, resultsReplyText, score, type QuizFormInput } from '../formText.js';
import type { Answers, Quiz } from '../quiz.js';
import type { FormKind } from '../tmux.js';
import type { Editing } from './app.js';

/** The forms the page can draw; the server's others are closed (answered null), which cancels what asked. */
export const FORMS: readonly FormKind[] = ['commit', 'quiz', 'pr'];

export function EditSheet({ editing }: { editing: Editing }) {
	switch (editing.form) {
		case 'commit':
			return <CommitSheet editing={editing} />;
		case 'pr':
			return <PrSheet editing={editing} />;
		case 'quiz': {
			const input = readQuizFormText(editing.text);
			// Not a quiz this page knows: closed, as q would.
			if (!input) return <Closed editing={editing} />;
			return input.mode === 'answer' ? <QuizSheet editing={editing} input={input} /> : <ResultsSheet editing={editing} input={input} />;
		}
		default:
			return <Closed editing={editing} />;
	}
}

/** A form the page can't draw: answered null (closed) once it's shown, so the command goes on without it. */
function Closed({ editing }: { editing: Editing }) {
	useEffect(() => editing.answer(null), [editing]);
	return null;
}

/** A sheet for a form: its title along the top, the form, and its buttons along the bottom. */
function FormSheet({ title, label, onSubmit, children }: { title: string; label: string; onSubmit: (e: Event) => void; children: ComponentChildren }) {
	return (
		<div class="sheet-back" role="dialog" aria-modal="true" aria-label={label}>
			<form class="sheet form" onSubmit={onSubmit}>
				<p class="sheet-title">{title.trim() || label}</p>
				{children}
			</form>
		</div>
	);
}

/** The commit form: the message claude drafted (or saved) to edit, and comments for claude, which it's told with the go-ahead. */
function CommitSheet({ editing }: { editing: Editing }) {
	const initial = readCommitFormText(editing.text);
	const [message, setMessage] = useState(initial.message);
	const [notes, setNotes] = useState('');
	const submit = (e: Event) => {
		e.preventDefault();
		if (message.trim()) editing.answer(commitFormReply({ message, notes }));
	};
	return (
		<FormSheet title={editing.title} label="Commit" onSubmit={submit}>
			<>
				{initial.note && <p class="note">{initial.note}</p>}
				<label for="commit-message">Commit message</label>
				<input id="commit-message" value={message} onInput={e => setMessage((e.target as HTMLInputElement).value)} autocomplete="off" />
				<label for="commit-notes">Comments for claude (optional)</label>
				<textarea id="commit-notes" rows={3} value={notes} onInput={e => setNotes((e.target as HTMLTextAreaElement).value)} />
				<div class="buttons">
					<button class="primary" type="submit" disabled={!message.trim()}>
						Commit
					</button>
					<button class="quiet" type="button" onClick={() => editing.answer(null)}>
						Cancel
					</button>
				</div>
			</>
		</FormSheet>
	);
}

/** The pop quiz: two questions to pick an answer for and one to answer in a sentence or two, or skip it. */
function QuizSheet({ editing, input }: { editing: Editing; input: Extract<QuizFormInput, { mode: 'answer' }> }) {
	const { quiz } = input;
	const [answers, setAnswers] = useState<Answers>(() => quiz.map(q => (q.kind === 'text' ? '' : null)));
	const set = (i: number, value: number | string | null) => setAnswers(a => a.map((x, j) => (j === i ? value : x)));
	const submit = (e: Event) => {
		e.preventDefault();
		editing.answer(answerReplyText({ answers }));
	};
	return (
		<FormSheet title={editing.title} label="Pop quiz" onSubmit={submit}>
			<>
				<h2 class="form-head">Pop quiz · {input.title}</h2>
				<p class="note">On the changes about to go up for review. Pass it, or open the PR anyway once you’ve seen the answers.</p>
				{quiz.map((q, i) => (
					<fieldset class="question-set">
						<legend>
							{i + 1}. {q.question}
						</legend>
						{q.kind === 'choice' ? (
							q.choices.map((choice, c) => (
								<label class="choice">
									<input type="radio" name={`q${i}`} checked={answers[i] === c} onChange={() => set(i, c)} />
									<span>{choice}</span>
								</label>
							))
						) : (
							<textarea rows={3} value={answers[i] as string} onInput={e => set(i, (e.target as HTMLTextAreaElement).value)} aria-label={q.question} />
						)}
					</fieldset>
				))}
				<div class="buttons">
					<button class="primary" type="submit">
						Submit
					</button>
					<button type="button" onClick={() => editing.answer(answerReplyText('skipped'))}>
						Skip the quiz
					</button>
					<button class="quiet" type="button" onClick={() => editing.answer(answerReplyText(null))}>
						Cancel
					</button>
				</div>
			</>
		</FormSheet>
	);
}

/** How the quiz went, and whether to go on to the PR's description (anyway, after a wrong answer). */
function ResultsSheet({ editing, input }: { editing: Editing; input: Extract<QuizFormInput, { mode: 'results' }> }) {
	const { quiz, answers, grades } = input;
	const passed = grades.every(g => g.correct);
	return (
		<FormSheet title={editing.title} label="Pop quiz results" onSubmit={e => (e.preventDefault(), editing.answer(resultsReplyText(true)))}>
			<>
				<h2 class={`form-head ${passed ? 'ok' : 'alert'}`}>
					{passed ? '✓' : '✗'} {score(grades)}
					{passed ? '' : ' — the PR opens only if you say so'}
				</h2>
				<QuizReview quiz={quiz} answers={answers} grades={grades} />
				<div class="buttons">
					<button class="primary" type="submit">
						{passed ? 'On to the PR' : 'Open it anyway'}
					</button>
					<button class="quiet" type="button" onClick={() => editing.answer(resultsReplyText(false))}>
						{passed ? 'Cancel the PR' : 'Don’t open it'}
					</button>
				</div>
			</>
		</FormSheet>
	);
}

/** Each question with your answer, the right one where you missed it (and always the written one's), and the grader's note. */
function QuizReview({ quiz, answers, grades }: { quiz: Quiz; answers: Answers; grades: { correct: boolean; note: string }[] }) {
	return (
		<ol class="quiz-review">
			{quiz.map((q, i) => {
				const grade = grades[i];
				const answer = answers[i];
				const yours = q.kind === 'choice' ? (typeof answer === 'number' ? q.choices[answer] : undefined) : typeof answer === 'string' && answer.trim() ? answer : undefined;
				const right = q.kind === 'choice' ? q.choices[q.answer] : q.answer;
				return (
					<li>
						<p>
							<span class={grade?.correct ? 'ok' : 'alert'}>{grade?.correct ? '✓' : '✗'}</span> {q.question}
						</p>
						<p class="sub">You: {yours ?? '(no answer)'}</p>
						{(q.kind === 'text' || !grade?.correct) && <p class="sub">Answer: {right}</p>}
						{grade?.note && <p class="note">{grade.note}</p>}
					</li>
				);
			})}
		</ol>
	);
}

/** The PR's title and description, as claude drafted them (or saved), to edit before it's pushed and opened. */
function PrSheet({ editing }: { editing: Editing }) {
	const initial = readPrText(editing.text);
	const [title, setTitle] = useState(initial.title);
	const [body, setBody] = useState(initial.body);
	const submit = (e: Event) => {
		e.preventDefault();
		if (title.trim()) editing.answer(prReplyText({ title, body }));
	};
	return (
		<FormSheet title={editing.title} label="Pull request" onSubmit={submit}>
			<>
				{initial.notes.map(note => (
					<p class="note">{note}</p>
				))}
				<label for="pr-title">Title</label>
				<input id="pr-title" value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} autocomplete="off" />
				<label for="pr-body">Description</label>
				<textarea id="pr-body" rows={14} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} />
				<div class="buttons">
					<button class="primary" type="submit" disabled={!title.trim()}>
						Push and open the PR
					</button>
					<button class="quiet" type="button" onClick={() => editing.answer(null)}>
						Cancel
					</button>
				</div>
			</>
		</FormSheet>
	);
}
