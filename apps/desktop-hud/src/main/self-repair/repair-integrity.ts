import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, parse, relative, resolve, sep } from 'node:path';
import type { RepairProposal } from './types.js';

export type CandidateFileHash = { file: string; sha256: string };
export const repairHash = (value: Buffer | string): string =>
  createHash('sha256').update(value).digest('hex');
export const proposalHash = (proposal: RepairProposal): string =>
  repairHash(JSON.stringify(proposal));

function assertRelativeFile(file: string): string[] {
  const parts = file.split('/');
  if (
    !file ||
    file.includes('\\') ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /[:<>|"*?]/.test(part) ||
        Array.from(part).some((char) => char.charCodeAt(0) < 32) ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  ) {
    throw new Error('Invalid relative repair file: ' + file);
  }
  if (
    parts.some((part) =>
      /^(?:\.env(?:\..*)?|\.git|\.agent|node_modules|control-token|gemini-api-key\.enc|jarvis-memory|user-preferences)$/i.test(
        part,
      ),
    )
  ) {
    throw new Error('Protected repair file: ' + file);
  }
  return parts;
}

function statOrAbsent(path: string) {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Resolve a regular project file without accepting linked ancestors, aliases, or traversal. */
export function resolveRepairFile(root: string, file: string): string {
  const parts = assertRelativeFile(file);
  const base = resolve(root);
  const volume = parse(base).root;
  let current = volume;
  for (const part of relative(volume, base).split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Unsafe repair root.');
  }
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    const stat = statOrAbsent(current);
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error('Linked repair target is not permitted.');
    if (i < parts.length - 1 && !stat.isDirectory()) throw new Error('Invalid repair directory.');
    if (i === parts.length - 1 && (!stat.isFile() || stat.nlink !== 1))
      throw new Error('Invalid regular repair file.');
  }
  return current;
}

export function assertRepairScope(proposal: RepairProposal): void {
  if (!proposal.proposedModifications.length || proposal.proposedModifications.length > 20)
    throw new Error('Invalid repair scope size.');
  const affected = proposal.affectedFiles.map((file) => {
    assertRelativeFile(file);
    return file;
  });
  const mods = proposal.proposedModifications.map((mod) => {
    assertRelativeFile(mod.file);
    if (typeof mod.content !== 'string')
      throw new Error('Missing exact approved replacement content.');
    if (mod.expectedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(mod.expectedSha256))
      throw new Error('Invalid original hash.');
    return mod.file;
  });
  if (
    new Set(affected.map((f) => f.toLowerCase())).size !== affected.length ||
    new Set(mods.map((f) => f.toLowerCase())).size !== mods.length ||
    JSON.stringify([...affected].sort()) !== JSON.stringify([...mods].sort())
  ) {
    throw new Error('Affected files must match the exact approved modifications.');
  }
}

export function snapshotCandidate(proposal: RepairProposal, root: string): CandidateFileHash[] {
  assertRepairScope(proposal);
  return proposal.proposedModifications
    .map((mod) => {
      const file = resolveRepairFile(root, mod.file);
      const actual = repairHash(readFileSync(file));
      if (actual !== repairHash(mod.content!))
        throw new Error('Candidate bytes do not match the approved replacement: ' + mod.file);
      return { file: mod.file, sha256: actual };
    })
    .sort((a, b) => a.file.localeCompare(b.file));
}

export function verifyCandidateSnapshot(
  proposal: RepairProposal,
  root: string,
  digest: string,
  files: CandidateFileHash[],
): void {
  if (
    proposalHash(proposal) !== digest ||
    JSON.stringify(snapshotCandidate(proposal, root)) !== JSON.stringify(files)
  ) {
    throw new Error('Candidate verification is no longer bound to the approved proposal.');
  }
}
