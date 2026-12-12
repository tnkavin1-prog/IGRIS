import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SecurityAuditor } from '../../../apps/desktop-hud/src/main/security-auditor.js';
import {
  inspectAuditIntegrity,
  recoverAuditIntegrity,
} from '../../../apps/desktop-hud/src/main/audit-integrity.js';

describe('audit recovery preserves forensic evidence', () => {
  it('archives a complete divergent log unchanged and retains the verified prefix plus a recovery event', () => {
    const dir = mkdtempSync(join(process.env.GEMATRON_DATA_DIR!, 'audit-recovery-'));
    try {
      const path = join(dir, 'audit.jsonl');
      const writer = new SecurityAuditor({ auditFilePath: path });
      const first = writer.logAudit('tool:started', 'operator');
      const stale = new SecurityAuditor({ auditFilePath: path });
      writer.logAudit('tool:completed', 'operator');
      stale.logAudit('tool:other', 'operator');
      const original = readFileSync(path);
      const health = inspectAuditIntegrity(path);
      expect(health).toMatchObject({ valid: false, total: 3, verifiedPrefix: 2 });
      expect(() => recoverAuditIntegrity(path, '0'.repeat(64))).toThrow('conflict');
      expect(readFileSync(path)).toEqual(original);
      const result = recoverAuditIntegrity(path, health.sha256);
      expect(readFileSync(result.archive)).toEqual(original);
      const recovered = new SecurityAuditor({ auditFilePath: path });
      expect(recovered.verifyChainIntegrity()).toBe(true);
      expect(recovered.getAuditTrail()[0]).toEqual(first);
      expect(recovered.getAuditTrail().at(-1)).toMatchObject({
        action: 'audit:integrity-recovery',
        details: { unverifiedRecords: 1, archiveSha256: health.sha256 },
      });
      recovered.logAudit('tool:resumed', 'operator');
      expect(inspectAuditIntegrity(path).valid).toBe(true);
      appendFileSync(path, 'invalid\n');
      expect(inspectAuditIntegrity(path).valid).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
