#!/usr/bin/env node
/**
 * Standalone External IGRIS Deployment Supervisor.
 * Runs outside the main Electron process so a broken candidate update
 * cannot disable its own recovery or rollback mechanism.
 *
 * Usage:
 *   node scripts/igris-supervisor.mjs --verify-health <url> [--pid <electronPid>]
 *   node scripts/igris-supervisor.mjs --rollback <backupManifestPath> --root <projectRoot>
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

async function checkHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function samePath(a, b) {
  const normalize = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  return normalize(a) === normalize(b);
}

function assertPlainPath(root, relativeFile) {
  const parts = typeof relativeFile === 'string' ? relativeFile.split('/') : [];
  if (
    !parts.length ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /[\\:<>|"*?]/.test(part) ||
        Array.from(part).some((c) => c.charCodeAt(0) < 32) ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
        /^(?:\.env(?:\..*)?|\.git|\.agent|node_modules|control-token|gemini-api-key\.enc|jarvis-memory|user-preferences)$/i.test(
          part,
        ),
    )
  ) {
    throw new Error('Unsafe rollback relative path.');
  }
  let current = resolve(root);
  if (!samePath(realpathSync(current), current) || !lstatSync(current).isDirectory())
    throw new Error('Unsafe rollback root.');
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    if (!current.startsWith(resolve(root) + sep)) throw new Error('Rollback path escaped root.');
    let stat;
    try {
      stat = lstatSync(current);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    if (
      stat.isSymbolicLink() ||
      !samePath(realpathSync(current), current) ||
      (i === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
    ) {
      throw new Error('Unsafe rollback file or linked ancestor.');
    }
  }
  return current;
}

function rollbackFromManifest(manifestPath, activeRoot) {
  const resolvedManifest = resolve(manifestPath);
  const stat = lstatSync(resolvedManifest);
  if (
    basename(resolvedManifest) !== 'manifest.json' ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > 256 * 1024 ||
    !samePath(realpathSync(resolvedManifest), resolvedManifest)
  )
    throw new Error('Invalid recovery manifest.');
  const manifest = JSON.parse(readFileSync(resolvedManifest, 'utf8'));
  if (
    !manifest ||
    !Array.isArray(manifest.entries) ||
    !manifest.entries.length ||
    manifest.entries.length > 20
  )
    throw new Error('Invalid recovery scope.');
  const blobDir = join(dirname(resolvedManifest), 'files');
  const seen = new Set();
  // All destination identities and backup bytes are checked before any write.
  const planned = manifest.entries.map((entry) => {
    if (
      !entry ||
      typeof entry.existed !== 'boolean' ||
      !/^[a-f0-9]{64}$/.test(entry.candidateSha256 || '')
    )
      throw new Error('Invalid recovery entry.');
    const dst = assertPlainPath(activeRoot, entry.relPath);
    const key = process.platform === 'win32' ? dst.toLowerCase() : dst;
    if (seen.has(key)) throw new Error('Duplicate recovery target.');
    seen.add(key);
    let blob = null;
    if (entry.existed) {
      if (!/^[a-f0-9]{64}$/.test(entry.sha256 || '')) throw new Error('Invalid backup hash.');
      blob = assertPlainPath(blobDir, entry.relPath);
      if (
        typeof entry.backupBlobPath !== 'string' ||
        !samePath(blob, entry.backupBlobPath) ||
        !existsSync(blob) ||
        sha256File(blob) !== entry.sha256
      )
        throw new Error('Backup missing, mismatched or corrupted.');
    } else if (entry.sha256 !== null || entry.backupBlobPath !== null) {
      throw new Error('Invalid new-file recovery entry.');
    }
    const actual = existsSync(dst) ? sha256File(dst) : null;
    if (actual !== entry.sha256 && actual !== entry.candidateSha256)
      throw new Error('Recovery conflict; preserve concurrent user edits.');
    return { entry, dst, blob, alreadyRestored: actual === entry.sha256 };
  });
  const restored = [];
  for (const { entry, dst, blob, alreadyRestored } of planned) {
    const checked = assertPlainPath(activeRoot, entry.relPath);
    const actual = existsSync(checked) ? sha256File(checked) : null;
    if (actual === entry.sha256 && alreadyRestored) {
      restored.push({ relPath: entry.relPath, action: 'already_restored' });
      continue;
    }
    if (actual !== entry.candidateSha256)
      throw new Error('Recovery target changed after preflight.');
    if (blob) {
      mkdirSync(dirname(dst), { recursive: true });
      const tmp = dst + '.' + randomUUID() + '.supervisor_rollback.tmp';
      try {
        copyFileSync(blob, tmp, constants.COPYFILE_EXCL);
        if (sha256File(tmp) !== entry.sha256) throw new Error('Backup changed during recovery.');
        renameSync(tmp, dst);
      } finally {
        if (existsSync(tmp)) unlinkSync(tmp);
      }
      restored.push({ relPath: entry.relPath, action: 'restored', sha256: entry.sha256 });
    } else {
      unlinkSync(dst);
      restored.push({ relPath: entry.relPath, action: 'removed_candidate_file' });
    }
  }
  return { ok: true, deploymentId: manifest.deploymentId, restored };
}

async function main() {
  const args = process.argv.slice(2);
  const idxHealth = args.indexOf('--verify-health');
  const idxRollback = args.indexOf('--rollback');
  const idxRoot = args.indexOf('--root');

  if (idxRollback !== -1) {
    const manifestPath = args[idxRollback + 1];
    const root = idxRoot !== -1 ? args[idxRoot + 1] : process.cwd();
    if (!manifestPath || !existsSync(manifestPath)) {
      console.error(JSON.stringify({ ok: false, error: 'manifest_not_found' }));
      process.exit(1);
    }
    const result = rollbackFromManifest(manifestPath, root);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  if (idxHealth !== -1) {
    const url = args[idxHealth + 1];
    const ok = await checkHealth(url);
    console.log(JSON.stringify({ ok, url }));
    process.exit(ok ? 0 : 1);
  }

  console.log(
    JSON.stringify({
      ok: true,
      supervisor: 'igris-external-supervisor',
      commands: ['--verify-health <url>', '--rollback <manifestPath> --root <projectRoot>'],
    }),
  );
}

main().catch((err) => {
  console.error(
    JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  process.exit(1);
});
