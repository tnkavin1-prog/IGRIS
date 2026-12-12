import type { RepairProposal, VerificationResult } from './types.js';
import { proposalHash, snapshotCandidate, verifyCandidateSnapshot } from './repair-integrity.js';

export interface VerifierHooks {
  reproduceBeforePatch: () => Promise<boolean>;
  verifyCauseAddressed: (candidateRoot: string) => Promise<boolean>;
  runRegressionTests: (
    candidateRoot: string,
    tests: string[],
  ) => Promise<{ passed: boolean; details?: string }>;
  runRelatedFunctionalityChecks: (candidateRoot: string) => Promise<boolean>;
  runTypecheck: (candidateRoot: string) => Promise<boolean>;
  runLint: (candidateRoot: string) => Promise<boolean>;
  runBuild: (candidateRoot: string) => Promise<boolean>;
  runRuntimeHealthCheck: (candidateRoot: string) => Promise<boolean>;
}

/** Verify exact approved candidate bytes before and after independent checks. */
export class IndependentVerifier {
  constructor(private readonly hooks: VerifierHooks) {}

  public async verify(
    proposal: RepairProposal,
    candidateRoot: string,
    failureReproducedBeforePatch: boolean,
  ): Promise<VerificationResult> {
    const started = Date.now();
    const result: VerificationResult = {
      proposalId: proposal.proposalId,
      proposalSha256: proposalHash(proposal),
      candidateFiles: [],
      verified: false,
      failureReproducedBeforePatch,
      patchAddressesCause: false,
      regressionPassed: false,
      relatedFunctionalityPassed: false,
      typecheckPassed: false,
      lintPassed: false,
      buildPassed: false,
      runtimeHealthPassed: false,
      failures: [],
      durationMs: 0,
    };
    try {
      if (!failureReproducedBeforePatch) {
        result.failures.push('Original failure was not reproduced before patching.');
        return result;
      }
      result.candidateFiles = snapshotCandidate(proposal, candidateRoot);
      const check = async (label: string, run: () => Promise<boolean>): Promise<boolean> => {
        try {
          const passed = await run();
          if (!passed) result.failures.push(label);
          return passed;
        } catch {
          result.failures.push(label + ' (check threw an error)');
          return false;
        }
      };
      result.patchAddressesCause = await check('Root-cause check failed.', () =>
        this.hooks.verifyCauseAddressed(candidateRoot),
      );
      result.regressionPassed = await check(
        'Regression checks failed.',
        async () =>
          (await this.hooks.runRegressionTests(candidateRoot, [...proposal.requiredTests])).passed,
      );
      result.relatedFunctionalityPassed = await check('Related functionality checks failed.', () =>
        this.hooks.runRelatedFunctionalityChecks(candidateRoot),
      );
      result.typecheckPassed = await check('Typecheck failed.', () =>
        this.hooks.runTypecheck(candidateRoot),
      );
      result.lintPassed = await check('Lint failed.', () => this.hooks.runLint(candidateRoot));
      result.buildPassed = await check('Candidate build failed.', () =>
        this.hooks.runBuild(candidateRoot),
      );
      result.runtimeHealthPassed = await check('Runtime health check failed.', () =>
        this.hooks.runRuntimeHealthCheck(candidateRoot),
      );
      verifyCandidateSnapshot(
        proposal,
        candidateRoot,
        result.proposalSha256,
        result.candidateFiles,
      );
      result.verified = result.failures.length === 0;
    } catch (error) {
      result.failures.push(
        error instanceof Error ? error.message : 'Candidate integrity validation failed.',
      );
      result.verified = false;
    } finally {
      result.durationMs = Date.now() - started;
    }
    return result;
  }
}
