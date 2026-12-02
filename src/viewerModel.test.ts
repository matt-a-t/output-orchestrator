import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	clampScroll,
	contextLabel,
	diffWidth,
	fileLabel,
	findMatches,
	fitTabs,
	hunkRows,
	leftForMatch,
	lineGutter,
	linesWidth,
	maxLeft,
	nextMatch,
	nextRow,
	plainLines,
	sliceRow,
	splitPatch,
	stepContext,
} from './viewerModel.js';

const DIFF = `diff --git a/src/greet.ts b/src/greet.ts
index 3b18e51..a9c2f4d 100644
--- a/src/greet.ts
+++ b/src/greet.ts
@@ -1,3 +1,3 @@
 export function greet(who: string): string {
-	return 'Hello, ' + who;
+	return \`Hello, \${who}!\`;
--- not a header, a removed line
 }
diff --git a/old name.ts b/new name.ts
similarity index 90%
rename from old name.ts
rename to new name.ts
diff --git a/added.ts b/added.ts
new file mode 100644
index 0000000..c40b9e3
--- /dev/null
+++ b/added.ts
@@ -0,0 +1,2 @@
+one
+two
diff --git a/gone.png b/gone.png
deleted file mode 100644
index 7d1e2a0..0000000
Binary files a/gone.png and /dev/null differ
`;

test('splits a diff into its files, counting what each adds and removes', () => {
	const files = splitPatch(DIFF);
	assert.deepEqual(
		files.map(({ text: _, ...f }) => f),
		[
			{ path: 'src/greet.ts', oldPath: 'src/greet.ts', status: 'modified', binary: false, added: 1, removed: 2 },
			{ path: 'new name.ts', oldPath: 'old name.ts', status: 'renamed', binary: false, added: 0, removed: 0 },
			{ path: 'added.ts', oldPath: 'added.ts', status: 'added', binary: false, added: 2, removed: 0 },
			{ path: 'gone.png', oldPath: 'gone.png', status: 'deleted', binary: true, added: 0, removed: 0 },
		],
	);
	assert.ok(files[0]!.text.startsWith('diff --git a/src/greet.ts'));
	assert.ok(files[0]!.text.endsWith(' }\n'));
	assert.equal(files.map(f => f.text).join(''), DIFF);
	assert.equal(fileLabel(files[1]!), 'old name.ts → new name.ts');
	assert.deepEqual(splitPatch(''), []);
});

test('unquotes paths git quoted', () => {
	const [file] = splitPatch('diff --git "a/tab\\there" "b/tab\\there"\n--- "a/tab\\there"\n+++ "b/tab\\there"\t\n@@ -1 +1 @@\n-a\n+b\n');
	assert.equal(file!.path, 'tab\there');
	assert.equal(file!.oldPath, 'tab\there');
});

test('steps context up and down, ending at the whole file', () => {
	assert.equal(stepContext(3, 1), 10);
	assert.equal(stepContext(10, -1), 3);
	assert.equal(stepContext(3, -1), 3);
	assert.equal(stepContext(25, 1), 99_999);
	assert.equal(stepContext(99_999, 1), 99_999);
	assert.equal(stepContext(7, 1), 25);
	assert.equal(contextLabel(10), '10 lines of context');
	assert.equal(contextLabel(99_999), 'whole file');
});

test("finds delta's hunk labels under its colours", () => {
	const plain = plainLines(['\x1b[1mΔ src/greet.ts\x1b[0m', '\x1b[2m• 1: export function\x1b[0m', 'code', '• 12: other']);
	assert.deepEqual(hunkRows(plain), [1, 3]);
	assert.equal(nextRow([1, 3], 0, 1), 1);
	assert.equal(nextRow([1, 3], 1, 1), 3);
	assert.equal(nextRow([1, 3], 3, 1), undefined);
	assert.equal(nextRow([1, 3], 3, -1), 1);
	assert.equal(nextRow([1, 3], 1, -1), undefined);
});

test('searches every file, moving between matches and wrapping around', () => {
	const matches = findMatches([['Hello there', 'nothing'], [], ['say hello', 'HELLO']], 'hello');
	assert.deepEqual(matches, [
		{ file: 0, row: 0, column: 0 },
		{ file: 2, row: 0, column: 4 },
		{ file: 2, row: 1, column: 0 },
	]);
	assert.deepEqual(nextMatch(matches, 0, 0, 1), matches[1]);
	assert.deepEqual(nextMatch(matches, 1, 5, 1), matches[1]);
	assert.deepEqual(nextMatch(matches, 2, 1, 1), matches[0]);
	assert.deepEqual(nextMatch(matches, 0, 0, -1), matches[2]);
	assert.deepEqual(nextMatch(matches, 2, 0, -1), matches[0]);
	assert.deepEqual(findMatches([['日本 hello']], 'hello'), [{ file: 0, row: 0, column: 5 }]);
	assert.equal(nextMatch([], 0, 0, 1), undefined);
	assert.deepEqual(findMatches([['a']], ''), []);
});

test('keeps the scroll within the text', () => {
	assert.equal(clampScroll(-3, 100, 20), 0);
	assert.equal(clampScroll(50, 100, 20), 50);
	assert.equal(clampScroll(95, 100, 20), 80);
	assert.equal(clampScroll(5, 10, 20), 0);
});

test('shortens tab labels to fit, the path from its start first', () => {
	assert.deepEqual(fitTabs(['Claude', '3 files changed', '1/3 src/a.ts'], 80), ['Claude', '3 files changed', '1/3 src/a.ts']);
	// 10 + 19 + 4 = 33 columns besides the last label, which gets 7.
	assert.deepEqual(fitTabs(['Claude', '3 files changed', '1/3 src/deep/path.ts'], 40), ['Claude', '3 files changed', '…ath.ts']);
	const tight = fitTabs(['Claude', '3 files changed', '1/3 src/deep/path.ts'], 20);
	assert.ok(tight.reduce((n, l) => n + l.length + 4, 0) <= 20, tight.join('|'));
});

test('diffWidth fits the widest line, header lines too, with tabs and wide characters counted', () => {
	assert.equal(diffWidth('diff --git a/x b/x\n+a\n'), 'diff --git a/x b/x'.length + 16);
	assert.equal(diffWidth('+\tx\n'), 1 + 8 + 1 + 16);
	assert.equal(diffWidth('+日本\n'), 5 + 16);
});

test('linesWidth is the widest line without its padding', () => {
	assert.equal(linesWidth(['ab   ', 'abc', '日本']), 4);
});

// delta's output with line numbers: a hunk header, then a removed, an added and a context line.
const NUMBERED = ['• 1: │', '  2 ⋮    │-old', '    ⋮  2 │+new', ' 10 ⋮ 10 │ same'];

test('lineGutter finds delta\'s line-number gutter, and none on headers or without line numbers', () => {
	assert.deepEqual(NUMBERED.map(lineGutter), [0, 10, 10, 10]);
	assert.equal(lineGutter(' same as before'), 0);
});

test('maxLeft scrolls a wide file to its end and a narrow one not at all', () => {
	assert.equal(maxLeft(120, 80), 40);
	assert.equal(maxLeft(60, 80), 0);
});

const RED = '\x1b[31m';
const RESET = '\x1b[0m';

test('sliceRow leaves a line alone until it scrolls', () => {
	assert.equal(sliceRow(`${RED}abcdef${RESET}`, 0, 3), `${RED}abcdef${RESET}`);
});

test('sliceRow scrolls a line without a gutter whole, keeping its colour on both sides of the cut', () => {
	assert.equal(plainLines([sliceRow(`ab${RED}cdef${RESET}gh`, 3, 4)])[0], 'defg');
	assert.ok(sliceRow(`ab${RED}cdef${RESET}gh`, 3, 4).startsWith(RED));
	assert.ok(sliceRow(`${RED}abcdef${RESET}`, 1, 3).endsWith('\x1b[39m'));
});

test('sliceRow pins the gutter and scrolls the rest', () => {
	assert.equal(sliceRow('  1 ⋮  1 │abcdefgh', 2, 14, 10), '  1 ⋮  1 │cdef');
});

test('sliceRow keeps a line\'s background filling the row once scrolled past its end', () => {
	const fill = '\x1b[42m\x1b[0K\x1b[0m';
	assert.equal(sliceRow(`  1 ⋮  1 │ab${fill}`, 5, 20, 10), `  1 ⋮  1 │${fill}`);
});

test('sliceRow keeps an OSC 8 link in the gutter', () => {
	const link = (text: string) => `\x1b]8;;file:///x.ts\x1b\\${text}\x1b]8;;\x1b\\`;
	const sliced = sliceRow(`  1 ⋮${link('  1 ')}│abcdef`, 2, 13, 10);
	assert.ok(sliced.includes(link('  1 ')), JSON.stringify(sliced));
	assert.equal(plainLines([sliced])[0], '  1 ⋮  1 │cde');
});

test('leftForMatch leaves a match in view alone and scrolls to one that isn\'t, past the gutter', () => {
	// A 10-column gutter in an 80-column window shows 70 columns of code.
	assert.equal(leftForMatch(20, 5, 10, 0, 80), 0);
	assert.equal(leftForMatch(200, 5, 10, 0, 80), 182);
	assert.equal(leftForMatch(78, 5, 10, 0, 80), 60);
	assert.equal(leftForMatch(15, 5, 10, 100, 80), 0);
	assert.equal(leftForMatch(120, 5, 0, 100, 80), 100);
	assert.equal(leftForMatch(3, 1, 10, 100, 80), 100);
});
