// Running the project's commands (r): a list over the bottom of the board, each opened in its own terminal window.

import { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { runSessionName, type RunStatus } from '../commands.js';
import { loop } from '../input.js';
import type { ProjectCommand } from '../state.js';
import type { ClientBoard } from '../client/board.js';
import { where, type RunTarget } from './runs.js';

/** How a run is going, for the list. */
function statusText(status: RunStatus | undefined): [string, string | undefined] {
	if (!status) return ['', undefined];
	const windows = status.attached ? ` · ${status.attached} window${status.attached === 1 ? '' : 's'}` : '';
	if (status.running) return [`● running${windows}`, 'green'];
	return [`${status.exit === 0 ? '✓' : '✗'} exited ${status.exit}${windows}`, status.exit === 0 ? 'gray' : 'red'];
}

type Props = {
	board: ClientBoard;
	target: RunTarget;
	// Whether it takes keys (not while the board is busy).
	active: boolean;
	onClose: () => void;
};

/** The target project's commands with how each is going: ⏎ (or 1-9) runs or shows one, R restarts it, X stops it. */
export function RunPicker({ board, target, active, onClose }: Props) {
	const [index, setIndex] = useState(0);
	const { project, thread } = target;
	const commands = project.commands;
	const statusOf = (cmd: ProjectCommand) => board.runs().get(runSessionName(project, thread, cmd));
	useInput(
		(input, key) => {
			board.setMessage('');
			if (key.escape || input === 'q' || input === 'r') return onClose();
			const count = commands.length;
			if (input === 'j' || key.downArrow) return setIndex(loop(index, 1, count));
			if (input === 'k' || key.upArrow) return setIndex(loop(index, -1, count));
			const picked = /^[1-9]$/.test(input) ? Number(input) - 1 : index;
			const cmd = commands[picked];
			if (!cmd) return;
			if (key.return || /^[1-9]$/.test(input) || input === 'R') {
				onClose();
				return void board.command({ op: 'run', project: project.name, thread: thread?.id, command: cmd.name, action: input === 'R' ? 'restart' : 'run' });
			}
			if (input === 'X') {
				if (!statusOf(cmd)) return board.setMessage(`${cmd.name} isn't running for ${where(target)}`);
				return void board.command({ op: 'run', project: project.name, thread: thread?.id, command: cmd.name, action: 'stop' });
			}
		},
		{ isActive: active },
	);
	if (commands.length === 0) {
		return (
			<Box flexDirection="column" flexShrink={0}>
				<Text bold>
					Run — {project.name} has no commands <Text dimColor>(add some in P; esc closes)</Text>
				</Text>
			</Box>
		);
	}
	const nameWidth = Math.max(...commands.map(c => c.name.length)) + 2;
	return (
		<Box flexDirection="column" flexShrink={0}>
			<Text bold>
				Run for {where(target)} <Text dimColor>(j/k move  ⏎/1-9 run or open its window  R restart  X stop  esc close)</Text>
			</Text>
			{commands.map((cmd, i) => {
				const [text, color] = statusText(statusOf(cmd));
				return (
					<Text key={cmd.name} wrap="truncate" inverse={i === index}>
						{'  '}
						<Text dimColor>{i < 9 ? `${i + 1} ` : '  '}</Text>
						<Text color={project.color}>{cmd.name.padEnd(nameWidth)}</Text>
						<Text color={color}>{text.padEnd(22)}</Text>
						<Text dimColor>{cmd.command}</Text>
					</Text>
				);
			})}
		</Box>
	);
}
