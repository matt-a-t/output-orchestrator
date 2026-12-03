import { useSyncExternalStore } from 'react';
import type { Snapshot } from '../core/core.js';

/** Where the board's snapshot comes from: the core itself, or a client's copy of the server's. */
export type SnapshotSource = { snapshot: () => Snapshot; onChange: (listener: () => void) => () => void };

/** The latest snapshot, re-rendering whenever it changes. */
export const useCore = (source: SnapshotSource): Snapshot => useSyncExternalStore(source.onChange, source.snapshot);
