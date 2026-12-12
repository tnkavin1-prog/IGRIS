export type IncidentCategory =
  | 'screen_reading'
  | 'live_connection'
  | 'hud_visibility'
  | 'svg_generation'
  | 'web_search'
  | 'web_images'
  | 'browser_action'
  | 'memory_pressure'
  | 'general';

export type IncidentOriginDomain =
  'source_defect' | 'network_error' | 'configuration_error' | 'permission_error' | 'provider_error';

export interface IncidentReport {
  id: string;
  reportedAt: string;
  source: 'voice' | 'text' | 'runtime' | 'watchdog';
  category: IncidentCategory;
  summary: string;
  rawTranscript?: string;
  failedOperation?: string;
  errorMessage?: string;
  stackTrace?: string;
}

export interface EvidenceBundle {
  incidentId: string;
  collectedAt: string;
  originDomain: IncidentOriginDomain;
  runtimeVersions: {
    node: string;
    platform: string;
    arch: string;
    appVersion?: string;
  };
  gitRevision?: string;
  recentModifications: string[];
  sanitizedLogs: Array<{ file: string; lines: string[] }>;
  sanitizedSettings: Record<string, unknown>;
  reproductionResult: {
    attempted: boolean;
    reproduced: boolean;
    details: string;
  };
  memoryUsageMb: number;
}

export interface DiagnosisHypothesis {
  id: string;
  title: string;
  originDomain: IncidentOriginDomain;
  suspectedFiles: string[];
  rationale: string;
  confidence: number; // 0..1
  supportingEvidence: string[];
  disconfirmingEvidence: string[];
  probeOutcome?: { tested: boolean; passed: boolean; note: string };
}

export interface DiagnosisResult {
  incidentId: string;
  selectedHypothesis: DiagnosisHypothesis;
  competingHypotheses: DiagnosisHypothesis[];
  iterations: number;
  confirmedCause: boolean;
  providerUsed: string;
}

export interface RepairProposal {
  proposalId: string;
  incidentId: string;
  confirmedOrSuspectedCause: string;
  supportingEvidence: string[];
  proposedModifications: Array<{
    file: string;
    summary: string;
    patch?: string;
    content?: string;
    expectedSha256?: string;
  }>;
  affectedFiles: string[];
  riskLevel: 'low' | 'medium' | 'high';
  expectedBehavior: string;
  requiredTests: string[];
  restartRequired: boolean;
  recoveryPlan: string;
  selfModificationRestricted: boolean;
  createdAt: string;
}

export interface ApprovalDecision {
  approvalId: string;
  proposalId: string;
  approved: boolean;
  approvedBy: 'user' | 'operator';
  scopeFiles: string[];
  allowsSelfModification: boolean;
  issuedAt: string;
  expiresAt: string;
  consumed: boolean;
}

export interface VerificationResult {
  proposalId: string;
  proposalSha256: string;
  candidateFiles: Array<{ file: string; sha256: string }>;
  verified: boolean;
  failureReproducedBeforePatch: boolean;
  patchAddressesCause: boolean;
  regressionPassed: boolean;
  relatedFunctionalityPassed: boolean;
  typecheckPassed: boolean;
  lintPassed: boolean;
  buildPassed: boolean;
  runtimeHealthPassed: boolean;
  failures: string[];
  durationMs: number;
}

export interface DeploymentResult {
  deploymentId: string;
  proposalId: string;
  status: 'deployed' | 'rolled_back' | 'rejected' | 'recovery_required';
  activeVersionBefore: string;
  candidateVersion: string;
  backupManifestPath: string;
  healthCheckPassed: boolean;
  smokeTestPassed: boolean;
  rollbackPerformed: boolean;
  report: string;
}

export interface KnowledgeEntry {
  id: string;
  category: IncidentCategory;
  originDomain: IncidentOriginDomain;
  cause: string;
  diagnosticProcedure: string;
  failedHypotheses: string[];
  verifiedRepairSummary?: string;
  regressionTests: string[];
  recurrenceCount: number;
  lastSeenAt: string;
  avgRepairDurationMs: number;
}
