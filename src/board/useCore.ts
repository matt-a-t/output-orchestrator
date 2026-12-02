import { useSyncExternalStore } from 'react';
import type { BoardCore, Snapshot } from '../core/core.js';

/** The core's latest snapshot, re-rendering whenever it changes. */
export const useCore = (core: BoardCore): Snapshot => useSyncExternalStore(core.subscribe, core.snapshot);
