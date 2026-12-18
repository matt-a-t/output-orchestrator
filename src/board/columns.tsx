// The board's columns of cards: scrolling each to fit, with a scroll bar, and finding what a click is on.

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Box, Text, measureElement, useWindowSize, type DOMElement } from 'ink';
import type { PrStatus } from '../prHost.js';
import { mouse, type MouseEvent } from '../mouse.js';
import { COLUMN_LABELS, type Column, type Thread } from '../state.js';
import { threadWindowName } from '../tmux.js';
import type { ClientBoard } from '../client/board.js';
import { isFolderRow } from '../boardRules.js';
import { Card, cardHeight, FolderLine, LIST_TOP, FOCUS_MIN, FOCUS_WEIGHT, MIN_COLUMN_WIDTH, rowGap, rowLinesOf, staleAge, type Row } from './card.js';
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

/**
 * Which rows of a column fit in `area` lines: from `from` (where it was scrolled to; the end if `atEnd` and it
 * wasn't), moved just far enough to keep `cursor`'s row in view. `lines` are each row's lines with the gap under
 * it, `gaps` that gap, which the last row shown doesn't need. The first row shown always shows, clipped if it
 * must. An area of 0 (not measured yet) shows them all.
 */
export function visibleRows(lines: readonly number[], gaps: readonly number[], area: number, from: number | undefined, cursor: number | undefined, atEnd: boolean): { start: number; end: number } {
	const count = lines.length;
	const endFrom = (start: number) => {
		let used = 0;
		let end = start;
		while (end < count && (end === start || used + lines[end]! - gaps[end]! <= area)) used += lines[end++]!;
		return end;
	};
	if (area === 0 || endFrom(0) === count) return { start: 0, end: count };
	// The furthest it scrolls: the first start that shows the last row.
	let last = count - 1;
	while (last > 0 && endFrom(last - 1) === count) last--;
	let start = from ?? (atEnd ? last : 0);
	if (cursor !== undefined) {
		start = Math.min(start, cursor);
		while (endFrom(start) <= cursor) start++;
	} else if (atEnd) start = last;
	start = Math.min(Math.max(0, start), last);
	return { start, end: endFrom(start) };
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
	// The columns shown (COLUMNS, with IDEAS and ARCHIVED while I and A show them), and each one's rows with the
	// filter applied: its threads, and in IDEAS the folders inside the one it shows first (see folderRows).
	shown: readonly Column[];
	columns: Row[][];
	// The IDEAS folder the IDEAS column shows ('' for the top), or undefined while it shows every idea (a search).
	ideasPath?: string;
	// ⏎ or a double-click on a folder in IDEAS.
	onOpenFolder?: (folder: string) => void;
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

export function Columns({ board, shown, columns, cursor, setCursor, active, unreviewed, merge, jobs, layout, onPick, ideasPath, onOpenFolder }: Props) {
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

	/** The slice of a column's rows that fits, keeping the cursor in view. Unless you're in it, Done shows the latest arrivals, which land at the bottom. */
	const visibleSlice = (column: Column, rows: Row[], cursorRow: number | undefined) => {
		const slice = visibleRows(rows.map(rowLinesOf), rows.map(rowGap), boardHeight === 0 ? 0 : cardArea, scrollOffsets[column], cursorRow, column === 'done');
		scrollOffsets[column] = slice.start;
		return slice;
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
		// Cards in Local are taller, and folders shorter, so count down through the rows shown.
		const rows = columns[col]!;
		let r = slice.start;
		for (; r < Math.min(slice.end, rows.length); r++) {
			top += rowLinesOf(rows[r]!);
			if (y < top) break;
		}
		const row = r < slice.end ? rows[r] : undefined;
		if (!row) return;
		setCursor({ col, row: r });
		if (isFolderRow(row)) return isDoubleClick(`folder:${row.folder}`) && onOpenFolder?.(row.folder);
		const thread = row;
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
				const rows = columns[c]!;
				const { start, end } = columnSlice(c);
				const colWidth = widths[i]!;
				const linesOf = (from: number, to: number) => rows.slice(from, to).reduce((n, row) => n + rowLinesOf(row), 0);
				// In IDEAS, the folder it shows, and every idea in it (in the folders inside it too).
				const folder = column === 'ideas' && ideasPath ? `/${ideasPath}` : '';
				const count = rows.reduce((n, row) => n + (isFolderRow(row) ? row.count : 1), 0);
				const flat = column === 'ideas' && ideasPath === undefined;
				return (
					<Box key={column} flexDirection="column" width={colWidth}>
						{/* The header and rule never give up lines to the cards; should the cards ever overrun, the bottom one is clipped. */}
						<Box paddingRight={1} flexShrink={0}>
							<Text bold color={c === cursor.col ? 'white' : 'gray'}>
								{/* Arrows on the outer columns say there are more beyond them (h/l go there). */}
								{i === 0 && firstColumn > 0 ? '‹ ' : ''}
								{COLUMN_LABELS[column]}
								{folder} ({count})
								{i === onScreen.length - 1 && c < shown.length - 1 ? ' ›' : ''}
							</Text>
						</Box>
						<Box flexShrink={0}>
							<Text dimColor>{'─'.repeat(colWidth - 1)}</Text>
						</Box>
						<Box overflow="hidden">
							<Box flexDirection="column" flexShrink={0} width={colWidth - 1}>
								{rows.slice(start, end).map((t, i) =>
									isFolderRow(t) ? (
										<FolderLine key={`folder:${t.folder}`} row={t} selected={c === cursor.col && start + i === cursor.row} last={start + i === end - 1} />
									) : (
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
											folder={flat ? t.folder : undefined}
										/>
									),
								)}
							</Box>
							{end - start < rows.length ? (
								<ScrollBar total={linesOf(0, rows.length)} first={linesOf(0, start)} shown={linesOf(start, end)} height={cardArea} />
							) : null}
						</Box>
					</Box>
				);
			})}
		</Box>
	);
}
