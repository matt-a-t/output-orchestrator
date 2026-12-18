import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderChoices } from './folderPicker.js';

const all = ['cli', 'web', 'web/auth'];

test('with nothing typed, the picker offers none and every folder', () => {
	assert.deepEqual(folderChoices(all, ' '), [{ folder: '' }, { folder: 'cli' }, { folder: 'web' }, { folder: 'web/auth' }]);
});

test('typing offers it as a new folder, normalized, then the folders containing it', () => {
	assert.deepEqual(folderChoices(all, 'We / '), [{ folder: 'We', fresh: true }, { folder: 'web' }, { folder: 'web/auth' }]);
	assert.deepEqual(folderChoices(all, 'web/auth/sso'), [{ folder: 'web/auth/sso', fresh: true }]);
});

test("a folder typed that's in use isn't offered as new", () => {
	assert.deepEqual(folderChoices(all, 'web '), [{ folder: 'web' }, { folder: 'web/auth' }]);
});
