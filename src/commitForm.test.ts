import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Key } from 'ink';
import { commitFormText, parseCommitForm, readCommitFormText, type CompactBox } from './formText.js';
import { formKey, type FormState } from './commitForm.js';
import { writeCommit } from './review.js';
import type { Thread } from './state.js';
import type { ProgressPopup } from './tmux.js';

const key = (k: Partial<Key> = {}) => k as Key;
const start: FormState = { values: ['Fix', ''], field: 0, edit: null };

test('a field is typed into after i, and tab, ↑, ↓, j and k switch fields', () => {
	assert.deepEqual(formKey(start, 'e', key()), start);
	const editing = formKey(start, 'i', key()) as FormState;
	assert.deepEqual(formKey(editing, 'e', key()), { values: ['Fixe', ''], field: 0, edit: 4 });
	const switched = formKey(editing, '', key({ tab: true })) as FormState;
	assert.deepEqual(switched, { values: ['Fix', ''], field: 1, edit: null });
	assert.deepEqual(formKey(formKey(switched, 'i', key()) as FormState, 'x', key()), { values: ['Fix', 'x'], field: 1, edit: 1 });
	assert.equal((formKey(switched, 'k', key()) as FormState).field, 0);
	assert.equal((formKey(start, '', key({ downArrow: true })) as FormState).field, 1);
});

test('⏎ edits the field, then goes on to editing the notes, and a or shift-⏎ submits both', () => {
	const done = { done: { message: 'Fix', notes: 'also b', compact: false } };
	const values: FormState['values'] = ['Fix', 'also b'];
	assert.deepEqual(formKey({ values, field: 0, edit: null }, '', key({ return: true })), { values, field: 0, edit: 3 });
	assert.deepEqual(formKey({ values, field: 0, edit: 3 }, '', key({ return: true })), { values, field: 1, edit: 6 });
	assert.deepEqual(formKey({ values, field: 1, edit: 6 }, '', key({ return: true })), { values, field: 1, edit: null });
	assert.deepEqual(formKey({ values, field: 1, edit: null }, 'a', key()), done);
	assert.deepEqual(formKey({ values, field: 0, edit: 3 }, '', key({ return: true, shift: true })), done);
	// Typed while editing, a is just a letter.
	assert.deepEqual(formKey({ values, field: 0, edit: 3 }, 'a', key()), { values: ['Fixa', 'also b'], field: 0, edit: 4 });
});

test('the compact checkbox is a third field: space, i and ⏎ toggle it, and a submits it', () => {
	const on: FormState = { ...start, compact: true, field: 1 };
	const box = formKey(on, 'j', key()) as FormState;
	assert.deepEqual(box, { ...on, field: 2 });
	assert.deepEqual(formKey({ ...on, edit: 0 }, '', key({ return: true })), box);
	for (const [input, k] of [[' ', key()], ['i', key()], ['', key({ return: true })]] as const) {
		const off = formKey(box, input, k) as FormState;
		assert.deepEqual(off, { ...box, compact: false });
		assert.deepEqual(formKey(off, input, k), box);
	}
	assert.deepEqual(formKey(box, 'x', key()), box);
	assert.deepEqual(formKey(box, 'a', key()), { done: { message: 'Fix', notes: '', compact: true } });
	assert.deepEqual(formKey(box, 'q', key()), { done: null });
	assert.equal((formKey(box, 'j', key()) as FormState).field, 0);
	assert.equal((formKey({ ...on, field: 0 }, 'k', key()) as FormState).field, 2);
});

test('esc stops editing, and esc or q then cancels', () => {
	assert.deepEqual(formKey({ ...start, edit: 3 }, '', key({ escape: true })), start);
	assert.deepEqual(formKey(start, '', key({ escape: true })), { done: null });
	assert.deepEqual(formKey(start, 'q', key()), { done: null });
});

test('the form is read back trimmed, and an empty message is a cancel', () => {
	assert.deepEqual(JSON.parse(commitFormText('Fix', { note: 'a note' })), { message: 'Fix', note: 'a note' });
	assert.deepEqual(parseCommitForm(JSON.stringify({ message: ' Fix ', notes: ' b ' })), { message: 'Fix', notes: 'b', compact: false });
	assert.equal(parseCommitForm(JSON.stringify({ message: ' ', notes: 'b' })), null);
	assert.equal(parseCommitForm('not json'), null);
});

test("a commit draft claude saved opens the form at once, without claude writing one", async () => {
	let opened = '';
	const progress = {
		cancellable: () => assert.fail('claude was asked for a draft'),
		edit: async (text: string) => ((opened = text), JSON.stringify({ message: 'Add drafts', notes: 'looks good', compact: true })),
	} as unknown as ProgressPopup;
	const thread = { drafts: { commit: 'Add the drafts' } } as Thread;
	const compact = { on: true, label: 'compact first (180k tokens)' };
	assert.deepEqual(await writeCommit(progress, '/nowhere', thread, compact), { message: 'Add drafts', notes: 'looks good', compact: true });
	assert.deepEqual(readCommitFormText(opened), { message: 'Add the drafts', compact });
});

test('the form waits for a checkbox still being decided, saying so when nothing else is shown', async () => {
	const shown: string[] = [];
	const progress = {
		status: (text: string) => void shown.push(text),
		cancellable: async () => 'Drafted',
		accepted: () => false,
		edit: async (text: string) => (shown.push(readCommitFormText(text).compact!.label), JSON.stringify({ message: 'Add it', notes: '' })),
	} as unknown as ProgressPopup;
	const decided = Promise.resolve({ on: false, label: 'decided' });
	await writeCommit(progress, '/nowhere', { drafts: { commit: 'Add it' } } as Thread, decided);
	assert.deepEqual(shown.splice(0), ['asking Jev whether to compact', 'decided']);
	await writeCommit(progress, '/nowhere', {} as Thread, decided);
	assert.deepEqual(shown, ['decided']);
});

test('a while claude writes the message takes the compact checkbox as it starts', async () => {
	const progress = { cancellable: async () => 'Add it', accepted: () => true, edit: () => assert.fail('the form opened') } as unknown as ProgressPopup;
	const accept = (compact?: CompactBox) => writeCommit(progress, '/nowhere', {} as Thread, compact);
	assert.deepEqual(await accept({ on: true, label: 'compact first' }), { message: 'Add it', notes: '', compact: true });
	assert.deepEqual(await accept({ on: false, label: 'compact first' }), { message: 'Add it', notes: '', compact: false });
	assert.deepEqual(await accept(), { message: 'Add it', notes: '', compact: false });
});
