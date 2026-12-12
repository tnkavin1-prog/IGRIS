import { app } from 'electron';
import { configureManagedRuntimePaths } from './runtime-paths.js';

// This must be the first import of the main entry. Failure is fatal; falling
// back to Electron's system-drive defaults would violate the storage contract.
export const effectiveRuntimePaths = configureManagedRuntimePaths(app);
