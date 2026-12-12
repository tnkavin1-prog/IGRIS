import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const validPath = (path) =>
  typeof path === 'string' &&
  path
    .split('/')
    .every(
      (part) =>
        /^[A-Za-z0-9_.-]+$/.test(part) &&
        part !== '.' &&
        part !== '..' &&
        !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    );

export function verifyNativeRepairBuild(directory, expectedManifestSha256) {
  const root = resolve(directory);
  if (!/^[a-f0-9]{64}$/.test(expectedManifestSha256))
    throw new Error('Expected manifest digest is required.');
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !samePath(realpathSync(root), root))
    throw new Error('Unsafe artifact directory.');
  const manifestPath = join(root, 'manifest.json');
  const stat = lstatSync(manifestPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256 * 1024)
    throw new Error('Unsafe artifact manifest.');
  const bytes = readFileSync(manifestPath);
  if (sha256(bytes) !== expectedManifestSha256) throw new Error('Manifest digest mismatch.');
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (
    !manifest ||
    typeof manifest.files !== 'object' ||
    !manifest.files ||
    Array.isArray(manifest.files) ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/.test(manifest.candidateId || '') ||
    manifest.deploymentAuthorized !== false
  )
    throw new Error('Invalid candidate manifest.');
  const expected = Object.keys(manifest.files);
  if (
    !expected.length ||
    expected.length > 256 ||
    expected.some((file) => !validPath(file) || file === 'manifest.json') ||
    new Set(expected.map((file) => file.toLowerCase())).size !== expected.length
  )
    throw new Error('Invalid artifact list.');
  for (const required of [
    'main.cjs',
    'preload.cjs',
    'renderer.js',
    'capture-worklet.js',
    'index.html',
    'advanced-console.html',
  ]) {
    if (!Object.hasOwn(manifest.files, required))
      throw new Error('Missing mandatory native artifact: ' + required);
  }
  const actual = [];
  let total = 0;
  function walk(dir, prefix = '') {
    for (const name of readdirSync(dir)) {
      const rel = prefix + name;
      if (!validPath(rel) || rel.split('/').length > 8) throw new Error('Unsafe artifact path.');
      const path = join(dir, name);
      const entry = lstatSync(path);
      if (entry.isSymbolicLink() || !samePath(realpathSync(path), path))
        throw new Error('Linked artifact.');
      if (entry.isDirectory()) {
        walk(path, rel + '/');
        continue;
      }
      if (rel === 'manifest.json') continue;
      if (!entry.isFile() || entry.nlink !== 1 || entry.size <= 0 || entry.size > 64 * 1024 * 1024)
        throw new Error('Invalid artifact file.');
      total += entry.size;
      if (total > 128 * 1024 * 1024 || actual.length >= 256)
        throw new Error('Artifact size budget exceeded.');
      const record = manifest.files[rel];
      if (
        !Object.hasOwn(manifest.files, rel) ||
        !record ||
        record.size !== entry.size ||
        !/^[a-f0-9]{64}$/.test(record.sha256) ||
        sha256(readFileSync(path)) !== record.sha256
      )
        throw new Error('Unexpected or altered artifact: ' + rel);
      actual.push(rel);
    }
  }
  walk(root);
  if (JSON.stringify(actual.sort()) !== JSON.stringify(expected.sort()))
    throw new Error('Incomplete artifact set.');
  return {
    ok: true,
    candidateId: manifest.candidateId,
    manifestSha256: expectedManifestSha256,
    files: actual.length,
    bytes: total,
    deploymentAuthorized: false,
  };
}

if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  try {
    if (process.argv.length !== 4)
      throw new Error('Usage: verify-native-repair-build.mjs <candidate-dist> <expected-sha256>');
    console.log(JSON.stringify(verifyNativeRepairBuild(process.argv[2], process.argv[3])));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Artifact verification failed.');
    process.exitCode = 1;
  }
}
