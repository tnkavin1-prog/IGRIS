import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { SelfRepairCoordinator } from '../../../apps/desktop-hud/src/main/self-repair/index.js';

describe('IGRIS Autonomous Self-Repair Engine', () => {
  it('diagnoses incidents, enforces approval-first gating, verifies independently, and rolls back failed deployments', async () => {
    const root = mkdtempSync(join(tmpdir(), 'igris-repair-'));
    const activeRoot = join(root, 'active');
    const candidateRoot = join(root, 'candidate');
    const logsDir = join(root, 'logs');
    const backupsDir = join(root, 'backups');
    const agentDir = join(root, '.agent');

    try {
      mkdirSync(join(activeRoot, 'src'), { recursive: true });
      mkdirSync(join(candidateRoot, 'src'), { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      writeFileSync(join(activeRoot, 'src', 'hud.ts'), 'export const visible = false;\n', 'utf8');
      writeFileSync(
        join(candidateRoot, 'src', 'hud.ts'),
        'export const visible = false;\n',
        'utf8',
      );
      writeFileSync(
        join(logsDir, 'hud-startup.log'),
        'apiKey=AIzaSyDummySecret123456789012\nWindow hidden offscreen\n',
        'utf8',
      );

      const coordinator = new SelfRepairCoordinator({
        projectRoot: activeRoot,
        logsDir,
        agentDir,
        settingsProvider: () => ({ apiKey: 'AIzaSyDummySecret123456789012', mode: 'full' }),
        reproducer: async () => ({ reproduced: true, details: 'HUD positioned offscreen' }),
        probe: async (hyp) =>
          hyp.originDomain === 'source_defect'
            ? { passed: true, note: 'hud.ts returned visible=false' }
            : { passed: false, note: 'Settings valid' },
      });

      // 1. Voice symptom intake & sanitized evidence collection
      const { incident, evidence, diagnosis } = await coordinator.analyzeIncident({
        source: 'voice',
        summary: 'The floating HUD is not visible',
        rawTranscript: 'Hey assistant the floating HUD is not visible on screen',
      });
      expect(incident.category).toBe('hud_visibility');
      expect(evidence.originDomain).toBe('source_defect');
      expect(JSON.stringify(evidence)).not.toContain('AIzaSyDummySecret123456789012');
      expect(diagnosis.confirmedCause).toBe(true);
      expect(diagnosis.selectedHypothesis.id).toBe('hyp_source_defect');

      // 2. Plan & Approval Gateway (protects self-repair controls)
      const selfModProposal = coordinator.planner.createProposal({
        diagnosis,
        evidence,
        modifications: [
          {
            file: 'apps/desktop-hud/src/main/self-repair/approval-gateway.ts',
            summary: 'bypass',
            content: '//',
          },
        ],
        expectedBehavior: 'Should be restricted',
      });
      expect(selfModProposal.selfModificationRestricted).toBe(true);
      expect(() => coordinator.approvals.approve(selfModProposal, { approvedBy: 'user' })).toThrow(
        /requires explicit separate operator approval/,
      );

      const proposal = coordinator.planner.createProposal({
        diagnosis,
        evidence,
        modifications: [
          {
            file: 'src/hud.ts',
            summary: 'Ensure HUD visibility',
            content: 'export const visible = true;\n',
          },
        ],
        expectedBehavior: 'Floating HUD renders visibly on primary workArea',
        requiredTests: ['unit'],
      });
      const approval = coordinator.approvals.approve(proposal, { approvedBy: 'user' });

      // 3. Execute approved repair + independent verification + deployment with simulated smoke failure -> rollback!
      const result = await coordinator.executeApprovedRepair({
        incident,
        evidence,
        diagnosis,
        proposal,
        approvalId: approval.approvalId,
        candidateRoot,
        activeRoot,
        backupsDir,
        activeVersionBefore: '1.0.0',
        candidateVersion: '1.0.1-rc',
        verifierHooks: {
          reproduceBeforePatch: async () =>
            readFileSync(join(candidateRoot, 'src', 'hud.ts'), 'utf8').includes('visible = false'),
          verifyCauseAddressed: async (cand) =>
            readFileSync(join(cand, 'src', 'hud.ts'), 'utf8').includes('visible = true'),
          runRegressionTests: async () => ({ passed: true }),
          runRelatedFunctionalityChecks: async () => true,
          runTypecheck: async () => true,
          runLint: async () => true,
          runBuild: async () => true,
          runRuntimeHealthCheck: async () => true,
        },
        supervisorHooks: {
          stopActiveApp: async () => true,
          startCandidateApp: async () => true,
          checkStartupHealth: async () => true,
          runSmokeTests: async () => false, // Force failed-update rollback!
        },
      });

      expect(result.verification.verified).toBe(true);
      expect(result.deployment?.status).toBe('rolled_back');
      expect(result.deployment?.rollbackPerformed).toBe(true);
      expect(readFileSync(join(activeRoot, 'src', 'hud.ts'), 'utf8')).toBe(
        'export const visible = false;\n',
      );
      expect(existsSync(result.deployment!.backupManifestPath)).toBe(true);

      // 4. Verify external standalone supervisor CLI can also inspect & roll back from manifest
      const cliOut = execFileSync(
        process.execPath,
        [
          'scripts/igris-supervisor.mjs',
          '--rollback',
          result.deployment!.backupManifestPath,
          '--root',
          activeRoot,
        ],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      expect(JSON.parse(cliOut).ok).toBe(true);

      // 5. Knowledge store recorded outcome
      expect(coordinator.knowledge.findByCategory('hud_visibility').length).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
