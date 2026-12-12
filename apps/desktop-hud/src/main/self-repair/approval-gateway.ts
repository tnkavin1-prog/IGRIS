import { createHash, randomUUID } from 'node:crypto';
import { touchesProtectedControlSurface } from './repair-planner.js';
import type { ApprovalDecision, RepairProposal } from './types.js';

function digestProposal(proposal: RepairProposal): string {
  return createHash('sha256').update(JSON.stringify(proposal)).digest('hex');
}

function copyDecision(decision: ApprovalDecision): ApprovalDecision {
  return { ...decision, scopeFiles: [...decision.scopeFiles] };
}

function requiresOperator(proposal: RepairProposal): boolean {
  return (
    proposal.selfModificationRestricted ||
    touchesProtectedControlSurface([
      ...proposal.affectedFiles,
      ...proposal.proposedModifications.map((mod) => mod.file),
    ])
  );
}

export class RepairApprovalGateway {
  private readonly decisions = new Map<string, { decision: ApprovalDecision; digest: string }>();

  public approve(
    proposal: RepairProposal,
    options: {
      approvedBy: 'user' | 'operator';
      ttlMs?: number;
      allowSelfModification?: boolean;
    },
  ): ApprovalDecision {
    if (
      requiresOperator(proposal) &&
      !(options.approvedBy === 'operator' && options.allowSelfModification)
    ) {
      throw new Error(
        'Proposal modifies self-repair, approval, or supervisor controls and requires explicit separate operator approval.',
      );
    }

    const ttlMs = Math.max(10_000, Math.min(options.ttlMs ?? 30 * 60 * 1000, 24 * 60 * 60 * 1000));
    const now = Date.now();
    const decision: ApprovalDecision = {
      approvalId: `appr_${now}_${randomUUID().slice(0, 6)}`,
      proposalId: proposal.proposalId,
      approved: true,
      approvedBy: options.approvedBy,
      scopeFiles: [...proposal.affectedFiles],
      allowsSelfModification: Boolean(options.allowSelfModification),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      consumed: false,
    };
    this.decisions.set(decision.approvalId, { decision, digest: digestProposal(proposal) });
    return copyDecision(decision);
  }

  public validateAndConsume(proposal: RepairProposal, approvalId: string): ApprovalDecision {
    const record = this.decisions.get(approvalId);
    if (!record) {
      throw new Error(`Unknown repair approval ID: ${approvalId}`);
    }
    const { decision, digest } = record;
    if (!decision.approved) {
      throw new Error(`Repair approval ${approvalId} is denied.`);
    }
    if (decision.consumed) {
      throw new Error(`Repair approval ${approvalId} has already been consumed.`);
    }
    if (decision.proposalId !== proposal.proposalId) {
      throw new Error(`Repair approval ${approvalId} is bound to a different proposal.`);
    }
    if (digestProposal(proposal) !== digest) {
      throw new Error('Repair proposal content changed after approval.');
    }
    if (Date.now() > Date.parse(decision.expiresAt)) {
      throw new Error(`Repair approval ${approvalId} has expired.`);
    }
    if (
      requiresOperator(proposal) &&
      !(decision.approvedBy === 'operator' && decision.allowsSelfModification)
    ) {
      throw new Error('Self-modification scope is not authorized by this approval.');
    }
    for (const file of proposal.affectedFiles) {
      if (!decision.scopeFiles.includes(file)) {
        throw new Error(`File "${file}" is outside approved repair scope.`);
      }
    }
    decision.consumed = true;
    return copyDecision(decision);
  }
}
