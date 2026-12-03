import { readFileSync, writeFileSync } from 'node:fs';
import { useState } from 'react';
import { Box, render, Text, useApp, useInput, type Key } from 'ink';
import { EDITING_HELP, FIELD_HELP, FieldText, formHelp } from './fieldText.js';
import { fieldKey, fieldStep, isBack, isSubmit, nextField, type Edit } from './input.js';
import { commitFormReply, readCommitFormText, type CommitForm } from './formText.js';

/** `edit` is the focused field's (see fieldKey). */
export type FormState = { values: [string, string]; field: 0 | 1; edit: Edit };

/** Apply a keypress to the form: the new state, or what it ends with (null if cancelled). */
export function formKey(state: FormState, input: string, key: Key): FormState | { done: CommitForm | null } {
	const next = fieldKey(state.values[state.field], state.edit, input, key);
	if (next) {
		const values: [string, string] = [...state.values];
		values[state.field] = next.value;
		return { ...state, values, edit: next.edit };
	}
	if (isBack(input, key, state.edit)) return { done: null };
	if (isSubmit(input, key, state.edit)) return { done: { message: state.values[0], notes: state.values[1] } };
	if (key.return) {
		const { field, edit } = nextField(state.field, 2, i => state.values[i]!.length);
		return { ...state, field: field as 0 | 1, edit };
	}
	if (fieldStep(input, key)) return { ...state, field: state.field === 0 ? 1 : 0, edit: null };
	return { ...state, edit: null };
}

const LABELS = ['commit:', 'for claude:'];
const LABEL_WIDTH = Math.max(...LABELS.map(l => l.length)) + 1;

function Form({ initial, note, onDone }: { initial: string; note?: string; onDone: (result: CommitForm | null) => void }) {
	const { exit } = useApp();
	const [state, setState] = useState<FormState>({ values: [initial, ''], field: 0, edit: null });
	useInput((input, key) => {
		const next = formKey(state, input, key);
		if ('done' in next) {
			onDone(next.done);
			return exit();
		}
		setState(next);
	});
	return (
		<Box flexDirection="column">
			{LABELS.map((label, i) => (
				<Text key={label}>
					<Text dimColor={i !== state.field}>{label.padEnd(LABEL_WIDTH)}</Text>
					<FieldText value={state.values[i]!} edit={i === state.field ? state.edit : null} />
				</Text>
			))}
			{note ? <Text color="yellow">{note}</Text> : null}
			<Box flexGrow={1} />
			<Text dimColor>
				{typeof state.edit === 'number' ? EDITING_HELP : `${FIELD_HELP}  ${formHelp('commit')}`}
			</Text>
		</Box>
	);
}

/** `oo commit-form <file>`: edit the commit message and comments in `file`, written back on submit. */
export async function commitFormCommand([file]: string[]): Promise<number> {
	if (!file) {
		console.error('usage: oo commit-form <file>');
		return 1;
	}
	const { message, note } = readCommitFormText(readFileSync(file, 'utf8'));
	let result: CommitForm | null = null;
	const app = render(<Form initial={message} note={note} onDone={r => (result = r)} />);
	await app.waitUntilExit();
	writeFileSync(file, commitFormReply(result ?? { message: '', notes: '' }));
	return 0;
}
