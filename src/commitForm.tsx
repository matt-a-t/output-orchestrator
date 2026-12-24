import { readFileSync, writeFileSync } from 'node:fs';
import { useState } from 'react';
import { Box, render, Text, useApp, useInput, type Key } from 'ink';
import { EDITING_HELP, FIELD_HELP, FieldText, formHelp } from './fieldText.js';
import { choiceStep, fieldKey, fieldStep, isBack, isSubmit, loop, nextField, type Edit } from './input.js';
import { commitFormReply, readCommitFormText, type CommitForm, type CompactBox } from './formText.js';

/** `edit` is the focused field's (see fieldKey). `compact` is the checkbox after the text fields, undefined without one. */
export type FormState = { values: [string, string]; compact?: boolean; field: number; edit: Edit };

/** The checkbox's place among the fields. */
const COMPACT = 2;

/** Apply a keypress to the form: the new state, or what it ends with (null if cancelled). */
export function formKey(state: FormState, input: string, key: Key): FormState | { done: CommitForm | null } {
	const onText = state.field !== COMPACT;
	const next = onText ? fieldKey(state.values[state.field]!, state.edit, input, key) : undefined;
	if (next) {
		const values: [string, string] = [...state.values];
		values[state.field] = next.value;
		return { ...state, values, edit: next.edit };
	}
	if (isBack(input, key, state.edit)) return { done: null };
	if (isSubmit(input, key, state.edit)) return { done: { message: state.values[0], notes: state.values[1], compact: state.compact ?? false } };
	// The last field, so ⏎ has nowhere to go on to and toggles it too.
	if (!onText && (key.return || input === 'i' || choiceStep(input, key))) return { ...state, compact: !state.compact };
	const fields = state.compact === undefined ? 2 : 3;
	if (key.return) return { ...state, ...nextField(state.field, fields, i => state.values[i]?.length) };
	const step = fieldStep(input, key);
	if (step) return { ...state, field: loop(state.field, step, fields), edit: null };
	return { ...state, edit: null };
}

const LABELS = ['commit:', 'for claude:'];
const LABEL_WIDTH = Math.max(...LABELS.map(l => l.length)) + 1;

function Form({ initial, note, compact, onDone }: { initial: string; note?: string; compact?: CompactBox; onDone: (result: CommitForm | null) => void }) {
	const { exit } = useApp();
	const [state, setState] = useState<FormState>({ values: [initial, ''], compact: compact?.on, field: 0, edit: null });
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
			{compact ? (
				<Text dimColor={state.field !== COMPACT}>
					[{state.compact ? 'x' : ' '}] {compact.label}
				</Text>
			) : null}
			{note ? <Text color="yellow">{note}</Text> : null}
			<Box flexGrow={1} />
			<Text dimColor>
				{typeof state.edit === 'number' ? EDITING_HELP : `${state.field === COMPACT ? 'space/i/⏎ toggle' : FIELD_HELP}  ${formHelp('commit')}`}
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
	const { message, note, compact } = readCommitFormText(readFileSync(file, 'utf8'));
	let result: CommitForm | null = null;
	const app = render(<Form initial={message} note={note} compact={compact} onDone={r => (result = r)} />);
	await app.waitUntilExit();
	writeFileSync(file, commitFormReply(result ?? { message: '', notes: '', compact: false }));
	return 0;
}
