import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '..');

/** The modules `file` loads when it's loaded: every static import or re-export but those of types only. */
function runtimeImports(file: string): string[] {
	const source = readFileSync(file, 'utf8');
	const sideEffects = [...source.matchAll(/^import\s+['"]([^'"]+)['"]/gm)].map(m => m[1]!);
	const named = [...source.matchAll(/^(?:import|export)\s+([^'";]*?)\s+from\s+['"]([^'"]+)['"]/gm)].flatMap(([, clause, from]) => {
		if (/^type\s/.test(clause!)) return [];
		// `import { type A, type B }` loads nothing either.
		const names = clause!.match(/^\{([^}]*)\}$/)?.[1];
		if (names?.split(',').every(n => !n.trim() || /^type\s/.test(n.trim()))) return [];
		return [from!];
	});
	return [...sideEffects, ...named];
}

/** Every module reachable from `entry` at runtime, with the chain that reaches it. */
function reachable(entry: string): Map<string, string[]> {
	const chains = new Map<string, string[]>([[entry, [entry]]]);
	const queue = [entry];
	while (queue.length) {
		const file = queue.shift()!;
		if (!file.startsWith(SRC)) continue;
		for (const spec of runtimeImports(file)) {
			let target = spec;
			if (spec.startsWith('.')) {
				const base = join(dirname(file), spec).replace(/\.js$/, '');
				target = [`${base}.ts`, `${base}.tsx`].find(existsSync) ?? `${base}.?`;
			}
			if (chains.has(target)) continue;
			chains.set(target, [...chains.get(file)!, target]);
			queue.push(target);
		}
	}
	return chains;
}

const ui = (module: string) => module.endsWith('.tsx') || /^(ink|react)(\/|$)/.test(module);

// `oo` itself loads the terminal board lazily, so `oo server` and `oo thread` run without Ink too.
for (const entry of ['core/core.ts', 'core/polls.ts', 'server/server.ts', 'server/command.ts', 'cli.ts']) {
	test(`${entry} loads no Ink or React, so a server can run it without a terminal`, () => {
		const offending = [...reachable(join(SRC, entry))].filter(([module]) => ui(module));
		assert.deepEqual(
			offending.map(([, chain]) => chain.map(m => (m.startsWith(SRC) ? relative(SRC, m) : m)).join(' → ')),
			[],
		);
	});
}
