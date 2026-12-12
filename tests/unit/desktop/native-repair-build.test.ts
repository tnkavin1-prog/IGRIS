import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve('.');
const build = resolve(root, 'apps/desktop-hud/scripts/build.mjs');
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

function fixture() {
  const repo = join(root, '.tmp', 'native-build-test-' + randomUUID());
  const app = join(repo, 'apps', 'desktop-hud');
  const script = join(app, 'scripts', 'build.mjs');
  const files: Record<string, string> = {
    'src/main/index.ts': 'console.log("fixture");',
    'src/main/preload.ts': 'export {};',
    'src/renderer/main.tsx': 'console.log("renderer");',
    'src/renderer/capture-worklet.ts': 'export {};',
    'src/renderer/index.html': '<html><body>fixture</body></html>',
    'src/renderer/styles/test.css': 'body { color: red; }',
    'dist/main.cjs': 'original working build',
    'package.json': '{"version":"1.0.0"}',
  };
  for (const [file, data] of Object.entries(files)) {
    const path = join(app, file);
    mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, data);
  }
  mkdirSync(join(app, 'scripts'), { recursive: true });
  cpSync(build, script);
  writeFileSync(join(repo, 'IGRIS_advanced console.html'), '<html>fixture</html>');
  return { repo, app, script };
}

describe('Native Gematron candidate build', () => {
  it('builds a separate candidate with a manifest, preserves active bundles, and refuses reuse', () => {
    const f = fixture();
    const id = 'test-' + randomUUID();
    const candidate = join(f.repo, '.agent', 'repair-builds', id, 'dist');
    const active = join(f.app, 'dist', 'main.cjs');
    const before = sha(active);
    try {
      const result = spawnSync(process.execPath, [f.script, '--candidate-id', id], {
        cwd: f.repo,
        encoding: 'utf8',
        timeout: 25000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(sha(active)).toBe(before);
      expect(existsSync(join(candidate, 'manifest.json'))).toBe(true);
      const manifest = JSON.parse(readFileSync(join(candidate, 'manifest.json'), 'utf8'));
      expect(manifest.candidateId).toBe(id);
      expect(manifest.files['main.cjs'].sha256).toBe(sha(join(candidate, 'main.cjs')));
      expect(manifest.files['renderer.js'].sha256).toBe(sha(join(candidate, 'renderer.js')));
      const second = spawnSync(process.execPath, [f.script, '--candidate-id', id], {
        cwd: f.repo,
        encoding: 'utf8',
        timeout: 25000,
      });
      expect(second.status).not.toBe(0);
      expect(sha(active)).toBe(before);
    } finally {
      rmSync(f.repo, { recursive: true, force: true });
    }
  }, 60000);
  it('rejects traversal candidate identifiers before touching the live build', () => {
    const f = fixture();
    const active = join(f.app, 'dist', 'main.cjs');
    const before = sha(active);
    try {
      const result = spawnSync(process.execPath, [f.script, '--candidate-id', '../outside'], {
        cwd: f.repo,
        encoding: 'utf8',
        timeout: 25000,
      });
      expect(result.status).not.toBe(0);
      expect(sha(active)).toBe(before);
    } finally {
      rmSync(f.repo, { recursive: true, force: true });
    }
  }, 30000);
  it('rejects an altered bundle and unlisted artifacts during independent manifest verification', () => {
    const f = fixture();
    const id = 'test-' + randomUUID();
    const candidate = join(f.repo, '.agent', 'repair-builds', id, 'dist');
    const verify = resolve(root, 'scripts/verify-native-repair-build.mjs');
    try {
      expect(
        spawnSync(process.execPath, [f.script, '--candidate-id', id], {
          cwd: f.repo,
          encoding: 'utf8',
          timeout: 25000,
        }).status,
      ).toBe(0);
      const digest = sha(join(candidate, 'manifest.json'));
      const run = () =>
        spawnSync(process.execPath, [verify, candidate, digest], {
          encoding: 'utf8',
          timeout: 10000,
        });
      expect(run().status).toBe(0);
      writeFileSync(join(candidate, 'unexpected.js'), 'unexpected');
      expect(run().status).not.toBe(0);
      rmSync(join(candidate, 'unexpected.js'));
      writeFileSync(join(candidate, 'main.cjs'), 'tampered');
      expect(run().status).not.toBe(0);
    } finally {
      rmSync(f.repo, { recursive: true, force: true });
    }
  }, 60000);

  it('external artifact transaction restores a reviewed build after a failed candidate health check', () => {
    const f = fixture();
    const id = 'test-' + randomUUID();
    const candidate = join(f.repo, '.agent', 'repair-builds', id, 'dist');
    const active = join(f.app, 'dist');
    const original = sha(join(active, 'main.cjs'));
    const module = resolve(root, 'scripts/native-repair-transaction.mjs');
    try {
      expect(
        spawnSync(process.execPath, [f.script, '--candidate-id', id], {
          cwd: f.repo,
          encoding: 'utf8',
          timeout: 25000,
        }).status,
      ).toBe(0);
      const digest = sha(join(candidate, 'manifest.json'));
      const code =
        "import { pathToFileURL } from 'node:url'; const [m, active, candidate, digest] = process.argv.slice(1); const { promoteReviewedArtifacts } = await import(pathToFileURL(m)); let starts=0, stops=0; const result=await promoteReviewedArtifacts({active,candidate,digest,stop:async()=>{stops++;return true},start:async()=>{starts++;return true},healthy:async()=>starts>1}); console.log(JSON.stringify({...result,starts,stops}));";
      const run = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', code, module, active, candidate, digest],
        { encoding: 'utf8', timeout: 25000 },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({ status: 'rolled_back', starts: 2, stops: 2 });
      expect(sha(join(active, 'main.cjs'))).toBe(original);
      expect(sha(join(candidate, 'manifest.json'))).toBe(digest);
    } finally {
      rmSync(f.repo, { recursive: true, force: true });
    }
  }, 60000);
});
