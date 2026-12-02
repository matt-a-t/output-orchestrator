import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Box, renderToString } from 'ink';
import { fakeBoard, fixture } from '../testHelpers.js';
import { CARD_HEIGHT, LIST_TOP, MIN_COLUMN_WIDTH, rowLines } from './card.js';
import { columnWindow, Columns, newColumnsLayout } from './columns.js';

test('columns share the width when they all fit at the narrowest', () => {
	assert.deepEqual(columnWindow(6, 160, 3, 0), { first: 0, fits: 6, colWidth: 26 });
	assert.deepEqual(columnWindow(6, 6 * MIN_COLUMN_WIDTH, 5, 0), { first: 0, fits: 6, colWidth: MIN_COLUMN_WIDTH });
});

test("narrower, the columns shown slide just far enough to keep the cursor's in view", () => {
	// 120 columns fit five of six at MIN_COLUMN_WIDTH (22), 24 each.
	assert.deepEqual(columnWindow(6, 120, 0, 0), { first: 0, fits: 5, colWidth: 24 });
	assert.equal(columnWindow(6, 120, 4, 0).first, 0);
	assert.equal(columnWindow(6, 120, 5, 0).first, 1);
	// Back left: they stay put until the cursor passes the first shown.
	assert.equal(columnWindow(6, 120, 1, 1).first, 1);
	assert.equal(columnWindow(6, 120, 0, 1).first, 0);
	// Fewer columns after I or A hide one: never past the end.
	assert.equal(columnWindow(5, 120, 4, 3).first, 0);
	// However narrow, one is shown.
	assert.deepEqual(columnWindow(6, 10, 2, 0), { first: 2, fits: 1, colWidth: 10 });
});

test("a column that scrolls keeps its header and every shown card's lines, whatever height it gets", () => {
	const { state } = fixture(Array.from({ length: 10 }, (_, i) => ({ title: `title ${i + 1}`, plan: `plan ${i + 1}` })));
	const board = fakeBoard(state);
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
