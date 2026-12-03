// Small pieces the page's views share.

import type { ComponentChildren } from 'preact';

/** A page-sized message: connecting, signed out, nothing there. */
export function Notice({ title, children }: { title: string; children?: ComponentChildren }) {
	return (
		<div class="notice">
			<h1>{title}</h1>
			<p>{children}</p>
		</div>
	);
}
