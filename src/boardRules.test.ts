import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderRows, folders, inFolder, isFolderRow, normalizeFolder, openFolder } from './boardRules.js';
import type { Thread } from './state.js';

const idea = (id: string, folder?: string, extra: Partial<Thread> = {}): Thread => ({
	id,
	title: `idea ${id}`,
	plan: '',
	project: 'p',
	column: 'ideas',
	createdAt: '',
	updatedAt: '',
	...(folder && { folder }),
	...extra,
});

test('normalizeFolder trims each segment and drops empty ones, undefined for nothing', () => {
	assert.equal(normalizeFolder(' web / auth/ '), 'web/auth');
	assert.equal(normalizeFolder('//web//'), 'web');
	assert.equal(normalizeFolder(' / '), undefined);
	assert.equal(normalizeFolder(''), undefined);
	assert.equal(normalizeFolder(undefined), undefined);
});

test('inFolder: the folder itself and ones inside it, not siblings sharing a prefix', () => {
	assert.ok(inFolder('web', 'web'));
	assert.ok(inFolder('web/auth', 'web'));
	assert.ok(!inFolder('webby', 'web'));
	assert.ok(!inFolder(undefined, 'web'));
	assert.ok(inFolder(undefined, ''));
});

test('folders lists the IDEAS folders in use with their parents, sorted, ignoring other columns', () => {
	const threads = [idea('1', 'web/auth/sso'), idea('2', 'cli'), idea('3'), idea('4', 'ops', { column: 'planned' })];
	assert.deepEqual(folders(threads), ['cli', 'web', 'web/auth', 'web/auth/sso']);
});

test('folderRows: subfolders by name with nested counts, then the ideas filed there by priority', () => {
	const threads = [
		idea('1', 'web/auth'),
		idea('2', 'web'),
		idea('3'),
		idea('4', 'cli'),
		idea('5', 'web/auth/sso'),
		idea('6', undefined, { priority: 'high' }),
		idea('7', 'web', { column: 'planned' }),
	];
	const top = folderRows(threads, '');
	assert.deepEqual(top.filter(isFolderRow), [
		{ folder: 'cli', name: 'cli', count: 1 },
		{ folder: 'web', name: 'web', count: 3 },
	]);
	assert.deepEqual(top.filter(r => !isFolderRow(r)).map(t => (t as Thread).id), ['6', '3']);
	assert.ok(isFolderRow(top[0]!) && isFolderRow(top[1]!), 'folders come first');
	const web = folderRows(threads, 'web');
	assert.deepEqual(web.map(r => (isFolderRow(r) ? r.folder : r.id)), ['web/auth', '2']);
	assert.deepEqual(web[0], { folder: 'web/auth', name: 'auth', count: 2 });
	assert.deepEqual(folderRows(threads, 'nowhere'), []);
});

test('openFolder falls back to the nearest folder still in use, else the top', () => {
	const threads = [idea('1', 'web/auth'), idea('2', 'cli')];
	assert.equal(openFolder(threads, 'web/auth'), 'web/auth');
	assert.equal(openFolder(threads, 'web/auth/gone'), 'web/auth');
	assert.equal(openFolder(threads, 'ops/x'), '');
	assert.equal(openFolder(threads, ''), '');
});
