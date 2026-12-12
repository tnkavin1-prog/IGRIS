import { afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Each test file receives a disposable runtime root. Never write fixture
// settings, memory, logs or audit entries into the running HUD's data root.
const parent = resolve(process.cwd(), 'temp');
mkdirSync(parent, { recursive: true });
if (realpathSync(parent).toLowerCase() !== parent.toLowerCase())
  throw new Error('Unsafe test runtime parent');
const dir = mkdtempSync(join(parent, 'vitest-runtime-'));
const previous = process.env.GEMATRON_DATA_DIR;
process.env.GEMATRON_DATA_DIR = dir;
afterAll(() => {
  if (previous === undefined) delete process.env.GEMATRON_DATA_DIR;
  else process.env.GEMATRON_DATA_DIR = previous;
  rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
});
