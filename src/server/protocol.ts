// What `oo server` and its clients (the terminal board, `oo thread`, later the web page) say to each other over
// the server's Unix socket: one JSON message per line, each way.
//
// A client may send requests and get a reply to each, and may subscribe to the board: it's then sent the whole
// snapshot once, a patch after each change, and everything the core says.
//
// A command that asks the user something keeps running while it waits: the server sends the question (`ask`,
// or `input` for a form to fill in, tagged with the request's id and its own askId) and the client sends back its
// `answer`. A command's slow steps (claude writing a draft) come as `wait`s, shown with the forms in one popup, and
// the client may send `signal`s back while one is up: cancel it, skip it, or take its result as it is (accept). A
// client says what it can show with its `hello`; questions it can't show, and those still open when it goes, are
// declined.

import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import type { RunStatus } from '../commands.js';
import type { Snapshot } from '../core/core.js';
import type { Job } from '../board/jobs.js';
import type { PrStatus } from '../prHost.js';
import type { DistributiveOmit, Request, Response } from '../requests.js';
import { DATA_DIR, type State, type Thread } from '../state.js';
import type { Status } from '../status.js';
import type { FormKind } from '../tmux.js';
import type { Command, CommandContext, Show } from './commands.js';

/** Where the server listens. */
export const socketFile = (dir = DATA_DIR) => join(dir, 'oo.sock');

/**
 * What a client asks: one of `oo thread`'s requests, what a key or screen of the board does, or to stop the server;
 * each an op of commands.ts's OPS. The id is the message's.
 */
export type ServerRequest = DistributiveOmit<Request, 'id'> | Command | { op: 'shutdown' };

/** The answer to a request: a Response, with where the client should look once it's done, and any data a command gives back. */
export type Reply = Response & { show?: Show; data?: unknown };

/** What a client can show its user: y/n questions, and forms with waits. One that declares nothing has every question declined. */
export type Capability = 'ask' | 'edit';

/**
 * A slow step of a command, shown in the request's popup (titled `title`) until the next wait, form or reply:
 * `cancel` says q cancels it, `accept` that a takes its result as it is, `skip` labels an s that skips it.
 */
export type Wait = { title: string; text: string; cancel?: boolean; accept?: boolean; skip?: string };

/** q, s or a during a wait: `on` says whether accept is now on (a toggles it). */
export type Signal = { action: 'cancel' | 'skip' } | { action: 'accept'; on: boolean };

export type ClientMessage =
	| { type: 'hello'; can: Capability[] }
	| { type: 'subscribe' }
	// `context`: what the client shows, for a command (see CommandContext).
	| { type: 'request'; id: string; request: ServerRequest; context?: CommandContext }
	// To the request's question askId: y, n, or null for declined; to a form, the edited text, or null for closed.
	| { type: 'answer'; id: string; askId: string; answer: string | null }
	| ({ type: 'signal'; id: string } & Signal);

/** How a command is going, before its reply: its busy line (null once it's done) or a message. */
export type Progress = { busy?: string | null; message?: string };

export type ServerMessage =
	// First, on connecting: which build the server runs (see buildId), so a client can tell it's out of date.
	| { type: 'hello'; build: string; pid: number }
	| { type: 'snapshot'; snapshot: WireSnapshot }
	| { type: 'patch'; patch: SnapshotPatch }
	| { type: 'say'; message: string }
	| ({ type: 'progress'; id: string } & Progress)
	// A question the request asks, waiting for the client's answer. `no`: n does something too (else it's y or not).
	| { type: 'ask'; id: string; askId: string; question: string; no: boolean }
	// A form for the client to edit `text` in, in the request's popup (titled `title`), waiting for the edited text.
	| { type: 'input'; id: string; askId: string; kind: 'edit'; title: string; form: FormKind; text: string }
	// A slow step to show in the request's popup, or null: close the popup.
	| { type: 'wait'; id: string; wait: Wait | null }
	| { type: 'reply'; id: string; response: Reply };

/** The snapshot as JSON carries it: its Sets and Maps as arrays. */
export type WireSnapshot = {
	state: State;
	statuses: Record<string, Status>;
	liveWindows: string[];
	runs: [string, RunStatus][];
	unreviewed: string[];
	merge: Record<string, PrStatus>;
	jobs: [string, Job][];
	ports: [string, [number, number][]][];
};

/**
 * What changed in the state: the threads that are new or changed, and the ids in order whenever the threads
 * added, went or moved; anything else at the top level (projects) whole.
 */
export type StatePatch = Partial<Omit<State, 'threads'>> & { threads?: Thread[]; order?: string[] };

/** What changed in the snapshot: the live data whole, the state as a StatePatch. */
export type SnapshotPatch = Partial<Omit<WireSnapshot, 'state'>> & { state?: StatePatch };

const LIVE = ['statuses', 'liveWindows', 'runs', 'unreviewed', 'merge', 'jobs', 'ports'] as const satisfies readonly (keyof WireSnapshot)[];
// Doesn't compile if the snapshot gains a key LIVE leaves out: it would never reach the clients.
const allLive: [Exclude<keyof Snapshot, 'state' | (typeof LIVE)[number]>] extends [never] ? true : never = true;
void allLive;

type Live = Omit<WireSnapshot, 'state'>;

const liveToWire: { [K in keyof Live]: (s: Snapshot) => Live[K] } = {
	statuses: s => s.statuses,
	liveWindows: s => [...s.liveWindows],
	runs: s => [...s.runs],
	unreviewed: s => [...s.unreviewed],
	merge: s => s.merge,
	jobs: s => [...s.jobs],
	ports: s => [...s.ports].map(([name, ports]) => [name, [...ports]]),
};

const liveFromWire: { [K in keyof Live]: (w: Live[K]) => Snapshot[K] } = {
	statuses: w => w,
	liveWindows: w => new Set(w),
	runs: w => new Map(w),
	unreviewed: w => new Set(w),
	merge: w => w,
	jobs: w => new Map(w),
	ports: w => new Map(w.map(([name, ports]) => [name, new Map(ports)])),
};

export function toWire(snapshot: Snapshot): WireSnapshot {
	const live = Object.fromEntries(LIVE.map(key => [key, liveToWire[key](snapshot)])) as Live;
	return { state: snapshot.state, ...live };
}

export function fromWire(wire: WireSnapshot): Snapshot {
	const live = Object.fromEntries(LIVE.map(key => [key, (liveFromWire[key] as (w: unknown) => unknown)(wire[key])]));
	return { state: wire.state, ...live } as Snapshot;
}

/** What changed between two of the core's snapshots, by identity (the core replaces what it changes); null for nothing. */
export function diffSnapshot(prev: Snapshot, next: Snapshot): SnapshotPatch | null {
	const patch: SnapshotPatch = {};
	for (const key of LIVE) if (prev[key] !== next[key]) (patch as Record<string, unknown>)[key] = liveToWire[key](next);
	if (prev.state !== next.state) patch.state = diffState(prev.state, next.state);
	return Object.keys(patch).length ? patch : null;
}

function diffState(prev: State, next: State): StatePatch {
	const patch: StatePatch = {};
	const before = new Set(prev.threads);
	const changed = next.threads.filter(t => !before.has(t));
	if (changed.length) patch.threads = changed;
	const ids = (s: State) => s.threads.map(t => t.id);
	const order = ids(next);
	const old = ids(prev);
	if (order.length !== old.length || order.some((id, i) => id !== old[i])) patch.order = order;
	if (prev.projects !== next.projects) patch.projects = next.projects;
	if (prev.version !== next.version) patch.version = next.version;
	return patch;
}

/** The snapshot after `patch` (made by diffSnapshot on the server's side). */
export function applyPatch(snapshot: Snapshot, patch: SnapshotPatch): Snapshot {
	const next: Snapshot = { ...snapshot };
	for (const key of LIVE) {
		if (patch[key] !== undefined) (next as Record<string, unknown>)[key] = (liveFromWire[key] as (w: unknown) => unknown)(patch[key]);
	}
	if (patch.state) next.state = applyStatePatch(snapshot.state, patch.state);
	return next;
}

function applyStatePatch(state: State, { threads = [], order, ...rest }: StatePatch): State {
	const byId = new Map(state.threads.map(t => [t.id, t]));
	for (const t of threads) byId.set(t.id, t);
	const ids = order ?? state.threads.map(t => t.id);
	return { ...state, ...rest, threads: ids.map(id => byId.get(id)).filter((t): t is Thread => !!t) };
}

/** Which build of oo this is, so a client can tell a server started before the last rebuild: when its entry script was written. */
export function buildId(script = process.argv[1]): string {
	try {
		return String(Math.round(statSync(script!).mtimeMs));
	} catch {
		return '';
	}
}

/** Send one message on the socket, if it's still open. */
export function send(socket: Socket, message: ClientMessage | ServerMessage): void {
	if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(message)}\n`);
}

/** Call `onMessage` with each line the socket receives, parsed; a line that isn't JSON is skipped. */
export function onMessages<T>(socket: Socket, onMessage: (message: T) => void): void {
	let buffered = '';
	socket.setEncoding('utf8');
	socket.on('data', (chunk: string) => {
		buffered += chunk;
		let end: number;
		while ((end = buffered.indexOf('\n')) !== -1) {
			const line = buffered.slice(0, end);
			buffered = buffered.slice(end + 1);
			if (!line.trim()) continue;
			let message: T;
			try {
				message = JSON.parse(line) as T;
			} catch {
				continue;
			}
			onMessage(message);
		}
	});
}
