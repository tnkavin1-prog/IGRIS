import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { DeploymentResult, RepairProposal, VerificationResult } from './types.js';
import {
  assertRepairScope,
  resolveRepairFile,
  verifyCandidateSnapshot,
} from './repair-integrity.js';

export interface SupervisorRuntimeHooks {
  stopActiveApp: () => Promise<boolean>;
  startCandidateApp: () => Promise<boolean>;
  checkStartupHealth: () => Promise<boolean>;
  runSmokeTests: () => Promise<boolean>;
}

interface BackupEntry {
  relPath: string;
  existed: boolean;
  sha256: string | null;
  backupBlobPath: string | null;
  candidateSha256: string;
}

const PROTECTED_USER_DATA_PATTERNS = [
  '.env',
  'control-token',
  'gemini-api-key.enc',
  'jarvis-memory',
  'user-preferences',
];

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function isProtectedUserDataPath(relPath: string): boolean {
  const low = relPath.replace(/\\/g, '/').toLowerCase();
  return PROTECTED_USER_DATA_PATTERNS.some((p) => low.includes(p));
}

export class DeploymentSupervisor {
  constructor(
    private readonly activeRoot: string,
    private readonly backupsDir: string,
    private readonly hooks: SupervisorRuntimeHooks,
  ) {}

  public async deployCandidate(input: {
    proposal: RepairProposal;
    verification: VerificationResult;
    candidateRoot: string;
    activeVersionBefore: string;
    candidateVersion: string;
  }): Promise<DeploymentResult> {
    input = structuredClone(input);
    const deploymentId = `dep_${Date.now()}_${randomUUID().slice(0, 6)}`;

    const reject = (report: string, backupManifestPath = ''): DeploymentResult => {
      return {
        deploymentId,
        proposalId: input.proposal.proposalId,
        status: 'rejected',
        activeVersionBefore: input.activeVersionBefore,
        candidateVersion: input.candidateVersion,
        backupManifestPath,
        healthCheckPassed: false,
        smokeTestPassed: false,
        rollbackPerformed: false,
        report,
      };
    };
    const verification = input.verification;
    if (
      !verification.verified ||
      verification.proposalId !== input.proposal.proposalId ||
      !verification.failureReproducedBeforePatch ||
      !verification.patchAddressesCause ||
      !verification.regressionPassed ||
      !verification.relatedFunctionalityPassed ||
      !verification.typecheckPassed ||
      !verification.lintPassed ||
      !verification.buildPassed ||
      !verification.runtimeHealthPassed ||
      verification.failures.length !== 0
    ) {
      return reject('Deployment blocked: incomplete or mismatched verification.');
    }
    const baseline = new Map<string, string | null>();
    const checkCandidate = () => {
      assertRepairScope(input.proposal);
      verifyCandidateSnapshot(
        input.proposal,
        input.candidateRoot,
        verification.proposalSha256,
        verification.candidateFiles,
      );
    };
    const checkActive = (initial: boolean) => {
      for (const mod of input.proposal.proposedModifications) {
        const current = resolveRepairFile(this.activeRoot, mod.file);
        const currentHash = existsSync(current) ? sha256File(current) : null;
        if (initial) {
          if (mod.expectedSha256 !== undefined && currentHash !== mod.expectedSha256) {
            throw new Error('Stale active source: ' + mod.file);
          }
          baseline.set(mod.file, currentHash);
        } else if (currentHash !== baseline.get(mod.file)) {
          throw new Error('Active source changed after preflight: ' + mod.file);
        }
      }
    };
    try {
      checkCandidate();
      checkActive(true);
    } catch (error) {
      return reject(
        'Deployment blocked: ' +
          (error instanceof Error ? error.message : 'integrity check failed.'),
      );
    }

    // 1. Snapshot active files with SHA-256 verification before stopping or mutating
    const backupDir = join(this.backupsDir, deploymentId);
    const blobDir = join(backupDir, 'files');
    mkdirSync(blobDir, { recursive: true });

    const backupEntries: BackupEntry[] = [];
    for (const relPath of input.proposal.affectedFiles) {
      if (isProtectedUserDataPath(relPath)) {
        throw new Error(`Refusing to overwrite protected user data/credential file: ${relPath}`);
      }
      const activeFile = resolveRepairFile(this.activeRoot, relPath);
      const candidateSha256 = verification.candidateFiles.find(
        (file) => file.file === relPath,
      )!.sha256;
      const existed = existsSync(activeFile);
      if (existed) {
        const blobPath = join(blobDir, relPath);
        mkdirSync(dirname(blobPath), { recursive: true });
        copyFileSync(activeFile, blobPath);
        const origSha = sha256File(activeFile);
        const bakSha = sha256File(blobPath);
        if (origSha !== bakSha) {
          throw new Error(`Pre-deployment backup verification failed for ${relPath}`);
        }
        backupEntries.push({
          relPath,
          existed: true,
          sha256: bakSha,
          backupBlobPath: blobPath,
          candidateSha256,
        });
      } else {
        backupEntries.push({
          relPath,
          existed: false,
          sha256: null,
          backupBlobPath: null,
          candidateSha256,
        });
      }
    }

    const backupManifestPath = join(backupDir, 'manifest.json');
    writeFileSync(
      backupManifestPath,
      JSON.stringify(
        {
          deploymentId,
          proposalId: input.proposal.proposalId,
          activeVersionBefore: input.activeVersionBefore,
          candidateVersion: input.candidateVersion,
          createdAt: new Date().toISOString(),
          entries: backupEntries,
        },
        null,
        2,
      ),
      'utf8',
    );

    const recoveryRequired = (report: string, rollbackPerformed = false): DeploymentResult => ({
      ...reject(report, backupManifestPath),
      status: 'recovery_required',
      rollbackPerformed,
    });
    const safeHook = async (hook: () => Promise<boolean>): Promise<boolean> => {
      try {
        return (await hook()) === true;
      } catch {
        return false;
      }
    };

    // 2. Confirm shutdown before touching active files.
    if (!(await safeHook(this.hooks.stopActiveApp))) {
      return reject('Deployment blocked: active application did not stop.', backupManifestPath);
    }
    try {
      checkCandidate();
      checkActive(false);
    } catch (error) {
      if (!(await safeHook(this.hooks.startCandidateApp))) {
        return recoveryRequired(
          'Preflight failed and the original application could not restart. Source is unchanged.',
        );
      }
      return reject(
        'Deployment blocked after shutdown: ' +
          (error instanceof Error ? error.message : 'integrity check failed.'),
        backupManifestPath,
      );
    }

    // Keep an exact journal of swaps that completed. A failed write must not
    // cause rollback to overwrite unrelated or subsequently modified files.
    const applied: BackupEntry[] = [];
    let startupAttempted = false;
    let healthCheckPassed = false;
    let smokeTestPassed = false;
    let failure = 'Candidate did not pass runtime checks.';
    try {
      for (const entry of backupEntries) {
        const dst = resolveRepairFile(this.activeRoot, entry.relPath);
        const actual = existsSync(dst) ? sha256File(dst) : null;
        if (actual !== entry.sha256) throw new Error('Active source changed: ' + entry.relPath);
        const approved = input.proposal.proposedModifications.find(
          (mod) => mod.file === entry.relPath,
        )!;
        const tmp = dst + '.' + deploymentId + '.tmp';
        mkdirSync(dirname(dst), { recursive: true });
        try {
          writeFileSync(tmp, approved.content!, { encoding: 'utf8', flag: 'wx' });
          renameSync(tmp, dst);
        } finally {
          if (existsSync(tmp)) unlinkSync(tmp);
        }
        applied.push(entry);
      }
      startupAttempted = true;
      const started = await safeHook(this.hooks.startCandidateApp);
      healthCheckPassed = started && (await safeHook(this.hooks.checkStartupHealth));
      smokeTestPassed = healthCheckPassed && (await safeHook(this.hooks.runSmokeTests));
    } catch (error) {
      failure = error instanceof Error ? error.message : 'Candidate swap failed.';
    }
    if (!healthCheckPassed || !smokeTestPassed) {
      if (startupAttempted && !(await safeHook(this.hooks.stopActiveApp))) {
        return recoveryRequired(
          'Candidate shutdown is unconfirmed; no rollback was attempted. Verified backup retained.',
        );
      }
      try {
        await this.rollback(applied, blobDir);
      } catch {
        return recoveryRequired(
          'Rollback integrity or write check failed. Preserve current files and inspect the recovery manifest.',
        );
      }
      if (
        !(await safeHook(this.hooks.startCandidateApp)) ||
        !(await safeHook(this.hooks.checkStartupHealth))
      ) {
        return recoveryRequired(
          'Original files restored, but original application health could not be verified.',
          true,
        );
      }
      return {
        ...reject(
          failure + ' Original files restored and startup health verified.',
          backupManifestPath,
        ),
        status: 'rolled_back',
        healthCheckPassed,
        smokeTestPassed,
        rollbackPerformed: true,
      };
    }

    return {
      deploymentId,
      proposalId: input.proposal.proposalId,
      status: 'deployed',
      activeVersionBefore: input.activeVersionBefore,
      candidateVersion: input.candidateVersion,
      backupManifestPath,
      healthCheckPassed: true,
      smokeTestPassed: true,
      rollbackPerformed: false,
      report: `Candidate ${input.candidateVersion} deployed and passed startup health & smoke checks.`,
    };
  }

  private async rollback(entries: BackupEntry[], blobDir: string): Promise<void> {
    // Validate every destination and backup before performing any restore.
    const planned = entries.map((entry) => {
      const dst = resolveRepairFile(this.activeRoot, entry.relPath);
      const actual = existsSync(dst) ? sha256File(dst) : null;
      if (actual !== entry.candidateSha256) throw new Error('Rollback conflict: ' + entry.relPath);
      let blob: string | undefined;
      if (entry.existed) {
        blob = resolveRepairFile(blobDir, entry.relPath);
        if (!existsSync(blob) || sha256File(blob) !== entry.sha256)
          throw new Error('Backup missing or corrupted: ' + entry.relPath);
      }
      return { entry, dst, blob };
    });
    for (const { entry, dst, blob } of planned) {
      if (!existsSync(dst) || sha256File(dst) !== entry.candidateSha256)
        throw new Error('Rollback conflict: ' + entry.relPath);
      if (blob) {
        const tmp = dst + '.' + randomUUID() + '.rollback.tmp';
        try {
          copyFileSync(blob, tmp);
          if (sha256File(tmp) !== entry.sha256) throw new Error('Backup changed during restore.');
          renameSync(tmp, dst);
        } finally {
          if (existsSync(tmp)) unlinkSync(tmp);
        }
      } else {
        unlinkSync(dst);
      }
    }
  }
}
