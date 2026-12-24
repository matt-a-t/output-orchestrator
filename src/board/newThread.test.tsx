import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Box, renderToString, Text } from 'ink';
import { newThreadForm } from '../newThreadForm.js';
import type { Project, State } from '../state.js';
import type { ClientBoard } from '../client/board.js';
import { Footer } from './footer.js';
import { NewThread } from './newThread.js';

const project: Project = {
	name: 'app', abbrev: '', path: '/tmp/app', worktrees: true, color: 'cyan', wakePrompt: '', closeIdleAfter: 30, hooks: {}, commands: [], tracker: 'none', jiraSite: '', jiraProject: '', jev: false,
};
// Only what the form reads while it renders.
const board = { project: () => project, state: () => ({ projects: [project] }) as unknown as State, setMessage: () => {} } as unknown as ClientBoard;

test('wraps a long prompt onto its own lines, above the priority row', () => {
	const prompt = 'fix the thing that breaks when the prompt is long enough to wrap END';
	const form = { ...newThreadForm('app'), field: 'title' as const, title: 'Wrap', prompt };
	// Like the app: a fixed-height column whose board grows to fill it, its cards still sized for the
	// height it had before the form grew, and the form in the footer below.
	const out = renderToString(
		<Box flexDirection="column" height={20}>
			<Box flexGrow={1} overflow="hidden">
				<Box flexDirection="column" flexShrink={0}>
					{Array.from({ length: 15 }, (_, i) => (
						<Text key={i}>card {i}</Text>
					))}
				</Box>
			</Box>
			<Footer busy={null} message="" confirming={false} width={50} hidden={false}>
				<NewThread board={board} project={project} active={false} onClose={() => {}} initial={form} />
			</Footer>
		</Box>,
		{ columns: 50 },
	);
	const lines = out.split('\n');
	const priority = lines.findIndex(l => l.includes('priority:'));
	assert.notEqual(priority, -1, out);
	assert.match(lines[priority]!, /priority: +normal +│/, out);
	assert.ok(lines.slice(0, priority).some(l => l.includes('END')), out);
	assert.ok(lines.slice(priority + 1).some(l => l.includes('⏎')), out);
});
