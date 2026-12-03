// Build the web page (src/web) into dist/web, which `oo server` serves (src/server/web.ts): the bundled app.js and
// the static files beside it.

import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const out = 'dist/web';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
	entryPoints: ['src/web/main.tsx'],
	outfile: `${out}/app.js`,
	bundle: true,
	format: 'esm',
	platform: 'browser',
	target: ['es2022', 'safari16'],
	jsx: 'automatic',
	jsxImportSource: 'preact',
	minify: true,
	sourcemap: true,
	legalComments: 'none',
	logLevel: 'warning',
});
cpSync('src/web/static', out, { recursive: true });
