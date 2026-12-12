import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AuditEntry } from './security-auditor.js';

const GENESIS = '0'.repeat(64);
const MAX_AUDIT_BYTES = 32 * 1024 * 1024;
function digest(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}
function hash(e: Omit<AuditEntry, 'hash'>): string {
  return createHash('sha256')
    .update(
      e.sequence +
        '|' +
        e.timestamp +
        '|' +
        e.action +
        '|' +
        e.role +
        '|' +
        JSON.stringify(e.details) +
        '|' +
        e.prevHash,
    )
    .digest('hex');
}
function readAudit(path: string): Buffer {
  if (statSync(path).size > MAX_AUDIT_BYTES)
    throw new Error('Audit file exceeds the recovery inspection limit.');
  const raw = readFileSync(path);
  if (raw.length > MAX_AUDIT_BYTES)
    throw new Error('Audit file exceeds the recovery inspection limit.');
  return raw;
}
function scan(raw: Buffer) {
  const lines = raw.toString('utf8').split(/\r?\n/).filter(Boolean);
  const prefix: AuditEntry[] = [];
  let previous = GENESIS;
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as AuditEntry;
      if (e.sequence !== prefix.length + 1 || e.prevHash !== previous || e.hash !== hash(e)) break;
      prefix.push(e);
      previous = e.hash;
    } catch {
      break;
    }
  }
  return {
    prefix,
    total: lines.length,
    sha256: digest(raw),
    valid: prefix.length === lines.length,
  };
}

export function inspectAuditIntegrity(path: string) {
  if (!existsSync(path)) return { valid: true, total: 0, verifiedPrefix: 0, sha256: '' };
  const result = scan(readAudit(path));
  return {
    valid: result.valid,
    total: result.total,
    verifiedPrefix: result.prefix.length,
    sha256: result.sha256,
  };
}

/** Trusted startup path only, after explicit native user consent.
 * The original is retained byte-for-byte; the new chain retains the verified
 * prefix and records the archive digest and discarded-from-active count.
 * Never rehash unverified historical records or hide that recovery occurred. */
export function recoverAuditIntegrity(path: string, expectedSha256: string) {
  const raw = readAudit(path);
  const result = scan(raw);
  if (result.valid || result.sha256 !== expectedSha256)
    throw new Error('Audit recovery conflict; inspect again.');
  const id = randomUUID();
  const archive = join(dirname(path), basename(path) + '.integrity-' + id + '.archive');
  const next = path + '.recovery-' + id + '.tmp';
  writeFileSync(archive, raw, { flag: 'wx', flush: true });
  if (digest(readFileSync(archive)) !== expectedSha256)
    throw new Error('Audit archive verification failed.');
  const unsigned = {
    sequence: result.prefix.length + 1,
    timestamp: Date.now(),
    action: 'audit:integrity-recovery',
    role: 'operator' as const,
    details: {
      archive: basename(archive),
      archiveSha256: expectedSha256,
      verifiedPrefix: result.prefix.length,
      unverifiedRecords: result.total - result.prefix.length,
    },
    prevHash: result.prefix.at(-1)?.hash ?? GENESIS,
  };
  const entry: AuditEntry = { ...unsigned, hash: hash(unsigned) };
  const replacement = Buffer.from(
    [...result.prefix, entry].map((e) => JSON.stringify(e)).join('\n') + '\n',
    'utf8',
  );
  try {
    writeFileSync(next, replacement, { flag: 'wx', flush: true });
    if (!scan(readFileSync(next)).valid || digest(readAudit(path)) !== expectedSha256)
      throw new Error('Audit changed during recovery; original archive retained.');
    renameSync(next, path);
    return {
      archive,
      verifiedPrefix: result.prefix.length,
      unverifiedRecords: result.total - result.prefix.length,
    };
  } finally {
    if (existsSync(next)) unlinkSync(next);
  }
}
