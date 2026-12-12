import { randomUUID } from 'node:crypto';
import type { DiagnosisResult, EvidenceBundle, RepairProposal } from './types.js';

const PROTECTED_SELF_REPAIR_PATHS = [
  'self-repair/',
  'approval-gateway',
  'deployment-supervisor',
  'igris-supervisor',
  'control-auth',
  'execution-guard',
  'command-policy',
];

export function touchesProtectedControlSurface(files: string[]): boolean {
  return files.some((f) => {
    const norm = f.replace(/\\/g, '/').toLowerCase();
    return PROTECTED_SELF_REPAIR_PATHS.some((marker) => norm.includes(marker));
  });
}

export class RepairPlanner {
  public createProposal(input: {
    diagnosis: DiagnosisResult;
    evidence: EvidenceBundle;
    modifications: RepairProposal['proposedModifications'];
    expectedBehavior: string;
    requiredTests?: string[];
    restartRequired?: boolean;
  }): RepairProposal {
    const affectedFiles = Array.from(
      new Set(input.modifications.map((m) => m.file).filter(Boolean)),
    );
    const selfModificationRestricted = touchesProtectedControlSurface(affectedFiles);
    const riskLevel: RepairProposal['riskLevel'] =
      selfModificationRestricted || affectedFiles.length > 4
        ? 'high'
        : affectedFiles.length > 1
          ? 'medium'
          : 'low';

    return {
      proposalId: `prop_${Date.now()}_${randomUUID().slice(0, 6)}`,
      incidentId: input.diagnosis.incidentId,
      confirmedOrSuspectedCause: input.diagnosis.selectedHypothesis.title,
      supportingEvidence: input.diagnosis.selectedHypothesis.supportingEvidence,
      proposedModifications: input.modifications,
      affectedFiles,
      riskLevel,
      expectedBehavior: input.expectedBehavior,
      requiredTests: input.requiredTests ?? ['typecheck', 'lint', 'unit'],
      restartRequired: input.restartRequired ?? true,
      recoveryPlan:
        'Restore verified pre-deployment backup via external deployment supervisor if startup health or smoke checks fail.',
      selfModificationRestricted,
      createdAt: new Date().toISOString(),
    };
  }
}
