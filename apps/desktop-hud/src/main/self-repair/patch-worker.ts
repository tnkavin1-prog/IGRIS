import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { assertRepairScope, resolveRepairFile } from './repair-integrity.js';
import type { ApprovalDecision, RepairProposal } from './types.js';

export interface PatchWorkerResult {
  proposalId: string;
  candidateRoot: string;
  appliedFiles: Array<{ file: string; sha256: string }>;
  appliedAt: string;
}

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export class IsolatedPatchWorker {
  public applyToCandidate(
    proposal: RepairProposal,
    approval: ApprovalDecision,
    candidateRoot: string,
  ): PatchWorkerResult {
    if (!approval.approved || !approval.consumed || approval.proposalId !== proposal.proposalId) {
      throw new Error('IsolatedPatchWorker requires a validated proposal approval.');
    }

    assertRepairScope(proposal);
    const appliedFiles: Array<{ file: string; sha256: string }> = [];
    const targets = new Set<string>();
    const planned = proposal.proposedModifications.map((mod) => {
      if (!approval.scopeFiles.includes(mod.file)) {
        throw new Error(`Modification target "${mod.file}" is outside approved scope.`);
      }
      const target = resolveRepairFile(candidateRoot, mod.file);
      const targetKey = process.platform === 'win32' ? target.toLowerCase() : target;
      if (targets.has(targetKey)) throw new Error(`Duplicate candidate target: ${mod.file}`);
      targets.add(targetKey);
      if (mod.expectedSha256) {
        if (!existsSync(target)) throw new Error(`Missing expected-hash source: ${mod.file}`);
        const current = sha256(readFileSync(target));
        if (current !== mod.expectedSha256) {
          throw new Error(`Stale candidate file hash for ${mod.file}`);
        }
      }
      if (typeof mod.content !== 'string') {
        throw new Error(`Missing replacement content for ${mod.file}`);
      }
      return { file: mod.file, target, content: mod.content };
    });
    // All paths, content and source hashes must pass before any file is written.
    for (const mod of planned) {
      mkdirSync(dirname(mod.target), { recursive: true });
      const tmp = `${mod.target}.${Date.now()}.tmp`;
      writeFileSync(tmp, mod.content, 'utf8');
      renameSync(tmp, mod.target);
      appliedFiles.push({ file: mod.file, sha256: sha256(readFileSync(mod.target)) });
    }

    return {
      proposalId: proposal.proposalId,
      candidateRoot: resolve(candidateRoot),
      appliedFiles,
      appliedAt: new Date().toISOString(),
    };
  }
}
