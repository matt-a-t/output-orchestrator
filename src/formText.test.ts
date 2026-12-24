import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
	answerReplyText,
	commitFormReply,
	commitFormText,
	parseAnswerReply,
	parseCommitForm,
	parsePr,
	parseResultsReply,
	prReplyText,
	prText,
	readCommitFormText,
	readPrText,
	readQuizFormText,
	resultsReplyText,
	type QuizFormInput,
} from './formText.js';
import type { Quiz } from './quiz.js';

const QUIZ: Quiz = [
	{ kind: 'choice', question: 'What?', choices: ['a', 'b', 'c'], answer: 1, why: 'b it is' },
	{ kind: 'choice', question: 'Which?', choices: ['x', 'y'], answer: 0, why: 'x it is' },
	{ kind: 'text', question: 'Why?', answer: 'Because.' },
];

test('the page can take it as it is: it imports only types', () => {
	const source = readFileSync(new URL('./formText.ts', import.meta.url), 'utf8');
	const imports = source.split('\n').filter(line => /^import\b/.test(line));
	assert.ok(imports.length > 0);
	for (const line of imports) assert.match(line, /^import type /, line);
});

test('the commit form: read what the server sends, and answer it as the server reads it', () => {
	assert.deepEqual(readCommitFormText(commitFormText('Add it', { note: "claude couldn't" })), { message: 'Add it', note: "claude couldn't" });
	assert.deepEqual(readCommitFormText(commitFormText('Add it')), { message: 'Add it' });
	assert.deepEqual(readCommitFormText('not json'), { message: '' });
	assert.deepEqual(parseCommitForm(commitFormReply({ message: ' Add it ', notes: ' well done ', compact: true })), { message: 'Add it', notes: 'well done', compact: true });
	const compact = { on: true, label: 'compact first (180k tokens)' };
	assert.deepEqual(readCommitFormText(commitFormText('Add it', { compact })), { message: 'Add it', compact });
	// A client from before the checkbox answers without it.
	assert.deepEqual(parseCommitForm(JSON.stringify({ message: 'Add it', notes: '' })), { message: 'Add it', notes: '', compact: false });
	// An empty message cancels.
	assert.equal(parseCommitForm(commitFormReply({ message: '  ', notes: 'x', compact: true })), null);
});

test('the quiz: read its answer and results forms, and answer each as the server reads it', () => {
	const answer: QuizFormInput = { mode: 'answer', title: '#1 t', quiz: QUIZ };
	assert.deepEqual(readQuizFormText(JSON.stringify(answer)), answer);
	const results: QuizFormInput = { mode: 'results', title: '#1 t', quiz: QUIZ, answers: [1, 0, 'b'], grades: [] };
	assert.deepEqual(readQuizFormText(JSON.stringify(results)), results);
	assert.equal(readQuizFormText('{"mode":"other","title":"t","quiz":[]}'), null);
	assert.equal(readQuizFormText('nope'), null);

	assert.deepEqual(parseAnswerReply(answerReplyText({ answers: [1, null, 'because'] }), QUIZ), { answers: [1, null, 'because'] });
	assert.equal(parseAnswerReply(answerReplyText('skipped'), QUIZ), 'skipped');
	assert.equal(parseAnswerReply(answerReplyText(null), QUIZ), null);
	// A choice out of range isn't an answer.
	assert.equal(parseAnswerReply(answerReplyText({ answers: [3, 0, ''] }), QUIZ), null);

	assert.equal(parseResultsReply(resultsReplyText(true)), true);
	assert.equal(parseResultsReply(resultsReplyText(false)), false);
});

test('the PR: read the draft and its note, and answer as the server reads it', () => {
	const text = prText({ title: 'AV-1: Add it', body: 'It adds it.\n\n## Why\nBecause.' }, 'oo/add', "claude couldn't write the PR description; this is from the thread.");
	assert.deepEqual(readPrText(text), {
		title: 'AV-1: Add it',
		body: 'It adds it.\n\n## Why\nBecause.',
		notes: ["claude couldn't write the PR description; this is from the thread."],
	});
	assert.deepEqual(readPrText(prText({ title: 't', body: 'b' }, 'oo/add')).notes, []);

	const draft = { title: 'Add it', body: 'Body\n# A heading, not a note\nmore' };
	const back = parsePr(prReplyText(draft))!;
	assert.equal(back.title, 'Add it');
	assert.match(back.body, /A heading, not a note/);
	assert.match(back.body, /^Body\n/);
	// An empty title cancels; a title can't run onto the body.
	assert.equal(parsePr(prReplyText({ title: ' ', body: 'b' })), null);
	assert.deepEqual(parsePr(prReplyText({ title: 'one\ntwo', body: 'b' })), { title: 'one two', body: 'b' });
});
