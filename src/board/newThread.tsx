// The `n` form, over the bottom of the board, and making the thread it describes.

import { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { EDITING_HELP, FIELD_HELP, FieldText, formHelp } from '../fieldText.js';
import { NEW_THREAD_LABELS, newThreadFields, newThreadForm, newThreadKey, type NewThreadField, type NewThreadForm } from '../newThreadForm.js';
import { PRIORITY_COLORS, type Project } from '../state.js';
import type { Board } from './board.js';
import { submitNewThread } from './adding.js';

const LABEL_WIDTH = Math.max(...Object.values(NEW_THREAD_LABELS).map(l => l.length)) + 2;

type Props = {
	board: Board;
	// The project it opens on.
	project: Project;
	// Whether it takes keys (not while the board is busy).
	active: boolean;
	onClose: () => void;
	// What it starts filled in with (tests); empty on the opening project by default.
	initial?: NewThreadForm;
};

/** The `n` form: a field per line. */
export function NewThread({ board, project: opening, active, onClose, initial }: Props) {
	const [form, setForm] = useState(() => initial ?? newThreadForm(opening.name));

	useInput(
		(input, key) => {
			board.setMessage('');
			const next = newThreadKey(form, input, key, { projects: board.state().projects });
			if ('problem' in next) return board.setMessage(`✗ ${next.problem}`);
			if ('done' in next) {
				onClose();
				return next.done ? submitNewThread(board, next.done) : board.setMessage('Cancelled');
			}
			setForm(next);
		},
		{ isActive: active },
	);

	const project = board.project(form.project);
	const value = (field: NewThreadField, active: boolean) => {
		if (field === 'project') return <Text color={project?.color}>{active ? `‹ ${form.project} ›` : form.project}</Text>;
		if (field === 'priority') return <Text color={PRIORITY_COLORS[form.priority]}>{active ? `‹ ${form.priority} ›` : form.priority}</Text>;
		const edit = active ? form.edit : null;
		if (field === 'ticket') {
			return (
				<Text color="blue">
					<FieldText value={form.ticketKey} edit={edit} />
					{!form.ticketKey && typeof edit !== 'number' ? <Text dimColor>{active ? 'i to type a key' : 'none'}</Text> : null}
				</Text>
			);
		}
		return (
			<Text>
				<FieldText value={form[field]} edit={edit} />
				{field === 'prompt' && !form.prompt && typeof edit !== 'number' ? <Text dimColor>none — claude isn't started</Text> : null}
			</Text>
		);
	};
	const help =
		typeof form.edit === 'number'
			? EDITING_HELP
			: `${form.field === 'project' || form.field === 'priority' ? 'h/l change' : FIELD_HELP}  ${formHelp('create')}`;
	return (
		// Never shrunk, nor its rows: the board above takes the squeeze, or a wrapped prompt's second line is drawn over.
		<Box flexDirection="column" flexShrink={0} borderStyle="round" borderColor={project?.color} paddingX={1}>
			<Text bold>New thread</Text>
			{newThreadFields(project).map(field => {
				const active = field === form.field;
				return (
					<Box key={field} flexDirection="column" flexShrink={0}>
						<Text wrap="wrap">
							<Text dimColor={!active}>
								{active ? '› ' : '  '}
								{`${NEW_THREAD_LABELS[field]}:`.padEnd(LABEL_WIDTH)}
							</Text>
							{value(field, active)}
						</Text>
					</Box>
				);
			})}
			<Text dimColor>{help}</Text>
		</Box>
	);
}
