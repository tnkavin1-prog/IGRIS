import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SourceRepairReview } from '../../../apps/desktop-hud/src/main/self-repair/source-review.js';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'igris-source-review-'));
  roots.push(root);
  const file = 'apps/desktop-hud/src/main/display-mode.ts';
  mkdirSync(join(root, 'apps/desktop-hud/src/main'), { recursive: true });
  const original = 'export const visible = false;\n';
  writeFileSync(join(root, file), original);
  const reviewDir = join(root, '.agent', 'repair-proposals');
  const diagnose = vi.fn(async () => ({
    ok: true,
    incidentId: 'fixture-incident',
    category: 'hud_visibility',
    summary: 'Suspected display issue',
  }));
  const confirm = vi.fn(async () => true);
  const generate = vi.fn(async () =>
    JSON.stringify({
      target: 'visible = false',
      replacement: 'visible = true',
      rationale: 'Correct display state',
      testPlan: 'Verify visibility regression',
    }),
  );
  const controller = new SourceRepairReview({
    projectRoot: root,
    reviewDir,
    diagnose,
    confirm,
    generate,
  });
  return { root, file, original, reviewDir, diagnose, confirm, generate, controller };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Source repair review boundary', () => {
  it('requires disclosure and exact proposal consent and stages inert data without changing source', async () => {
    const f = fixture();
    const result = await f.controller.review('repair my HUD source', 'text');
    expect(result.status).toBe('staged');
    expect(f.confirm).toHaveBeenCalledTimes(2);
    expect(f.generate).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(readFileSync(join(f.reviewDir, result.proposalId + '.json'), 'utf8'));
    expect(saved.status).toBe('awaiting_isolated_verification');
    expect(saved.file).toBe(f.file);
    expect(saved.originalSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(saved.replacement).toBe('visible = true');
    expect(readFileSync(join(f.root, f.file), 'utf8')).toBe(f.original);
  });
  it('does not transmit source when disclosure consent is denied', async () => {
    const f = fixture();
    f.confirm.mockResolvedValue(false);
    expect((await f.controller.review('repair HUD source', 'text')).status).toBe('declined');
    expect(f.generate).not.toHaveBeenCalled();
    expect(existsSync(f.reviewDir)).toBe(false);
  });
  it('does not stage a declined exact proposal', async () => {
    const f = fixture();
    f.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await f.controller.review('repair HUD source', 'voice')).status).toBe('declined');
    expect(existsSync(f.reviewDir)).toBe(false);
  });
  it('rejects edits that do not match the inspected source', async () => {
    const f = fixture();
    f.generate.mockResolvedValue(
      JSON.stringify({
        target: 'nonexistent',
        replacement: 'bad',
        rationale: 'wrong',
        testPlan: 'none',
      }),
    );
    expect((await f.controller.review('repair HUD source', 'text')).status).toBe('failed');
    expect(f.confirm).toHaveBeenCalledTimes(1);
    expect(existsSync(f.reviewDir)).toBe(false);
  });
  it('does not let the provider choose a different target file or executable command', async () => {
    const f = fixture();
    f.generate.mockResolvedValue(
      JSON.stringify({
        target: 'visible = false',
        replacement: 'visible = true',
        rationale: 'wrong',
        testPlan: 'none',
        file: '../outside.ts',
        command: 'run',
      }),
    );
    expect((await f.controller.review('repair HUD source', 'text')).status).toBe('failed');
    expect(existsSync(f.reviewDir)).toBe(false);
  });
  it('rejects concurrent source edits before staging', async () => {
    const f = fixture();
    f.confirm.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      writeFileSync(join(f.root, f.file), 'changed');
      return true;
    });
    expect((await f.controller.review('repair HUD source', 'text')).status).toBe('failed');
    expect(existsSync(f.reviewDir)).toBe(false);
  });
  it('rejects unsupported diagnostic categories without model access', async () => {
    const f = fixture();
    f.diagnose.mockResolvedValue({
      ok: true,
      incidentId: 'inc',
      category: 'general',
      summary: 'unknown',
    });
    expect((await f.controller.review('repair unknown source', 'text')).status).toBe('unsupported');
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('does not send recognized secret literals in source', async () => {
    const f = fixture();
    writeFileSync(join(f.root, f.file), "const password='[REDACTED]';");
    expect((await f.controller.review('repair HUD source', 'text')).status).toBe('failed');
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('selects the native window source for rectangular corner defects and includes the symptom', async () => {
    const f = fixture();
    const file = 'apps/desktop-hud/src/main/window.ts';
    writeFileSync(join(f.root, file), f.original);
    const result = await f.controller.review(
      'Remove the rectangular sharp corners of the HUD',
      'voice',
    );
    expect(result.status).toBe('staged');
    const saved = JSON.parse(readFileSync(join(f.reviewDir, result.proposalId + '.json'), 'utf8'));
    expect(saved.file).toBe(file);
    const input = f.generate.mock.calls[0] as unknown as [{ diagnosis: string }];
    expect(input[0].diagnosis).toContain('rectangular sharp corners');
  });
  it('selects the HUD component for a failed New Session control even when diagnosis is general', async () => {
    const f = fixture();
    const file = 'apps/desktop-hud/src/renderer/ObsidianHUD.tsx';
    mkdirSync(join(f.root, 'apps/desktop-hud/src/renderer'), { recursive: true });
    writeFileSync(join(f.root, file), f.original);
    f.diagnose.mockResolvedValue({
      ok: true,
      incidentId: 'session-incident',
      category: 'general',
      summary: 'Button defect',
    });
    const result = await f.controller.review(
      'New Session button not working; repair it yourself',
      'voice',
    );
    expect(result.status).toBe('staged');
    const saved = JSON.parse(readFileSync(join(f.reviewDir, result.proposalId + '.json'), 'utf8'));
    expect(saved.file).toBe(file);
  });
  it('runs the isolated verifier only after exact proposal consent and records candidate-bound evidence', async () => {
    const f = fixture();
    const validate = vi.fn(async () => ({
      status: 'regression_passed' as const,
      summary: 'Isolated regression verified; no deployment',
      checks: 4,
    }));
    const controller = new SourceRepairReview({
      projectRoot: f.root,
      reviewDir: f.reviewDir,
      diagnose: f.diagnose,
      confirm: f.confirm,
      generate: f.generate,
      validate,
    });
    const result = await controller.review('repair my HUD source', 'text');
    expect(result.status).toBe('staged');
    expect(validate).toHaveBeenCalledTimes(1);
    expect(validate.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.confirm.mock.invocationCallOrder[1]!,
    );
    const record = JSON.parse(readFileSync(join(f.reviewDir, result.proposalId + '.json'), 'utf8'));
    expect(record.candidateSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(record.validation.status).toBe('regression_passed');
    expect(record.approvedFor).toBe('isolated_verification_only');
    expect(result.summary).toContain('Isolated regression verified');
    expect(readFileSync(join(f.root, f.file), 'utf8')).toBe(f.original);
  });

  it('preserves a proposal but never implies deployment if isolation is unavailable', async () => {
    const f = fixture();
    const validate = vi.fn(async () => ({
      status: 'unavailable' as const,
      summary: 'Sandbox unavailable',
      checks: 0,
    }));
    const controller = new SourceRepairReview({
      projectRoot: f.root,
      reviewDir: f.reviewDir,
      diagnose: f.diagnose,
      confirm: f.confirm,
      generate: f.generate,
      validate,
    });
    const result = await controller.review('repair my HUD source', 'text');
    expect(result.status).toBe('staged');
    const record = JSON.parse(readFileSync(join(f.reviewDir, result.proposalId + '.json'), 'utf8'));
    expect(record.validation.status).toBe('unavailable');
    expect(result.summary).toContain('Sandbox unavailable');
    expect(readFileSync(join(f.root, f.file), 'utf8')).toBe(f.original);
  });
  it('does not invoke the sandbox when the exact proposal is denied', async () => {
    const f = fixture();
    f.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const validate = vi.fn();
    const controller = new SourceRepairReview({
      projectRoot: f.root,
      reviewDir: f.reviewDir,
      diagnose: f.diagnose,
      confirm: f.confirm,
      generate: f.generate,
      validate,
    });
    expect((await controller.review('repair my HUD source', 'text')).status).toBe('declined');
    expect(validate).not.toHaveBeenCalled();
  });
  it('invalidates verification when the active source changes during isolated testing', async () => {
    const f = fixture();
    const validate = vi.fn(async () => {
      writeFileSync(join(f.root, f.file), 'concurrent edit');
      return { status: 'regression_passed' as const, summary: 'fixture', checks: 4 };
    });
    const controller = new SourceRepairReview({
      projectRoot: f.root,
      reviewDir: f.reviewDir,
      diagnose: f.diagnose,
      confirm: f.confirm,
      generate: f.generate,
      validate,
    });
    expect((await controller.review('repair my HUD source', 'text')).status).toBe('failed');
    expect(readFileSync(join(f.root, f.file), 'utf8')).toBe('concurrent edit');
    expect(existsSync(f.reviewDir)).toBe(false);
  });
});
