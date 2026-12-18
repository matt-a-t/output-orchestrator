import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeBoard, fixture } from '../testHelpers.js';
import { moveColumn, shelveThread } from './moves.js';

// Threads in a project without worktrees, so shelving them has none to remove.
const shelving = () => {
	const { state } = fixture([{}, { folder: 'old' }, { folder: 'old' }]);
	state.projects[0]!.worktrees = false;
	const board = fakeBoard(state);
	const thread = (id: string) => board.state().threads.find(t => t.id === id)!;
	return { board, thread };
};

test('shelving files the thread in the folder given, normalized, and says where', async () => {
	const { board, thread } = shelving();
	await shelveThread(board, thread('1'), ' web / auth ');
	assert.equal(thread('1').column, 'ideas');
	assert.equal(thread('1').folder, 'web/auth');
	assert.equal(board.messages.at(-1), 'Moved #1 to IDEAS/web/auth (I shows it)');
});

test('shelving with no folder given keeps the one it has, and with none takes it out', async () => {
	const { board, thread } = shelving();
	await shelveThread(board, thread('2'));
	assert.equal(thread('2').folder, 'old');
	assert.equal(board.messages.at(-1), 'Moved #2 to IDEAS/old (I shows it)');
	await moveColumn(board, thread('3'), -1, '');
	assert.equal(thread('3').column, 'ideas');
	assert.equal(thread('3').folder, undefined);
	assert.equal(board.messages.at(-1), 'Moved #3 to IDEAS (I shows it)');
});
