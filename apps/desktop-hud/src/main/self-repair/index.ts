export * from './types.js';
export * from './incident-recorder.js';
export * from './evidence-collector.js';
export * from './diagnostic-engine.js';
export * from './repair-planner.js';
export * from './approval-gateway.js';
export * from './patch-worker.js';
export * from './independent-verifier.js';
export * from './repair-knowledge-store.js';
export * from './deployment-supervisor.js';

import { join } from 'node:path';
import { IncidentRecorder } from './incident-recorder.js';
import { EvidenceCollector, type EvidenceCollectorOptions } from './evidence-collector.js';
import {
  DiagnosticEngine,
  type DiagnosticModelAdapter,
  type HypothesisProbe,
} from './diagnostic-engine.js';
import { RepairPlanner } from './repair-planner.js';
import { RepairApprovalGateway } from './approval-gateway.js';
import { IsolatedPatchWorker } from './patch-worker.js';
import { IndependentVerifier, type VerifierHooks } from './independent-verifier.js';
import { RepairKnowledgeStore } from './repair-knowledge-store.js';
import { DeploymentSupervisor, type SupervisorRuntimeHooks } from './deployment-supervisor.js';
import type {
  ApprovalDecision,
  DeploymentResult,
  DiagnosisResult,
  EvidenceBundle,
  IncidentReport,
  RepairProposal,
  VerificationResult,
} from './types.js';

export class SelfRepairCoordinator {
  public readonly recorder: IncidentRecorder;
  public readonly collector: EvidenceCollector;
  public readonly diagnostic: DiagnosticEngine;
  public readonly planner: RepairPlanner;
  public readonly approvals: RepairApprovalGateway;
  public readonly worker: IsolatedPatchWorker;
  public readonly knowledge: RepairKnowledgeStore;

  constructor(options: {
    projectRoot: string;
    logsDir: string;
    agentDir?: string;
    reproducer?: EvidenceCollectorOptions['reproducer'];
    settingsProvider?: EvidenceCollectorOptions['settingsProvider'];
    probe?: HypothesisProbe;
    modelAdapter?: DiagnosticModelAdapter;
  }) {
    const agentDir = options.agentDir ?? join(options.projectRoot, '.agent');
    this.recorder = new IncidentRecorder(join(agentDir, 'diagnostics'));
    this.collector = new EvidenceCollector({
      projectRoot: options.projectRoot,
      logsDir: options.logsDir,
      reproducer: options.reproducer,
      settingsProvider: options.settingsProvider,
    });
    this.diagnostic = new DiagnosticEngine(options.probe, options.modelAdapter);
    this.planner = new RepairPlanner();
    this.approvals = new RepairApprovalGateway();
    this.worker = new IsolatedPatchWorker();
    this.knowledge = new RepairKnowledgeStore(
      join(agentDir, 'verification', 'repair-knowledge.json'),
    );
  }

  public async analyzeIncident(input: {
    source: IncidentReport['source'];
    summary: string;
    rawTranscript?: string;
    failedOperation?: string;
    errorMessage?: string;
    stackTrace?: string;
  }): Promise<{
    incident: IncidentReport;
    evidence: EvidenceBundle;
    diagnosis: DiagnosisResult;
  }> {
    const incident = this.recorder.record(input);
    const evidence = await this.collector.collect(incident);
    const diagnosis = await this.diagnostic.diagnose(incident, evidence);
    return { incident, evidence, diagnosis };
  }

  public async executeApprovedRepair(input: {
    incident: IncidentReport;
    evidence: EvidenceBundle;
    diagnosis: DiagnosisResult;
    proposal: RepairProposal;
    approvalId: string;
    candidateRoot: string;
    verifierHooks: VerifierHooks;
    supervisorHooks?: SupervisorRuntimeHooks;
    activeRoot?: string;
    backupsDir?: string;
    activeVersionBefore?: string;
    candidateVersion?: string;
  }): Promise<{
    approval: ApprovalDecision;
    verification: VerificationResult;
    deployment?: DeploymentResult;
  }> {
    const started = Date.now();
    const proposal = structuredClone(input.proposal);
    const approval = this.approvals.validateAndConsume(proposal, input.approvalId);
    // Reproduce against the untouched baseline, never against already-patched source.
    let reproduced = false;
    try {
      reproduced = await input.verifierHooks.reproduceBeforePatch();
    } catch {
      /* Fail closed. */
    }
    if (reproduced) this.worker.applyToCandidate(proposal, approval, input.candidateRoot);

    const verifier = new IndependentVerifier(input.verifierHooks);
    const verification = await verifier.verify(proposal, input.candidateRoot, reproduced);

    let deployment: DeploymentResult | undefined;
    if (verification.verified && input.supervisorHooks && input.activeRoot && input.backupsDir) {
      const supervisor = new DeploymentSupervisor(
        input.activeRoot,
        input.backupsDir,
        input.supervisorHooks,
      );
      deployment = await supervisor.deployCandidate({
        proposal,
        verification,
        candidateRoot: input.candidateRoot,
        activeVersionBefore: input.activeVersionBefore ?? 'current',
        candidateVersion: input.candidateVersion ?? 'candidate',
      });
    }

    this.knowledge.recordRepairOutcome({
      category: input.incident.category,
      originDomain: input.evidence.originDomain,
      cause: input.diagnosis.selectedHypothesis.title,
      diagnosticProcedure: `Iterations=${input.diagnosis.iterations}; provider=${input.diagnosis.providerUsed}`,
      failedHypotheses: input.diagnosis.competingHypotheses
        .filter((h) => h.disconfirmingEvidence.length > 0)
        .map((h) => h.title),
      verifiedRepairSummary: verification.verified ? input.proposal.expectedBehavior : undefined,
      regressionTests: input.proposal.requiredTests,
      durationMs: Date.now() - started,
    });

    return { approval, verification, deployment };
  }
}
