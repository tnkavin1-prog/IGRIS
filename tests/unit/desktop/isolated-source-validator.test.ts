import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  createIsolationArgs,
  validateIsolationReport,
  type IsolatedSourceInput,
} from '../../../apps/desktop-hud/src/main/self-repair/isolated-source-validator.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const input: IsolatedSourceInput = {
  file: 'apps/desktop-hud/src/main/display-mode.ts',
  original: 'export const state = false;',
  candidate: 'export const state = true;',
  originalSha256: hash('export const state = false;'),
  candidateSha256: hash('export const state = true;'),
};

describe('isolated source validation boundary', () => {
  it('constructs a fixed read-only execution boundary without mounting the project or user profile', () => {
    const args = createIsolationArgs('E:\\IGRIS');
    expect(args.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--exec', '/usr/bin/bwrap']);
    for (const flag of [
      '--unshare-net',
      '--unshare-pid',
      '--unshare-user',
      '--disable-userns',
      '--die-with-parent',
      '--clearenv',
      '--cap-drop',
      '--remount-ro',
    ])
      expect(args).toContain(flag);
    expect(args).not.toContain('--bind');
    expect(args).not.toContain('/mnt/e/IGRIS');
    expect(args).not.toContain('/mnt/c');
    expect(args).toContain('/runtime/node');
    expect(args).toContain('/checker.mjs');
    expect(args).toContain('--permission');
  });

  it('rejects nonlocal or ambiguous project paths before spawning WSL', () => {
    expect(() => createIsolationArgs('\\\\server\\share')).toThrow();
    expect(() => createIsolationArgs('E:\\IGRIS\\..\\other')).toThrow();
  });

  it('distinguishes syntax-only evidence from a reproduced and repaired regression', () => {
    const base = {
      originalSha256: input.originalSha256,
      candidateSha256: input.candidateSha256,
      isolation: true,
      syntaxPassed: true,
      baselineFailed: false,
      candidatePassed: false,
      checks: 0,
    };
    expect(validateIsolationReport(input, JSON.stringify(base)).status).toBe('syntax_only');
    expect(
      validateIsolationReport(
        input,
        JSON.stringify({ ...base, baselineFailed: true, candidatePassed: true, checks: 4 }),
      ).status,
    ).toBe('regression_passed');
  });

  it('rejects mismatched candidate evidence, missing isolation and invalid reports', () => {
    const base = {
      originalSha256: input.originalSha256,
      candidateSha256: input.candidateSha256,
      isolation: true,
      syntaxPassed: true,
      baselineFailed: true,
      candidatePassed: true,
      checks: 4,
    };
    expect(
      validateIsolationReport(input, JSON.stringify({ ...base, candidateSha256: 'other' })).status,
    ).toBe('failed');
    expect(
      validateIsolationReport(input, JSON.stringify({ ...base, isolation: false })).status,
    ).toBe('failed');
    expect(validateIsolationReport(input, JSON.stringify({ ...base, checks: 0 })).status).toBe(
      'failed',
    );
    expect(validateIsolationReport(input, 'not JSON').status).toBe('failed');
  });

  it('does not interpret a failing candidate as repaired', () => {
    const report = {
      originalSha256: input.originalSha256,
      candidateSha256: input.candidateSha256,
      isolation: true,
      syntaxPassed: true,
      baselineFailed: true,
      candidatePassed: false,
      checks: 4,
    };
    expect(validateIsolationReport(input, JSON.stringify(report)).status).toBe('failed');
  });
});
