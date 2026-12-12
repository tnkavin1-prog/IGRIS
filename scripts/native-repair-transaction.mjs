// Trusted operator integration only. A manifest is integrity evidence, not
// authorization to execute model-generated Windows code. No model-facing CLI.
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { verifyNativeRepairBuild } from './verify-native-repair-build.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const equalPath = (a, b) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function snapshot(dir) {
  const root = resolve(dir);
  const files = [];
  let total = 0;
  function walk(folder, prefix = '') {
    const stat = lstatSync(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !equalPath(realpathSync(folder), folder))
      throw new Error('Unsafe release directory.');
    for (const name of readdirSync(folder).sort()) {
      if (!/^[A-Za-z0-9_.-]+$/.test(name) || /[. ]$/.test(name))
        throw new Error('Unsafe artifact name.');
      const path = join(folder, name);
      const rel = prefix + name;
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !equalPath(realpathSync(path), path))
        throw new Error('Linked release artifact.');
      if (info.isDirectory()) {
        if (rel.split('/').length >= 8) throw new Error('Release nesting budget exceeded.');
        walk(path, rel + '/');
      } else {
        if (!info.isFile() || info.nlink !== 1 || info.size > 64 * 1024 * 1024)
          throw new Error('Unsafe release file.');
        total += info.size;
        if (total > 128 * 1024 * 1024 || files.length >= 256)
          throw new Error('Release size budget exceeded.');
        files.push([rel, info.size, hash(readFileSync(path))]);
      }
    }
  }
  walk(root);
  if (!files.length) throw new Error('Empty release.');
  return hash(JSON.stringify(files));
}

export async function promoteReviewedArtifacts({
  active,
  candidate,
  digest,
  stop,
  start,
  healthy,
}) {
  active = resolve(active);
  candidate = resolve(candidate);
  const app = dirname(active);
  const repo = resolve(app, '..', '..');
  const evidence = verifyNativeRepairBuild(candidate, digest);
  const expected = join(repo, '.agent', 'repair-builds', evidence.candidateId, 'dist');
  if (
    basename(active) !== 'dist' ||
    basename(app) !== 'desktop-hud' ||
    basename(dirname(app)) !== 'apps' ||
    !equalPath(candidate, expected) ||
    typeof stop !== 'function' ||
    typeof start !== 'function' ||
    typeof healthy !== 'function'
  ) {
    throw new Error('Unexpected native release scope or absent trusted runtime hooks.');
  }
  const lock = join(app, '.repair-promotion.lock');
  const tx = join(app, '.repair-transaction-' + randomUUID());
  const backup = join(tx, 'previous');
  const incoming = join(tx, 'incoming');
  const failed = join(tx, 'failed-candidate');
  const journal = join(tx, 'journal.json');
  const baseline = snapshot(active);
  const target = snapshot(candidate);
  writeFileSync(lock, tx, { flag: 'wx' });
  let recovery = false;
  let stopped = false;
  let swapped = false;
  let backedUp = false;
  const state = (phase) => {
    const tmp = journal + '.next';
    writeFileSync(
      tmp,
      JSON.stringify({
        phase,
        active,
        candidate,
        backup,
        incoming,
        failed,
        baseline,
        target,
        digest,
      }),
      { flag: 'wx', flush: true },
    );
    renameSync(tmp, journal);
  };
  const call = async (fn) => {
    try {
      return (await fn()) === true;
    } catch {
      return false;
    }
  };
  const result = (status) => ({ status, journal, backup, candidateId: evidence.candidateId });
  try {
    mkdirSync(tx);
    cpSync(candidate, incoming, { recursive: true, errorOnExist: true, force: false });
    verifyNativeRepairBuild(incoming, digest);
    if (snapshot(incoming) !== target) throw new Error('Candidate copy mismatch.');
    state('prepared');
    if (!(await call(stop))) return result('rejected');
    stopped = true;
    if (
      snapshot(active) !== baseline ||
      snapshot(candidate) !== target ||
      snapshot(incoming) !== target
    )
      throw new Error('Release changed after approval.');
    state('swap_pending');
    renameSync(active, backup);
    backedUp = true;
    if (snapshot(backup) !== baseline) throw new Error('Backup verification failed.');
    renameSync(incoming, active);
    swapped = true;
    state('candidate_active');
    verifyNativeRepairBuild(active, digest);
    if ((await call(start)) && (await call(healthy))) {
      state('deployed');
      return result('deployed');
    }
    if (!(await call(stop))) {
      recovery = true;
      state('recovery_required');
      return result('recovery_required');
    }
    if (snapshot(active) !== target || snapshot(backup) !== baseline)
      throw new Error('Rollback conflict.');
    state('rollback_pending');
    renameSync(active, failed);
    swapped = false;
    renameSync(backup, active);
    backedUp = false;
    if (snapshot(active) !== baseline) throw new Error('Original artifact verification failed.');
    if (!(await call(start)) || !(await call(healthy))) {
      recovery = true;
      state('original_restored_health_unverified');
      return result('recovery_required');
    }
    state('rolled_back');
    return result('rolled_back');
  } catch {
    // Recover only if no candidate has been launched and the old directory is
    // still the exact known backup. Ambiguous runtime or file states require
    // operator intervention, not destructive guessing.
    if (backedUp && !swapped && !existsSync(active) && snapshot(backup) === baseline) {
      renameSync(backup, active);
      backedUp = false;
    }
    if (stopped && !backedUp && !swapped && existsSync(active) && snapshot(active) === baseline) {
      if ((await call(start)) && (await call(healthy))) {
        state('rejected_original_restored');
        return result('rejected');
      }
    }
    recovery = true;
    if (existsSync(tx)) state('recovery_required');
    return result('recovery_required');
  } finally {
    if (!recovery) unlinkSync(lock);
  }
}
