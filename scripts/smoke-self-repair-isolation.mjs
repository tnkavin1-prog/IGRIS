import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const bundle = await build({
  entryPoints: [
    resolve(root, 'apps/desktop-hud/src/main/self-repair/isolated-source-validator.ts'),
  ],
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
});
const { validateIsolatedSource } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);
const file = 'apps/desktop-hud/src/main/display-mode.ts';
const current = readFileSync(resolve(root, file), 'utf8');
assert.equal(
  current.split("return 'full';").length,
  2,
  'Fixture expects a unique display-mode return anchor',
);
const broken = current.replace("return 'full';", "return 'orb';");
const hash = (s) => createHash('sha256').update(s).digest('hex');
async function check(original, candidate) {
  return validateIsolatedSource(root, {
    file,
    original,
    candidate,
    originalSha256: hash(original),
    candidateSha256: hash(candidate),
  });
}
const repaired = await check(broken, current);
console.log(
  JSON.stringify({
    scenario: 'synthetic broken HUD startup mode, exact existing repair',
    ...repaired,
  }),
);
assert.equal(repaired.status, 'regression_passed');
const healthy = await check(current, current + '\n// No behavioral change\n');
console.log(JSON.stringify({ scenario: 'healthy baseline, no reproduction', ...healthy }));
assert.equal(healthy.status, 'syntax_only');
const invalid = await check(current, 'export const broken = ;');
console.log(JSON.stringify({ scenario: 'invalid syntax', ...invalid }));
assert.equal(invalid.status, 'failed');
assert.equal(readFileSync(resolve(root, file), 'utf8'), current);
console.log('Isolated validation smoke passed; active source unchanged.');
