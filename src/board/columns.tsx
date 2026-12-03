// The board's columns of cards: scrolling each to fit, with a scroll bar, and finding what a click is on.

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Box, Text, measureElement, useWindowSize, type DOMElement } from 'ink';
import type { PrStatus } from '../prHost.js';
import { mouse, type MouseEvent } from '../mouse.js';
import { COLUMN_LABELS, type Column, type Thread } from '../state.js';
import { threadWindowName } from '../tmux.js';
import type { ClientBoard } from '../client/board.js';
import { Card, cardHeight, cardLines, LIST_TOP, FOCUS_MIN, FOCUS_WEIGHT, LOCAL_BORDER_LINES, MIN_COLUMN_WIDTH, staleAge, rowLines as rowLinesOf } from './card.js';
import { threadRunning } from '../commands.js';
import { containerName, portsText } from '../container.js';
import { blockers } from '../threads.js';
import { cacheLeft, contextUse, shortDuration } from '../transcripts.js';
import { resumeId, stalled } from './claude.js';
import { useDoubleClick } from './doubleClick.js';
import { jobProblem, type Job } from './jobs.js';
import { ScrollBar } from './scrollList.js';

type Cursor = { col: number; row: number };

// How often the cards' cache countdowns (42m) catch up with the clock.
const CLOCK_EVERY = 30_000;

/** The time now, updated every CLOCK_EVERY. */
function useClock(): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), CLOCK_EVERY);
		return () => clearInterval(timer);
	}, []);
	return now;
}

/** The card's context size and cache countdown; none for finished threads, which have nothing to resume for. */
function contextProps(t: Thread, now: number): { tokens: number | undefined; warmFor: string | undefined; compacted: boolean } {
	const use = t.column !== 'done' && t.column !== 'archived' && t.transcriptPath ? contextUse(t.transcriptPath) : undefined;
	if (!use) return { tokens: undefined, warmFor: undefined, compacted: false };
	const left = cacheLeft(use, now);
	return { tokens: use.tokens, warmFor: left > 0 ? shortDuration(left) : undefined, compacted: !!use.compacted };
}

/** What the columns keep while another screen covers them, so they come back as they were. */
export type ColumnsLayout = { height: number; scrollOffsets: Partial<Record<Column, number>>; firstColumn: number };
export const newColumnsLayout = (): ColumnsLayout => ({ height: 0, scrollOffsets: {}, firstColumn: 0 });

/**
 * Which of `count` columns fit in `width`, and how wide each is. The cursor's column is FOCUS_WEIGHT times as wide as
 * the others (at least FOCUS_MIN), which are at least MIN_COLUMN_WIDTH. When they don't all fit, the ones shown slide
 * along from `first` (where they were) just far enough to keep the cursor's column in. The widths add up to `width`.
 */
export function columnLayout(count: number, width: number, cursor: number, first: number): { first: number; widths: number[] } {
	const fits = Math.max(1, Math.min(count, 1 + Math.floor((width - FOCUS_MIN) / MIN_COLUMN_WIDTH)));
	let start = Math.max(0, Math.min(first, count - fits));
	if (cursor < start) start = cursor;
	else if (cursor >= start + fits) start = cursor - fits + 1;
	if (fits === 1) return { first: start, widths: [width] };
	const others = fits - 1;
	const focused = Math.min(Math.round((width * FOCUS_WEIGHT) / (FOCUS_WEIGHT + others)), width - others * MIN_COLUMN_WIDTH);
	const rest = width - focused;
	const focus = Math.max(0, Math.min(fits - 1, cursor - start));
	// The others split what's left, the first of them taking a column of text more each until it's used up.
	let other = 0;
	const widths = Array.from({ length: fits }, (_, i) =>
		i === focus ? focused : Math.floor(rest / others) + (other++ < rest % others ? 1 : 0),
	);
	return { first: start, widths };
}

/** Which of the columns `widths` describes `x` is in, or undefined past the last. */
export function columnAt(widths: readonly number[], x: number): number | undefined {
	let right = 0;
	for (let i = 0; i < widths.length; i++) {
		right += widths[i]!;
		if (x < right) return i;
	}
	return undefined;
}

type Props = {
	board: ClientBoard;
	// The columns shown (COLUMNS, with IDEAS and ARCHIVED while I and A show them), and each one's threads with the filter applied.
	shown: readonly Column[];
	columns: Thread[][];
	// Its row is within the column.
	cursor: Cursor;
	setCursor: (cursor: Cursor) => void;
	// Whether clicks and the wheel do anything (not while busy, or something's being asked).
	active: boolean;
	unreviewed: Set<string>;
	merge: Record<string, PrStatus>;
	// What threads are doing in the background, by id.
	jobs: ReadonlyMap<string, Job>;
	layout: RefObject<ColumnsLayout>;
	// While B is picking a blocker, a double-click picks the thread instead of opening it.
	onPick?: (thread: Thread) => void;
};

export function Columns({ board, shown, columns, cursor, setCursor, active, unreviewed, merge, jobs, layout, onPick }: Props) {
	const { columns: width } = useWindowSize();
	const { first: firstColumn, widths } = columnLayout(shown.length, width, cursor.col, layout.current.firstColumn);
	layout.current.firstColumn = firstColumn;
	const onScreen = shown.slice(firstColumn, firstColumn + widths.length);
	const now = useClock();

	// Lines the columns get, measured after layout (0 until then); taller columns scroll.
	const boardRef = useRef<DOMElement>(null);
	const [boardHeight, setBoardHeight] = useState(layout.current.height);
	const { scrollOffsets } = layout.current;
	useEffect(() => {
		if (!boardRef.current) return;
		const measured = measureElement(boardRef.current).height;
		layout.current.height = measured;
		if (measured !== boardHeight) setBoardHeight(measured);
	});

	// Lines for the cards, under the column's header and rule; a scroll bar beside them shows where a taller column is.
	const cardArea = Math.max(0, boardHeight - (LIST_TOP - 1));

	/** The slice of a column's threads that fits, keeping the cursor in view. */
	const visibleSlice = (column: Column, threads: Thread[], cursorRow: number | undefined) => {
		const count = threads.length;
		// Room for the borders of the cards in Local, whether or not they're scrolled into view.
		const lines = cardArea - LOCAL_BORDER_LINES * threads.filter(t => t.local).length;
		const rowLines = rowLinesOf(column);
		// The last card shown doesn't need room for the gap under it.
		const gap = rowLines - cardHeight(column);
		if (boardHeight === 0 || count * rowLines - gap <= lines) return { start: 0, end: count };
		const fits = Math.max(1, Math.floor((lines + gap) / rowLines));
		const last = count - fits;
		let start = scrollOffsets[column] ?? (column === 'done' ? last : 0);
		if (cursorRow !== undefined) start = Math.min(Math.max(start, cursorRow - fits + 1), cursorRow);
		// Unless you're in it, Done shows the latest arrivals, which land at the bottom.
		else if (column === 'done') start = last;
		start = Math.min(Math.max(0, start), last);
		scrollOffsets[column] = start;
		return { start, end: start + fits };
	};
	const columnSlice = (c: number) => visibleSlice(shown[c]!, columns[c]!, c === cursor.col ? cursor.row : undefined);

	const isDoubleClick = useDoubleClick();
	// The layout is a grid of known widths, so a press's cell says what it's on. The wheel stops at the ends rather than looping.
	const onMouse = ({ button, x, y }: MouseEvent) => {
		if (!active) return;
		board.setMessage('');
		const wheel = button === 'wheelDown' ? 1 : button === 'wheelUp' ? -1 : 0;
		if (wheel) return setCursor({ col: cursor.col, row: Math.max(0, Math.min(columns[cursor.col]!.length - 1, cursor.row + wheel)) });
		const at = columnAt(widths, x);
		if (button !== 'left' || y < 1 || at === undefined || at >= onScreen.length) return;
		const col = firstColumn + at;
		const slice = columnSlice(col);
		let top = LIST_TOP;
		// The column's header.
		if (y < top) return setCursor({ col, row: cursor.row });
		// Cards in Local are taller, so count down through the ones shown.
		const threads = columns[col]!;
		let r = slice.start;
		for (; r < Math.min(slice.end, threads.length); r++) {
			top += cardLines(threads[r]!);
			if (y < top) break;
		}
		const thread = r < slice.end ? threads[r] : undefined;
		if (!thread) return;
		setCursor({ col, row: r });
		if (!isDoubleClick(thread.id)) return;
		if (onPick) return onPick(thread);
		const busy = jobProblem(board, thread);
		if (busy) return board.setMessage(busy);
		void board.command({ op: 'open', thread: thread.id });
	};
	const onMouseRef = useRef(onMouse);
	onMouseRef.current = onMouse;
	useEffect(() => {
		const listener = (event: MouseEvent) => onMouseRef.current(event);
		mouse.on('press', listener);
		return () => void mouse.off('press', listener);
	}, []);

	return (
		<Box ref={boardRef} flexGrow={1} overflow="hidden">
			{onScreen.map((column, i) => {
				const c = firstColumn + i;
				const threads = columns[c]!;
				const { start, end } = columnSlice(c);
				const colWidth = widths[i]!;
				const linesOf = (from: number, to: number) => threads.slice(from, to).reduce((n, t) => n + cardLines(t), 0);
				return (
					<Box key={column} flexDirection="column" width={colWidth}>
						{/* The header and rule never give up lines to the cards; should the cards ever overrun, the bottom one is clipped. */}
						<Box paddingRight={1} flexShrink={0}>
							<Text bold color={c === cursor.col ? 'white' : 'gray'}>
								{/* Arrows on the outer columns say there are more beyond them (h/l go there). */}
								{i === 0 && firstColumn > 0 ? '‹ ' : ''}
								{COLUMN_LABELS[column]} ({threads.length})
								{i === onScreen.length - 1 && c < shown.length - 1 ? ' ›' : ''}
							</Text>
						</Box>
						<Box flexShrink={0}>
							<Text dimColor>{'─'.repeat(colWidth - 1)}</Text>
						</Box>
						<Box overflow="hidden">
							<Box flexDirection="column" flexShrink={0} width={colWidth - 1}>
								{threads.slice(start, end).map((t, i) => (
									<Card
										key={t.id}
										thread={t}
										selected={c === cursor.col && start + i === cursor.row}
										project={board.project(t.project)}
										live={board.liveWindows().has(threadWindowName(t.id))}
										status={board.statuses()[t.id]}
										resumable={!!resumeId(t)}
										stalled={stalled(board, t)}
										unreviewed={unreviewed.has(t.id)}
										merge={merge[t.id]}
										job={jobs.get(t.id)?.label}
										blockers={blockers(board.state(), t)}
										running={(p => !!p && threadRunning(board.runs(), p, t))(board.project(t.project))}
										ports={portsText(board.ports().get(containerName(t)))}
										{...contextProps(t, now)}
										age={cardHeight(t.column) > 1 ? staleAge(t.updatedAt, now) : undefined}
										last={start + i === end - 1}
									/>
								))}
							</Box>
							{end - start < threads.length ? (
								<ScrollBar total={linesOf(0, threads.length)} first={linesOf(0, start)} shown={linesOf(start, end)} height={cardArea} />
							) : null}
						</Box>
					</Box>
				);
			})}
		</Box>
	);
}
