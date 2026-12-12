import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RepairApprovalGateway } from '../../../apps/desktop-hud/src/main/self-repair/approval-gateway.js';
import { IsolatedPatchWorker } from '../../../apps/desktop-hud/src/main/self-repair/patch-worker.js';
import { DeploymentSupervisor } from '../../../apps/desktop-hud/src/main/self-repair/deployment-supervisor.js';
import type {
  RepairProposal,
  VerificationResult,
} from '../../../apps/desktop-hud/src/main/self-repair/types.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const proposal = (): RepairProposal => ({
  proposalId: 'proposal-one',
  incidentId: 'incident-one',
  confirmedOrSuspectedCause: 'fixture only',
  supportingEvidence: [],
  proposedModifications: [
    { file: 'hud.txt', summary: 'fixture', content: 'candidate', expectedSha256: hash('original') },
  ],
  affectedFiles: ['hud.txt'],
  riskLevel: 'low',
  expectedBehavior: 'fixture',
  requiredTests: [],
  restartRequired: true,
  recoveryPlan: 'restore fixture',
  selfModificationRestricted: false,
  createdAt: new Date().toISOString(),
});
const verification = (p: RepairProposal): VerificationResult => ({
  proposalId: p.proposalId,
  proposalSha256: hash(JSON.stringify(p)),
  candidateFiles: p.proposedModifications
    .map((mod) => ({ file: mod.file, sha256: hash(mod.content!) }))
    .sort((a, b) => a.file.localeCompare(b.file)),
  verified: true,
  failures: [],
  durationMs: 0,
  failureReproducedBeforePatch: true,
  patchAddressesCause: true,
  regressionPassed: true,
  relatedFunctionalityPassed: true,
  typecheckPassed: true,
  lintPassed: true,
  buildPassed: true,
  runtimeHealthPassed: true,
});

describe('Self-repair safety gates', () => {
  let root: string;
  let active: string;
  let candidate: string;
  let backups: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'igris-repair-gates-'));
    active = join(root, 'active');
    candidate = join(root, 'candidate');
    backups = join(root, 'backups');
    mkdirSync(active);
    mkdirSync(candidate);
    writeFileSync(join(active, 'hud.txt'), 'original');
    writeFileSync(join(candidate, 'hud.txt'), 'original');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('rejects replacement content changed after approval', () => {
    const p = proposal();
    const gateway = new RepairApprovalGateway();
    const a = gateway.approve(p, { approvedBy: 'user' });
    p.proposedModifications[0]!.content = 'different content';
    expect(() => gateway.validateAndConsume(p, a.approvalId)).toThrow(/proposal|content|digest/i);
  });

  it('does not let callers mutate the stored approval decision', () => {
    const p = proposal();
    const gateway = new RepairApprovalGateway();
    const a = gateway.approve(p, { approvedBy: 'user' });
    try {
      a.scopeFiles.push('unapproved.txt');
    } catch {
      /* immutable is valid */
    }
    const checked = gateway.validateAndConsume(p, a.approvalId);
    expect(checked.scopeFiles).toEqual(['hud.txt']);
    expect(() => gateway.validateAndConsume(p, a.approvalId)).toThrow(/consumed/i);
  });

  it('requires operator approval for actual protected-file modifications', () => {
    const p = proposal();
    const file = 'apps/desktop-hud/src/main/self-repair/approval-gateway.ts';
    p.proposedModifications[0]!.file = file;
    p.affectedFiles = [file];
    p.selfModificationRestricted = false;
    expect(() => new RepairApprovalGateway().approve(p, { approvedBy: 'user' })).toThrow(
      /operator|protected/i,
    );
  });

  it('rejects missing expected-hash source without creating it', () => {
    const p = proposal();
    p.proposedModifications[0]!.file = 'missing.txt';
    p.affectedFiles = ['missing.txt'];
    const gateway = new RepairApprovalGateway();
    const a = gateway.approve(p, { approvedBy: 'user' });
    expect(() =>
      new IsolatedPatchWorker().applyToCandidate(
        p,
        gateway.validateAndConsume(p, a.approvalId),
        candidate,
      ),
    ).toThrow(/missing|hash|source/i);
    expect(existsSync(join(candidate, 'missing.txt'))).toBe(false);
  });

  it('preflights every modification before making any candidate changes', () => {
    const p = proposal();
    p.proposedModifications.push({
      file: 'missing.txt',
      summary: 'fixture',
      content: 'new',
      expectedSha256: hash('missing'),
    });
    p.affectedFiles.push('missing.txt');
    const gateway = new RepairApprovalGateway();
    const a = gateway.approve(p, { approvedBy: 'user' });
    expect(() =>
      new IsolatedPatchWorker().applyToCandidate(
        p,
        gateway.validateAndConsume(p, a.approvalId),
        candidate,
      ),
    ).toThrow();
    expect(readFileSync(join(candidate, 'hud.txt'), 'utf8')).toBe('original');
  });

  async function deploy(p: RepairProposal, v: VerificationResult, stop: boolean) {
    writeFileSync(join(candidate, 'hud.txt'), 'candidate');
    return new DeploymentSupervisor(active, backups, {
      stopActiveApp: async () => stop,
      startCandidateApp: async () => true,
      checkStartupHealth: async () => true,
      runSmokeTests: async () => true,
    }).deployCandidate({
      proposal: p,
      verification: v,
      candidateRoot: candidate,
      activeVersionBefore: 'a',
      candidateVersion: 'b',
    });
  }

  it('rejects failed shutdown without mutating active files', async () => {
    const p = proposal();
    expect((await deploy(p, verification(p), false)).status).toBe('rejected');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('original');
  });

  it('rejects verification for a different proposal', async () => {
    const p = proposal();
    expect((await deploy(p, { ...verification(p), proposalId: 'another' }, true)).status).toBe(
      'rejected',
    );
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('original');
  });

  it('rejects a stale active source before stopping the app', async () => {
    writeFileSync(join(active, 'hud.txt'), 'concurrent edit');
    const p = proposal();
    expect((await deploy(p, verification(p), true)).status).toBe('rejected');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('concurrent edit');
  });
  it('rejects a candidate whose bytes differ from the approved replacement', async () => {
    const p = proposal();
    writeFileSync(join(candidate, 'hud.txt'), 'changed candidate');
    const stop = async () => {
      throw new Error('must reject before stopping');
    };
    const result = await new DeploymentSupervisor(active, backups, {
      stopActiveApp: stop,
      startCandidateApp: async () => true,
      checkStartupHealth: async () => true,
      runSmokeTests: async () => true,
    }).deployCandidate({
      proposal: p,
      verification: verification(p),
      candidateRoot: candidate,
      activeVersionBefore: 'a',
      candidateVersion: 'b',
    });
    expect(result.status).toBe('rejected');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('original');
  });
  it('rejects an affected file not present in the approved modifications', async () => {
    const p = proposal();
    p.affectedFiles.push('extra.txt');
    writeFileSync(join(active, 'extra.txt'), 'preserve');
    writeFileSync(join(candidate, 'extra.txt'), 'unexpected replacement');
    expect((await deploy(p, verification(p), true)).status).toBe('rejected');
    expect(readFileSync(join(active, 'extra.txt'), 'utf8')).toBe('preserve');
  });
  it('rejects traversal paths before making backups or stopping the application', async () => {
    const p = proposal();
    p.proposedModifications[0]!.file = '../outside.txt';
    p.proposedModifications[0]!.expectedSha256 = hash('outside');
    p.affectedFiles = ['../outside.txt'];
    writeFileSync(join(root, 'outside.txt'), 'outside');
    expect((await deploy(p, verification(p), true)).status).toBe('rejected');
    expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('outside');
  });
  it('rejects candidate changes during shutdown without overwriting active source', async () => {
    const p = proposal();
    writeFileSync(join(candidate, 'hud.txt'), 'candidate');
    const result = await new DeploymentSupervisor(active, backups, {
      stopActiveApp: async () => {
        writeFileSync(join(candidate, 'hud.txt'), 'changed during stop');
        return true;
      },
      startCandidateApp: async () => true,
      checkStartupHealth: async () => true,
      runSmokeTests: async () => true,
    }).deployCandidate({
      proposal: p,
      verification: verification(p),
      candidateRoot: candidate,
      activeVersionBefore: 'a',
      candidateVersion: 'b',
    });
    expect(result.status).toBe('rejected');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('original');
  });

  it('deploys only the exact verified candidate in the disposable fixture', async () => {
    const p = proposal();
    expect((await deploy(p, verification(p), true)).status).toBe('deployed');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('candidate');
  });
  it('rejects an altered proposal even when the proposal ID matches', async () => {
    const p = proposal();
    const v = verification(p);
    p.expectedBehavior = 'changed after verification';
    expect((await deploy(p, v, true)).status).toBe('rejected');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('original');
  });
  it('restores the original source when candidate startup throws after mutation', async () => {
    const p = proposal();
    writeFileSync(join(candidate, 'hud.txt'), 'candidate');
    let starts = 0;
    const result = await new DeploymentSupervisor(active, backups, {
      stopActiveApp: async () => true,
      startCandidateApp: async () => {
        if (++starts === 1) throw new Error('candidate launch failed');
        return true;
      },
      checkStartupHealth: async () => true,
      runSmokeTests: async () => true,
    }).deployCandidate({
      proposal: p,
      verification: verification(p),
      candidateRoot: candidate,
      activeVersionBefore: 'a',
      candidateVersion: 'b',
    });
    expect(result.status).toBe('rolled_back');
    expect(result.rollbackPerformed).toBe(true);
    expect(starts).toBe(2);
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('original');
  });

  it('does not overwrite candidate files if shutdown cannot be confirmed for rollback', async () => {
    const p = proposal();
    writeFileSync(join(candidate, 'hud.txt'), 'candidate');
    let stops = 0;
    const result = await new DeploymentSupervisor(active, backups, {
      stopActiveApp: async () => ++stops === 1,
      startCandidateApp: async () => true,
      checkStartupHealth: async () => true,
      runSmokeTests: async () => false,
    }).deployCandidate({
      proposal: p,
      verification: verification(p),
      candidateRoot: candidate,
      activeVersionBefore: 'a',
      candidateVersion: 'b',
    });
    expect(result.status).toBe('recovery_required');
    expect(result.rollbackPerformed).toBe(false);
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('candidate');
    expect(existsSync(result.backupManifestPath)).toBe(true);
  });

  it('preserves an unexpected concurrent edit during rollback', async () => {
    const p = proposal();
    writeFileSync(join(candidate, 'hud.txt'), 'candidate');
    const result = await new DeploymentSupervisor(active, backups, {
      stopActiveApp: async () => true,
      startCandidateApp: async () => true,
      checkStartupHealth: async () => true,
      runSmokeTests: async () => {
        writeFileSync(join(active, 'hud.txt'), 'user edit');
        return false;
      },
    }).deployCandidate({
      proposal: p,
      verification: verification(p),
      candidateRoot: candidate,
      activeVersionBefore: 'a',
      candidateVersion: 'b',
    });
    expect(result.status).toBe('recovery_required');
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('user edit');
  });

  it('external rollback rejects a traversal manifest without touching any other file', () => {
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'preserve');
    mkdirSync(backups);
    const manifest = join(backups, 'manifest.json');
    writeFileSync(
      manifest,
      JSON.stringify({
        deploymentId: 'fixture',
        entries: [
          {
            relPath: '../outside.txt',
            existed: false,
            sha256: null,
            backupBlobPath: null,
            candidateSha256: hash('preserve'),
          },
        ],
      }),
    );
    const result = spawnSync(
      process.execPath,
      [resolve('scripts/igris-supervisor.mjs'), '--rollback', manifest, '--root', active],
      { encoding: 'utf8', timeout: 10000 },
    );
    expect(result.status).not.toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('preserve');
  });

  it('external rollback preflights all backup bytes before restoring any entry', () => {
    mkdirSync(join(backups, 'files'), { recursive: true });
    writeFileSync(join(active, 'hud.txt'), 'candidate');
    writeFileSync(join(active, 'other.txt'), 'other candidate');
    const blob = join(backups, 'files', 'hud.txt');
    writeFileSync(blob, 'original');
    const manifest = join(backups, 'manifest.json');
    writeFileSync(
      manifest,
      JSON.stringify({
        deploymentId: 'fixture',
        entries: [
          {
            relPath: 'hud.txt',
            existed: true,
            sha256: hash('original'),
            backupBlobPath: blob,
            candidateSha256: hash('candidate'),
          },
          {
            relPath: 'other.txt',
            existed: true,
            sha256: hash('other original'),
            backupBlobPath: join(backups, 'files', 'other.txt'),
            candidateSha256: hash('other candidate'),
          },
        ],
      }),
    );
    const result = spawnSync(
      process.execPath,
      [resolve('scripts/igris-supervisor.mjs'), '--rollback', manifest, '--root', active],
      { encoding: 'utf8', timeout: 10000 },
    );
    expect(result.status).not.toBe(0);
    expect(readFileSync(join(active, 'hud.txt'), 'utf8')).toBe('candidate');
    expect(readFileSync(join(active, 'other.txt'), 'utf8')).toBe('other candidate');
  });
});
