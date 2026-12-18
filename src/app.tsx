import { useEffect, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { resultMessage } from './errors.js';
import { loop } from './input.js';
import { ProjectsView } from './projects.js';
import { SearchBox, useSearch } from './search.js';
import { BOARD_CAN, clientBoard, type ClientUi } from './client/board.js';
import { connectServer, type ServerConnection } from './server/client.js';
import { buildId } from './server/protocol.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { useCore } from './board/useCore.js';
import { runBinding } from './board/bindings.js';
import { Columns, newColumnsLayout } from './board/columns.js';
import { Details, type DetailTab } from './board/details.js';
import { Footer } from './board/footer.js';
import { ImportList, ImportProject } from './board/importPicker.js';
import { KeysView } from './board/keysView.js';
import { jobsWarning } from './board/jobs.js';
import { NewThread } from './board/newThread.js';
import { RunPicker } from './board/runPicker.js';
import { FolderPicker } from './board/folderPicker.js';
import type { Row } from './board/card.js';
import { folderRows, isFolderRow, openFolder } from './boardRules.js';
import { runTarget, type RunTarget } from './board/runs.js';
import { killRunSessions } from './commands.js';
import { COLUMNS, PRIORITIES, type Column, type Project, type Thread } from './state.js';
import { listOutsideThreads, type OutsideThread } from './transcripts.js';
import { byPriority, matchesSearch, priorityOf } from './threads.js';
import { closeOoWindows, ooWindows, threadWindowName } from './tmux.js';

/** A question waiting on y: `yes`, and `no` on n if it has one; any other key cancels. */
type Question = { text: string; yes: () => void; no?: () => void; cancel?: () => void };

const OLD_SERVER = '⚠ The oo server runs another build of oo — oo server restart starts this one';

// This board's build, as it started: a rebuild while it runs is a build it doesn't have.
const BUILD = buildId();

/** Whether the server runs the same build of oo as this board (see buildId). */
const sameBuild = (connection: ServerConnection) => !connection.hello || connection.hello.build === BUILD;

/** Connect to the server again once it's back, subscribed; null if `stopped` first. */
async function reconnect(stopped: () => boolean): Promise<ServerConnection | null> {
	while (!stopped()) {
		await sleep(1000);
		const next = await connectServer();
		if (!next) continue;
		try {
			await next.subscribe({ can: BOARD_CAN });
		} catch {
			continue;
		}
		if (!stopped()) return next;
		next.close();
	}
	return null;
}

/** What fills the space between the title and the footer: the columns, or a view in their place. */
type Screen =
	| { kind: 'board' }
	| { kind: 'projects' } // P
	| { kind: 'keys' } // ?
	| { kind: 'details'; threadId: string; tab: DetailTab } // e, t and z: the thread's details, on its fields, steps or quiz
	| { kind: 'importProject' } // N with no filter: which project to import from
	| { kind: 'import'; project: string; threads: OutsideThread[] }; // N, the threads to import

/** A form over the bottom of the board, below the columns. */
type Overlay = { kind: 'newThread'; project: Project } | { kind: 'run'; target: RunTarget } | { kind: 'folder'; thread: Thread } | null;

const BOARD: Screen = { kind: 'board' };

export function App({ connection: first }: { connection: ServerConnection }) {
	// The server's connection: replaced by a new one when the server comes back after stopping (oo server restart).
	const [connection, setConnection] = useState(first);
	const { exit } = useApp();
	const { columns: width, rows: height } = useWindowSize();
	const { state, unreviewed, merge, jobs } = useCore(connection);
	const [cursor, setCursor] = useState({ col: 0, row: 0 });
	const [filter, setFilter] = useState<string | null>(null);
	const filterRef = useRef(filter);
	filterRef.current = filter;
	// Narrows the board along with the project filter; the highlighted thread stays highlighted while it still matches.
	const search = useSearch(query =>
		setCursor(selected && matchesSearch(selected, query) ? positionOf(selected, filter, query) : { col: cursor.col, row: 0 }),
	);
	const searchRef = useRef(search.query);
	searchRef.current = search.query;
	// I shows an IDEAS column before Planned, and A an ARCHIVED one after Done; the search covers them too.
	const [showIdeas, setShowIdeas] = useState(false);
	const [showArchived, setShowArchived] = useState(false);
	const shownColumns: readonly Column[] = [...(showIdeas ? ['ideas' as const] : []), ...COLUMNS, ...(showArchived ? ['archived' as const] : [])];
	const shownColumnsRef = useRef(shownColumns);
	shownColumnsRef.current = shownColumns;
	// The folder IDEAS shows ('' for the top, see folderRows); ⏎ on a folder opens it, esc goes back up.
	const [ideasPath, setIdeasPath] = useState('');
	const ideasPathRef = useRef(ideasPath);
	ideasPathRef.current = ideasPath;
	const [message, setMessage] = useState('');
	const [busy, setBusy] = useState<string | null>(null);
	const [screen, setScreen] = useState<Screen>(BOARD);
	const toBoard = () => setScreen(BOARD);
	// The new-thread form (n) or the project's commands to run (r).
	const [overlay, setOverlay] = useState<Overlay>(null);
	const closeOverlay = () => setOverlay(null);
	const detailsThread = screen.kind === 'details' ? state.threads.find(t => t.id === screen.threadId) : undefined;
	// The screen as shown: the board again if the thread whose details were open has gone.
	const shown: Screen = screen.kind === 'details' && !detailsThread ? BOARD : screen;
	// Every view but the keys screen takes its own keys, as do the overlays.
	const ownKeys = (shown.kind !== 'board' && shown.kind !== 'keys') || !!overlay;
	// Views that take the whole window, footer and all.
	const fullScreen = shown.kind === 'projects' || shown.kind === 'keys' || shown.kind === 'details';
	// The columns' measured height and scroll positions, kept while another screen covers them.
	const columnsLayout = useRef(newColumnsLayout());
	// The thread B is picking a blocker for, while the cursor moves to the one it waits on.
	const [picking, setPicking] = useState<string | null>(null);
	// An action waiting on y, and maybe another on n (any other key cancels); its question is shown as the message.
	const [confirm, setConfirm] = useState<Question | null>(null);
	// The question up, and those asked while it was (a command's comes from the server, maybe late), to ask after it.
	const questions = useRef<Question[]>([]);
	// J/K and ! act on the board as the last reply left it, so a press while one is on its way is dropped.
	const reordering = useRef(false);
	const showQuestion = (question: Question | undefined) => {
		setConfirm(question ?? null);
		// A question with an n answer says what y and n do itself.
		if (question) setMessage(question.no ? question.text : `${question.text} y to confirm`);
	};
	const ask = (text: string, yes: () => void, no?: () => void, cancel?: () => void) => {
		questions.current.push({ text, yes, no, cancel });
		if (questions.current.length === 1) showQuestion(questions.current[0]);
	};

	const visible = (t: Thread, f = filter, q = search.query, columns = shownColumns) =>
		columns.includes(t.column) && (!f || t.project === f) && matchesSearch(t, q);
	/**
	 * What a column shows: its threads, by priority. IDEAS shows the folders in the one it's in (the nearest still
	 * in use, see openFolder), then the ideas filed there; a search shows every idea that matches, whatever its folder.
	 */
	const rowsOf = (column: Column, f = filter, q = search.query, path = ideasPath, threads = state.threads, columns = shownColumns): Row[] => {
		const shown = threads.filter(t => t.column === column && visible(t, f, q, columns));
		return column === 'ideas' && !q ? folderRows(shown, openFolder(shown, path)) : byPriority(shown);
	};
	// The IDEAS folder shown: the one asked for, or the nearest one above it still in use; undefined while a search flattens it.
	const shownIdeasPath = search.query ? undefined : openFolder(state.threads.filter(t => t.column === 'ideas' && visible(t)), ideasPath);

	const colRows = rowsOf(shownColumns[cursor.col]!);
	const row = Math.min(cursor.row, Math.max(0, colRows.length - 1));
	const current = colRows[row];
	// The thread under the cursor: none on a folder.
	const selected: Thread | undefined = current && !isFolderRow(current) ? current : undefined;

	/** Into a folder in IDEAS (⏎ or a double-click on it), or back out ('' for the top), the cursor on its first row. */
	const goToFolder = (folder: string) => {
		setIdeasPath(folder);
		setCursor({ col: shownColumns.indexOf('ideas'), row: 0 });
	};

	const reorder = (thread: Thread, delta: number) => {
		const neighbour = colRows[row + delta];
		// Only with a thread: folders stay at the top of IDEAS.
		if (!neighbour || isFolderRow(neighbour)) return;
		if (reordering.current) return;
		reordering.current = true;
		void board
			.command({ op: 'swap', thread: thread.id, neighbour: neighbour.id, delta: delta < 0 ? -1 : 1 })
			.then(reply => {
				if (reply.ok && !reply.message) setCursor({ col: cursor.col, row: row + delta });
			})
			.finally(() => (reordering.current = false));
	};

	/** !: the next priority (normal, high, low), keeping the cursor on the thread as it moves up or down the column. */
	const cyclePriority = (thread: Thread) => {
		if (reordering.current) return;
		reordering.current = true;
		const priority = PRIORITIES[(PRIORITIES.indexOf(priorityOf(thread)) + 2) % PRIORITIES.length]!;
		void board
			.request({ op: 'priority', thread: thread.id, priority })
			.then(reply => {
				if (!reply.ok) return setMessage(resultMessage(reply));
				const column = rowsOf(thread.column, filterRef.current, searchRef.current, ideasPathRef.current, board.state().threads, shownColumnsRef.current);
				setCursor({ col: cursor.col, row: Math.max(0, column.findIndex(r => !isFolderRow(r) && r.id === thread.id)) });
				setMessage(`#${thread.id} is ${priority} priority`);
			})
			.finally(() => (reordering.current = false));
	};

	/** Stop the oo server, which closes its window, then quit. */
	const stopServerAndQuit = async () => {
		await connection.request({ op: 'shutdown' }, { timeoutMs: 10_000 });
		exit();
	};

	/**
	 * Q: quit, stopping the oo server, and close every thread and hook window and stop every run (r), warning about
	 * claudes still working in them and what the server is still doing.
	 */
	const quitClosingWindows = async () => {
		const windows = await ooWindows();
		const runs = board.runs().size;
		if (windows.length === 0 && runs === 0) return ask(`Stop the oo server and quit?${jobsWarning(board.jobs())}`, () => void run(stopServerAndQuit, 'stopping the server'));
		const working = board.state().threads
			.filter(t => board.statuses()[t.id] === 'working' && windows.includes(threadWindowName(t.id)))
			.map(t => `#${t.id}`);
		const warning = (working.length ? ` ⚠ ${working.join(', ')} ${working.length === 1 ? 'is' : 'are'} still working` : '') + jobsWarning(board.jobs());
		const count = [
			windows.length ? `${windows.length} window${windows.length === 1 ? '' : 's'}` : '',
			runs ? `${runs} run${runs === 1 ? '' : 's'}` : '',
		]
			.filter(Boolean)
			.join(' and ');
		ask(`Close ${count}, stop the oo server and quit?${warning}`, () =>
			void run(async () => {
				await closeOoWindows();
				await killRunSessions();
				await stopServerAndQuit();
			}, 'closing windows'),
		);
	};

	// What the board's actions show, here: built afresh each render, but reading the latest of everything through refs.
	const ui: ClientUi = {
		setMessage,
		setBusy,
		ask,
		shown: () => connection.snapshot().state.threads.filter(t => visible(t, filterRef.current, searchRef.current, shownColumnsRef.current)),
		shownColumns: () => shownColumnsRef.current,
		openDetails: (thread, tab) => setScreen({ kind: 'details', threadId: thread.id, tab }),
		pickFolder: thread => setOverlay({ kind: 'folder', thread }),
		showAtEnd: column => {
			const threads = connection.snapshot().state.threads;
			const shownThreads = threads.filter(t => t.column === column && visible(t, filterRef.current, searchRef.current, shownColumnsRef.current));
			// Shelved in IDEAS, the thread is the last there (setColumn puts it at the end): show it in its folder.
			const last = column === 'ideas' && !searchRef.current ? shownThreads.at(-1) : undefined;
			if (last) ideasPathRef.current = last.folder ?? '';
			if (last) setIdeasPath(ideasPathRef.current);
			const rows = rowsOf(column, filterRef.current, searchRef.current, ideasPathRef.current, threads, shownColumnsRef.current);
			const at = last ? rows.findIndex(r => !isFolderRow(r) && r.id === last.id) : -1;
			setCursor({ col: shownColumnsRef.current.indexOf(column), row: at === -1 ? rows.length : at });
		},
	};
	const board = clientBoard(connection, ui);
	const { run } = board;
	// What the server says lands on the message line. When it stops, the board waits for it to come back.
	useEffect(() => {
		let gone = false;
		if (!sameBuild(connection)) setMessage(OLD_SERVER);
		const unsay = connection.onSay(setMessage);
		const unclose = connection.onClose(() => {
			setMessage('✗ The oo server stopped — waiting for it to come back (oo server restart starts it)');
			void reconnect(() => gone).then(next => {
				if (!next) return;
				setConnection(next);
				setMessage(sameBuild(next) ? 'Back in touch with the oo server' : OLD_SERVER);
			});
		});
		return () => {
			gone = true;
			unclose();
			unsay();
		};
	}, [connection]);

	/** Open the new-thread form on the filtered or highlighted project. */
	const newThread = () => {
		const project = board.project(filter ?? selected?.project ?? '') ?? state.projects[0]!;
		setOverlay({ kind: 'newThread', project });
	};

	/** Import from the filtered project, asking which one when there's no filter (and more than one). */
	const startImport = () => {
		const filtered = filter ? board.project(filter) : state.projects.length === 1 ? state.projects[0] : undefined;
		if (filtered) return openPicker(filtered);
		setScreen({ kind: 'importProject' });
	};

	const openPicker = (project: Project) =>
		run(async () => {
			const threads = await listOutsideThreads(project.path);
			if (threads.length === 0) return setMessage(`No claude threads to import in ${project.path}`);
			setScreen({ kind: 'import', project: project.name, threads });
		}, 'looking for threads');

	/** Where the thread is shown with `f` as the filter and `q` as the search: its column, and its row there. */
	const positionOf = (thread: Thread, f: string | null, q = search.query, path = ideasPath) => {
		const col = shownColumns.indexOf(thread.column);
		return { col, row: rowsOf(thread.column, f, q, path).indexOf(thread) };
	};

	/** Jump to the column/row a thread is shown at, clearing the filter and search if they hide it. */
	const showThread = (thread: Thread) => {
		if (!shownColumns.includes(thread.column)) return false;
		const shown = filter && filter !== thread.project ? null : filter;
		const query = matchesSearch(thread, search.query) ? search.query : '';
		// An idea is shown in its folder.
		const path = thread.column === 'ideas' ? (thread.folder ?? '') : ideasPath;
		setFilter(shown);
		search.set(query);
		setIdeasPath(path);
		setCursor(positionOf(thread, shown, query, path));
		return true;
	};

	/**
	 * ⏎ while picking: `target` blocks `thread` (its branch building on target's, if it can), or stops
	 * blocking it if it already did; `thread` itself clears them all. The same rules as `oo thread block`.
	 */
	const pickBlocker = (thread: Thread, target: Thread) => {
		setPicking(null);
		showThread(thread);
		const request =
			target.id === thread.id
				? ({ op: 'unblock', thread: thread.id } as const)
				: ({ op: thread.blockedBy?.includes(target.id) ? 'unblock' : 'block', thread: thread.id, blocker: target.id } as const);
		void run(async () => {
			setMessage(resultMessage(await board.request(request)));
		}, 'blocking');
	};
	const pickingThread = picking ? state.threads.find(t => t.id === picking) : undefined;

	useInput((input, key) => {
		// The form, the import and todo lists and the import project picker take their own keys.
		if (busy || ownKeys) return;
		setMessage('');
		if (shown.kind === 'keys') {
			if (input === '?' || input === 'q' || key.escape) toBoard();
			return;
		}
		if (confirm) {
			questions.current.shift();
			if (input === 'y') confirm.yes();
			else if (input === 'n' && confirm.no) confirm.no();
			else {
				confirm.cancel?.();
				setMessage('Cancelled');
			}
			return showQuestion(questions.current[0]);
		}
		if (picking) {
			// Only moving, ⏎ and esc while picking.
			if (key.escape || !pickingThread) {
				setPicking(null);
				if (pickingThread) showThread(pickingThread);
				return setMessage('Cancelled');
			}
			if (key.return && current && isFolderRow(current)) return goToFolder(current.folder);
			if (key.return) return selected && pickBlocker(pickingThread, selected);
			if (!/^[hjkl]$/.test(input) && !key.leftArrow && !key.rightArrow && !key.upArrow && !key.downArrow) return;
		}
		if (search.key(input, key)) return;
		// The oo server, and with it every thread's claude and the board's background work, runs on.
		if (input === 'q') return ask('Quit? (the oo server runs on)', exit);
		if (input === 'Q') return void run(quitClosingWindows, 'listing windows');
		// esc in an IDEAS folder goes up a level, the cursor on the folder it came out of.
		if (key.escape && shownColumns[cursor.col] === 'ideas' && shownIdeasPath) {
			const up = shownIdeasPath.split('/').slice(0, -1).join('/');
			setIdeasPath(up);
			const rows = rowsOf('ideas', filter, search.query, up);
			return setCursor({ col: cursor.col, row: Math.max(0, rows.findIndex(r => isFolderRow(r) && r.folder === shownIdeasPath)) });
		}
		// esc drops the search, then the project filter.
		if (key.escape && (search.query || filter)) {
			const f = search.query ? filter : null;
			search.set('');
			setFilter(f);
			// Stay on the same thread now that the rest of its column is back.
			if (selected) setCursor(positionOf(selected, f, ''));
			return;
		}
		if (input === '/') return search.open();
		if (input === 'h' || key.leftArrow) return setCursor({ col: loop(cursor.col, -1, shownColumns.length), row });
		if (input === 'l' || key.rightArrow) return setCursor({ col: loop(cursor.col, 1, shownColumns.length), row });
		if (input === 'j' || key.downArrow) return setCursor({ col: cursor.col, row: loop(row, 1, colRows.length) });
		if (input === 'k' || key.upArrow) return setCursor({ col: cursor.col, row: loop(row, -1, colRows.length) });
		if (key.return && current && isFolderRow(current)) return goToFolder(current.folder);
		if (input === 'n') return newThread();
		if (input === 'P') return setScreen({ kind: 'projects' });
		if (input === '?') return setScreen({ kind: 'keys' });
		if (input === 'A') {
			setShowArchived(!showArchived);
			// Out of the ARCHIVED column as it goes, into Done.
			if (showArchived && shownColumns[cursor.col] === 'archived') setCursor({ col: cursor.col - 1, row: 0 });
			return;
		}
		if (input === 'I') {
			setShowIdeas(!showIdeas);
			// The columns shift by one, so stay on the same one (or out of IDEAS, into Planned).
			if (!showIdeas) return setCursor({ col: cursor.col + 1, row });
			return setCursor(cursor.col === 0 ? { col: 0, row: 0 } : { col: cursor.col - 1, row });
		}
		if (input === 'N') return startImport();
		if (input === 'r') {
			const project = board.project(selected?.project ?? filter ?? '') ?? (state.projects.length === 1 ? state.projects[0] : undefined);
			if (!project) return setMessage('⚠ Run whose commands? Highlight a thread, or p to filter to a project');
			return setOverlay({ kind: 'run', target: runTarget(board, project, selected) });
		}
		if (input === 'p') {
			const names = [null, ...state.projects.map(p => p.name)];
			setFilter(names[(names.indexOf(filter) + 1) % names.length]!);
			return setCursor({ col: cursor.col, row: 0 });
		}
		if (runBinding(board, input, key, selected)) return;
		if (!selected) return;
		if (input === 'K') return reorder(selected, -1);
		if (input === 'J') return reorder(selected, 1);
		if (input === 'B') {
			if (selected.column === 'done' || selected.column === 'archived') return setMessage(`⚠ #${selected.id} is finished, so nothing blocks it`);
			return setPicking(selected.id);
		}
		if (input === '!') return cyclePriority(selected);
	});

	/** The columns, or the view open in their place. Grows to fill the window, which keeps the footer at the bottom. */
	const renderScreen = () => {
		switch (shown.kind) {
			case 'projects':
				return <ProjectsView board={board} state={state} onClose={toBoard} />;
			case 'details':
				return (
					<Details
						key={shown.threadId}
						board={board}
						state={state}
						thread={detailsThread!}
						tab={shown.tab}
						setTab={tab => setScreen({ ...shown, tab })}
						merge={merge[shown.threadId]}
						active={!busy}
						onClose={closing => {
							toBoard();
							setMessage(closing);
						}}
					/>
				);
			case 'keys':
				return <KeysView active={!busy} />;
			case 'importProject':
				return <ImportProject board={board} active={!busy} onPick={openPicker} onClose={toBoard} />;
			case 'import':
				return <ImportList board={board} project={shown.project} threads={shown.threads} active={!busy} onClose={toBoard} onShow={showThread} />;
			case 'board':
				return (
					<Columns
						board={board}
						shown={shownColumns}
						columns={shownColumns.map(column => rowsOf(column))}
						ideasPath={shownIdeasPath}
						onOpenFolder={goToFolder}
						cursor={{ col: cursor.col, row }}
						setCursor={setCursor}
						active={!busy && !overlay && !confirm && !search.typing}
						unreviewed={unreviewed}
						merge={merge}
						jobs={jobs}
						layout={columnsLayout}
						onPick={pickingThread ? target => pickBlocker(pickingThread, target) : undefined}
					/>
				);
		}
	};

	return (
		<Box flexDirection="column" height={height}>
			<Box justifyContent="space-between" width={width}>
				<Text bold>
					output-orchestrator
					{busy ? <Text color="cyan"> ● busy</Text> : jobs.size ? <Text color="cyan"> ● {jobs.size} in background</Text> : null}
				</Text>
				<Text dimColor>
					filter: {filter ?? 'all'}
					{search.query ? ` · /${search.query}` : ''}
					{showIdeas ? ' · +ideas' : ''}
					{showArchived ? ' · +archived' : ''}
				</Text>
			</Box>
			{/* Grows to fill the window, which keeps the info below at the bottom. */}
			{renderScreen()}
			<Footer
				busy={busy}
				message={
					pickingThread
						? `Blocked by? Move to the thread #${pickingThread.id} waits on, ⏎ picks (again unpicks, on #${pickingThread.id} clears), esc cancels`
						: message
				}
				confirming={!!confirm}
				width={width}
				hidden={fullScreen}
			>
				{overlay?.kind === 'run' ? <RunPicker board={board} target={overlay.target} active={!busy} onClose={closeOverlay} /> : null}
				{overlay?.kind === 'folder' ? (
					<FolderPicker
						board={board}
						thread={overlay.thread}
						initial={overlay.thread.folder ?? (overlay.thread.column === 'planned' ? (shownIdeasPath ?? '') : '')}
						active={!busy}
						onClose={closeOverlay}
					/>
				) : null}
				<SearchBox search={search} />
				{overlay?.kind === 'newThread' ? (
					<NewThread board={board} project={overlay.project} active={!busy} onClose={closeOverlay} />
				) : null}
			</Footer>
		</Box>
	);
}
