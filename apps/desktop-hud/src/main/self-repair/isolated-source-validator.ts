import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, realpathSync } from 'node:fs';
import { win32 } from 'node:path';
import { execFile } from 'node:child_process';

const NODE_FILE = '.agent/repair-runtime/node-v24.22.1-linux-x64/bin/node';
const COMPILER_FILE = 'node_modules/typescript/lib/typescript.js';
const CHECKER_FILE = 'scripts/isolated-repair-check.mjs';
const NODE_HASH = 'e32e2d16081cf644f88392934288086e7662529d0d43277c34f7aad2207cfafb';
const COMPILER_HASH = '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675';
const CHECKER_HASH = 'ff98eed7e2ff8caab5958d8d69d3e267c072fda13866c0f75e4b83c1d2252538';

export interface IsolatedSourceInput {
  file: string;
  original: string;
  candidate: string;
  originalSha256: string;
  candidateSha256: string;
}
export interface IsolatedSourceResult {
  status: 'syntax_only' | 'regression_passed' | 'failed' | 'unavailable' | 'cancelled';
  summary: string;
  checks: number;
}

function wslRoot(root: string): string {
  if (
    !/^[A-Za-z]:\\[^\\]/.test(root) ||
    root.includes('/') ||
    root.split('\\').some((part) => part === '..' || part === '.') ||
    Array.from(root).some((char) => char.charCodeAt(0) < 32)
  )
    throw new Error('A canonical local Windows project path is required.');
  return '/mnt/' + root[0]!.toLowerCase() + '/' + root.slice(3).replaceAll('\\', '/');
}

export function createIsolationArgs(root: string): string[] {
  const prefix = wslRoot(root);
  return [
    '-d',
    'Ubuntu',
    '--exec',
    '/usr/bin/bwrap',
    '--unshare-all',
    '--unshare-user',
    '--unshare-net',
    '--unshare-pid',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--clearenv',
    '--ro-bind',
    '/usr/lib/x86_64-linux-gnu',
    '/lib/x86_64-linux-gnu',
    '--ro-bind',
    '/usr/lib64',
    '/lib64',
    '--ro-bind',
    '/usr/bin/timeout',
    '/bin/timeout',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--size',
    '16777216',
    '--tmpfs',
    '/tmp',
    '--ro-bind',
    prefix + '/' + NODE_FILE,
    '/runtime/node',
    '--ro-bind',
    prefix + '/' + COMPILER_FILE,
    '/compiler/typescript.js',
    '--ro-bind',
    prefix + '/' + CHECKER_FILE,
    '/checker.mjs',
    '--setenv',
    'HOME',
    '/tmp',
    '--chdir',
    '/tmp',
    '--remount-ro',
    '/',
    '--',
    '/bin/timeout',
    '--signal=KILL',
    '15s',
    '/runtime/node',
    '--max-old-space-size=128',
    '--permission',
    '--allow-fs-read=/',
    '/checker.mjs',
  ];
}

function failed(
  summary: string,
  status: IsolatedSourceResult['status'] = 'failed',
): IsolatedSourceResult {
  return { status, summary, checks: 0 };
}

export function validateIsolationReport(
  input: IsolatedSourceInput,
  raw: string,
): IsolatedSourceResult {
  try {
    if (Buffer.byteLength(raw, 'utf8') > 8192) return failed('Oversized sandbox report.');
    const r = JSON.parse(raw) as Record<string, unknown>;
    if (
      !r ||
      r.originalSha256 !== input.originalSha256 ||
      r.candidateSha256 !== input.candidateSha256 ||
      r.isolation !== true ||
      r.syntaxPassed !== true ||
      typeof r.baselineFailed !== 'boolean' ||
      typeof r.candidatePassed !== 'boolean' ||
      typeof r.checks !== 'number' ||
      !Number.isInteger(r.checks) ||
      r.checks < 0 ||
      r.checks > 100
    ) {
      return failed('Isolated source check failed or returned mismatched evidence.');
    }
    if (r.baselineFailed && r.candidatePassed && r.checks > 0) {
      return {
        status: 'regression_passed',
        checks: r.checks,
        summary:
          'A trusted isolated regression failed on the original and passed on the candidate. Native Windows build and deployment remain unverified.',
      };
    }
    if (
      r.baselineFailed ||
      (r.checks > 0 && !r.candidatePassed) ||
      (r.candidatePassed && r.checks === 0)
    ) {
      return failed('Candidate did not satisfy the trusted isolated regression.');
    }
    return {
      status: 'syntax_only',
      checks: r.checks,
      summary:
        'Isolated TypeScript syntax validation passed. The reported defect was not reproduced by the available trusted tests; no deployment is authorized.',
    };
  } catch {
    return failed('Invalid isolated validation report.');
  }
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function validateIsolatedSource(
  root: string,
  input: IsolatedSourceInput,
  signal?: AbortSignal,
): Promise<IsolatedSourceResult> {
  if (signal?.aborted) return failed('Validation cancelled.', 'cancelled');
  if (process.platform !== 'win32' || !/\.(?:ts|tsx)$/.test(input.file)) {
    return failed('No isolated TypeScript verifier is available for this target.', 'unavailable');
  }
  try {
    const hash = (s: string) => createHash('sha256').update(s).digest('hex');
    if (
      Buffer.byteLength(input.original) > 64 * 1024 ||
      Buffer.byteLength(input.candidate) > 72 * 1024 ||
      hash(input.original) !== input.originalSha256 ||
      hash(input.candidate) !== input.candidateSha256
    ) {
      return failed('Candidate or baseline bytes do not match the approved input.');
    }
    const args = createIsolationArgs(root);
    const trusted = [NODE_FILE, COMPILER_FILE, CHECKER_FILE].map((file) => {
      const absolute = win32.join(root, file);
      const stat = lstatSync(absolute);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        realpathSync(absolute).toLowerCase() !== absolute.toLowerCase()
      )
        throw new Error('Unsafe verifier path.');
      return absolute;
    });
    const [nodeHash, compilerHash, checkerHash] = await Promise.all([
      hashFile(trusted[0]!),
      hashFile(trusted[1]!),
      hashFile(trusted[2]!),
    ]);
    if (nodeHash !== NODE_HASH || compilerHash !== COMPILER_HASH || checkerHash !== CHECKER_HASH)
      return failed('Isolated toolchain integrity mismatch.', 'unavailable');
    if (signal?.aborted) return failed('Validation cancelled.', 'cancelled');
    const raw = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe'),
        args,
        {
          encoding: 'utf8',
          maxBuffer: 8192,
          timeout: 25000,
          windowsHide: true,
          signal,
        },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(JSON.stringify(input));
    });
    return validateIsolationReport(input, raw);
  } catch {
    return signal?.aborted
      ? failed('Validation cancelled.', 'cancelled')
      : failed(
          'Restricted verifier unavailable or failed its runtime checks. No candidate was deployed.',
          'unavailable',
        );
  }
}
