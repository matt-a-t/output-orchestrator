import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Box, renderToString } from 'ink';
import { fakeClientBoard, fixture } from '../testHelpers.js';
import { CARD_HEIGHT, FOCUS_MIN, LIST_TOP, MIN_COLUMN_WIDTH, rowLines } from './card.js';
import { columnAt, columnLayout, Columns, newColumnsLayout, visibleRows } from './columns.js';
import { folderRows } from '../boardRules.js';

const sum = (widths: number[]) => widths.reduce((a, b) => a + b, 0);

test("the cursor's column is the wide one, and the widths fill the terminal", () => {
	for (const width of [60, 100, 120, 133, 160, 200, 251]) {
		for (let cursor = 0; cursor < 6; cursor++) {
			const { first, widths } = columnLayout(6, width, cursor, 0);
			const at = `${width} wide, cursor on ${cursor}`;
			assert.equal(sum(widths), width, at);
			assert.ok(widths.every(w => w >= MIN_COLUMN_WIDTH), `${at}: ${widths}`);
			const focus = widths[cursor - first]!;
			assert.ok(focus >= FOCUS_MIN, at);
			assert.ok(widths.every((w, i) => i === cursor - first || w < focus), `${at}: ${widths}`);
		}
	}
	// The others share what's left, the first of them taking any column of text over.
	assert.deepEqual(columnLayout(6, 160, 2, 0), { first: 0, widths: [22, 22, 50, 22, 22, 22] });
	assert.deepEqual(columnLayout(6, 200, 0, 0), { first: 0, widths: [67, 27, 27, 27, 26, 26] });
});

test("narrower, one fewer fits, and the columns shown slide just far enough to keep the cursor's in view", () => {
	// 120 fit four of six: 54 for the cursor's and 22 for each of the rest.
	assert.deepEqual(columnLayout(6, 120, 0, 0), { first: 0, widths: [54, 22, 22, 22] });
	assert.equal(columnLayout(6, 120, 3, 0).first, 0);
	assert.deepEqual(columnLayout(6, 120, 4, 0), { first: 1, widths: [22, 22, 22, 54] });
	assert.equal(columnLayout(6, 120, 5, 1).first, 2);
	// Back left: they stay put until the cursor passes the first shown.
	assert.equal(columnLayout(6, 120, 2, 2).first, 2);
	assert.equal(columnLayout(6, 120, 1, 2).first, 1);
	// Fewer columns after I or A hide one: never past the end.
	assert.equal(columnLayout(5, 120, 4, 3).first, 1);
	// However narrow, one is shown, as wide as the terminal.
	assert.deepEqual(columnLayout(6, 10, 2, 0), { first: 2, widths: [10] });
	assert.deepEqual(columnLayout(6, FOCUS_MIN + MIN_COLUMN_WIDTH - 1, 2, 0), { first: 2, widths: [FOCUS_MIN + MIN_COLUMN_WIDTH - 1] });
});

test('a click finds its column by the widths', () => {
	const widths = [22, 54, 22];
	assert.equal(columnAt(widths, 0), 0);
	assert.equal(columnAt(widths, 21), 0);
	assert.equal(columnAt(widths, 22), 1);
	assert.equal(columnAt(widths, 75), 1);
	assert.equal(columnAt(widths, 76), 2);
	assert.equal(columnAt(widths, 98), undefined);
});

test("a column that scrolls keeps its header and every shown card's lines, whatever height it gets", () => {
	const { state } = fixture(Array.from({ length: 10 }, (_, i) => ({ title: `title ${i + 1}`, plan: `plan ${i + 1}` })));
	const board = fakeClientBoard(state);
	// Every remainder of the cards' lines over a card and its gap, 29 (4 mod 5) being the one that squeezed.
	for (let cardArea = 25; cardArea < 25 + rowLines('planned'); cardArea++) {
		const height = cardArea + LIST_TOP - 1;
		const layout = { current: { ...newColumnsLayout(), height } };
		const out = renderToString(
			<Box flexDirection="column" height={height}>
				<Columns
					board={board}
					shown={['planned']}
					columns={[state.threads]}
					cursor={{ col: 0, row: 0 }}
					setCursor={() => {}}
					active={false}
					unreviewed={new Set()}
					merge={{}}
					jobs={new Map()}
					layout={layout}
				/>
			</Box>,
			// useWindowSize gives 80 columns outside a terminal.
			{ columns: 80 },
		);
		const lines = out.split('\n');
		assert.match(lines[0]!, /PLANNED \(10\)/, `header at ${cardArea}`);
		// As many cards as fit with a gap between each, none under the last.
		const shown = Math.floor((cardArea + 1) / rowLines('planned'));
		for (let n = 1; n <= shown; n++) {
			const top = LIST_TOP - 1 + (n - 1) * rowLines('planned');
			assert.match(lines[top]!, new RegExp(`#${n}\\b`), `card ${n}'s first line at ${cardArea}`);
			assert.match(lines[top + 1]!, new RegExp(`title ${n}\\b`), `card ${n}'s title at ${cardArea}`);
			assert.match(lines[top + 2]!, new RegExp(`plan ${n}\\b`), `card ${n}'s plan at ${cardArea}`);
			// Beside the scroll bar.
			assert.doesNotMatch(lines[top + CARD_HEIGHT] ?? '', /\w/, `the gap under card ${n} at ${cardArea}`);
		}
		assert.doesNotMatch(out, new RegExp(`#${shown + 1}\\b`));
	}
});

test("a title cut short in another column shows in full in the cursor's", () => {
	const title = 'a title cut short in a narrow column';
	const { state } = fixture([
		{ title, column: 'planned' },
		{ title, column: 'active' },
	]);
	const board = fakeClientBoard(state);
	const render = (col: number) =>
		renderToString(
			<Box flexDirection="column" height={20}>
				<Columns
					board={board}
					shown={['planned', 'active']}
					columns={[[state.threads[0]!], [state.threads[1]!]]}
					cursor={{ col, row: 0 }}
					setCursor={() => {}}
					active={false}
					unreviewed={new Set()}
					merge={{}}
					jobs={new Map()}
					layout={{ current: newColumnsLayout() }}
				/>
			</Box>,
			// useWindowSize gives 80 columns outside a terminal.
			{ columns: 80 },
		);
	// Two columns in 80: 57 for the cursor's and 23 for the other.
	const [wide, narrow] = columnLayout(2, 80, 0, 0).widths;
	assert.deepEqual([wide, narrow], [57, 23]);
	for (const col of [0, 1]) {
		const line = render(col).split('\n').find(l => l.includes('a title cut'))!;
		const at = line.indexOf(title);
		assert.notEqual(at, -1, `the full title with the cursor on ${col}: ${line}`);
		assert.equal(line.indexOf(title, at + 1), -1, `only once with the cursor on ${col}: ${line}`);
		// Past the first column's width when that's the narrow one.
		assert.equal(at >= (col === 0 ? wide! : narrow!), col === 1, `in the cursor's column (${col}): ${line}`);
	}
});

test('visibleRows fits rows of any height, keeps the cursor in view and scrolls Done to its end', () => {
	// Cards of five lines with a gap of one, and a folder of two.
	const lines = [2, 2, 5, 5, 5, 5];
	const gaps = [1, 1, 1, 1, 1, 1];
	assert.deepEqual(visibleRows(lines, gaps, 0, undefined, 0, false), { start: 0, end: 6 }, 'unmeasured: all');
	assert.deepEqual(visibleRows(lines, gaps, 23, undefined, 0, false), { start: 0, end: 6 }, 'all fit without the last gap');
	assert.deepEqual(visibleRows(lines, gaps, 13, undefined, 0, false), { start: 0, end: 4 });
	assert.deepEqual(visibleRows(lines, gaps, 13, 0, 5, false), { start: 4, end: 6 }, 'just far enough for the cursor');
	assert.deepEqual(visibleRows(lines, gaps, 13, 3, 1, false), { start: 1, end: 4 }, 'back up to it');
	assert.deepEqual(visibleRows(lines, gaps, 13, undefined, undefined, true), { start: 4, end: 6 }, 'the end');
	assert.deepEqual(visibleRows(lines, gaps, 3, undefined, 2, false), { start: 2, end: 3 }, 'one too tall still shows');
});

test('IDEAS shows its folders as one line each, and its path and every idea in its header', () => {
	const { state } = fixture([
		{ column: 'ideas', folder: 'web/auth', title: 'login' },
		{ column: 'ideas', folder: 'web/api', title: 'rate limits' },
		{ column: 'ideas', folder: 'web', title: 'favicon' },
	]);
	const board = fakeClientBoard(state);
	const out = renderToString(
		<Box flexDirection="column" height={20}>
			<Columns
				board={board}
				shown={['ideas']}
				columns={[folderRows(state.threads, 'web')]}
				ideasPath="web"
				cursor={{ col: 0, row: 0 }}
				setCursor={() => {}}
				active={false}
				unreviewed={new Set()}
				merge={{}}
				jobs={new Map()}
				layout={{ current: newColumnsLayout() }}
			/>
		</Box>,
		{ columns: 80 },
	);
	const lines = out.split('\n');
	assert.match(lines[0]!, /IDEAS\/web \(3\)/);
	assert.match(lines[LIST_TOP - 1]!, /▸ api \(1\)/);
	assert.match(lines[LIST_TOP + 1]!, /▸ auth \(1\)/);
	assert.match(lines[LIST_TOP + 3]!, /#3\b/);
	assert.match(lines[LIST_TOP + 4]!, /favicon/);
});
