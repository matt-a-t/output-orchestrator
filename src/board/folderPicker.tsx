// H on a Planned or IDEAS thread: which IDEAS folder to file it in, picked from the ones in use or typed anew.

import { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { folders, normalizeFolder } from '../boardRules.js';
import type { ClientBoard } from '../client/board.js';
import { resultMessage } from '../errors.js';
import { FieldText } from '../fieldText.js';
import { editAt, loop } from '../input.js';
import type { Thread } from '../state.js';

/** A choice in the picker: a folder path, '' for none. `fresh` is one typed that no idea is filed in yet. */
export type FolderChoice = { folder: string; fresh?: boolean };

// The most choices listed at once; the list scrolls past it.
const SHOWN = 8;

/**
 * The picker's choices: with nothing typed, none and every folder in use; else what's typed, as a new folder unless
 * it's one already, then the folders containing the text.
 */
export function folderChoices(all: readonly string[], text: string): FolderChoice[] {
	const typed = normalizeFolder(text);
	if (!typed) return [{ folder: '' }, ...all.map(folder => ({ folder }))];
	const matching = all.filter(f => f.toLowerCase().includes(typed.toLowerCase()));
	return [...(all.includes(typed) ? [] : [{ folder: typed, fresh: true }]), ...matching.map(folder => ({ folder }))];
}

type Props = {
	board: ClientBoard;
	thread: Thread;
	// Where the cursor starts: the thread's folder, or the one IDEAS is showing.
	initial: string;
	// Whether it takes keys (not while the board is busy).
	active: boolean;
	onClose: () => void;
};

/**
 * Typing filters the folders or names a new one, ↑/↓ move, ⏎ files the thread in the highlighted one, esc cancels.
 * A Planned thread is shelved in IDEAS in it (or with none, at the top); an IDEAS one is refiled.
 */
export function FolderPicker({ board, thread, initial, active, onClose }: Props) {
	const all = folders(board.state().threads);
	const [text, setText] = useState('');
	const [cursor, setCursor] = useState(0);
	const choices = folderChoices(all, text);
	const [index, setIndex] = useState(() => Math.max(0, choices.findIndex(c => c.folder === initial)));
	const at = Math.min(index, choices.length - 1);
	const shelving = thread.column === 'planned';

	const file = (folder: string) => {
		onClose();
		if (shelving) return void board.command({ op: 'moveColumn', thread: thread.id, delta: -1, folder });
		if (folder === (thread.folder ?? '')) return board.setMessage(`#${thread.id} is already ${folder ? `in ${folder}` : 'in no folder'}`);
		void board.run(async () => board.setMessage(resultMessage(await board.request({ op: 'folder', thread: thread.id, folder }))), 'filing');
	};

	useInput(
		(input, key) => {
			board.setMessage('');
			if (key.escape) {
				onClose();
				return board.setMessage('Cancelled');
			}
			if (key.downArrow || (key.ctrl && input === 'n')) return setIndex(loop(at, 1, choices.length));
			if (key.upArrow || (key.ctrl && input === 'p')) return setIndex(loop(at, -1, choices.length));
			if (key.return) {
				const choice = choices[at];
				return choice && file(choice.folder);
			}
			const next = editAt(text, cursor, input, key);
			if (!next) return;
			setCursor(next.cursor);
			if (next.value === text) return;
			setText(next.value);
			// The new folder typed, or the first match.
			setIndex(0);
		},
		{ isActive: active },
	);

	const first = Math.min(Math.max(0, at - SHOWN + 1), Math.max(0, choices.length - SHOWN));
	const label = (c: FolderChoice) => (c.fresh ? `+ ${c.folder}` : c.folder || '(none)');
	return (
		<Box flexDirection="column" flexShrink={0}>
			<Text bold>
				{shelving ? `Shelve #${thread.id} in IDEAS, in which folder?` : `File #${thread.id} in which folder?`}{' '}
				<Text dimColor>(type to filter or name a new one, a/b nests  ↑/↓ move  ⏎ pick  esc cancel)</Text>
			</Text>
			<Text>
				{'  '}
				<FieldText value={text} edit={cursor} />
			</Text>
			{choices.slice(first, first + SHOWN).map((c, i) => (
				<Text key={`${c.fresh ? '+' : ''}${c.folder}`} wrap="truncate" inverse={first + i === at} color={c.fresh ? 'green' : c.folder ? undefined : 'gray'}>
					{'  '}
					{label(c)}
					{c.folder === (thread.folder ?? '') && !c.fresh ? <Text dimColor> (now)</Text> : null}
				</Text>
			))}
			{choices.length > SHOWN ? <Text dimColor>{`  ${first + 1}–${Math.min(first + SHOWN, choices.length)} of ${choices.length}`}</Text> : null}
		</Box>
	);
}
