import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { join, parse, relative, resolve, sep } from 'node:path';
import { redactText } from './incident-recorder.js';
import type { IsolatedSourceInput, IsolatedSourceResult } from './isolated-source-validator.js';

const TARGETS: Readonly<Record<string, string>> = Object.freeze({
  hud_visibility: 'apps/desktop-hud/src/main/display-mode.ts',
  screen_reading: 'apps/desktop-hud/src/main/frame-coords.ts',
  live_connection: 'apps/desktop-hud/src/main/live-transport.ts',
  browser_action: 'apps/desktop-hud/src/main/cdp-client.ts',
  memory_pressure: 'apps/desktop-hud/src/main/hardware-monitor.ts',
});
const MAX_SOURCE_BYTES = 64 * 1024;

export function isHudAppearanceRequest(text: string): boolean {
  return (
    /\b(?:hud|hoodie|gematron|igris|floating window)\b/i.test(text) &&
    /\b(?:corners?|edges?|rounded|rectangular|radius|acrylic|backdrop|visual design|appearance|styling|colou?rs?|glassmorphism)\b/i.test(
      text,
    )
  );
}

export function isHudControlFault(text: string): boolean {
  const ownControl =
    /\b(?:new session|clean display|ask all models|summarize screen)\b/i.test(text) ||
    (/\b(?:hud|hoodie|gematron|igris|your|yourself)\b/i.test(text) &&
      /\b(?:button|control|menu|tab|slider|setting|session|composer)\b/i.test(text));
  return (
    ownControl &&
    /\b(?:not working|doesn['’]?t work|does not work|broken|unresponsive|failed|fix|repair|investigate|bug)\b/i.test(
      text,
    )
  );
}

export function isSourceReviewRequest(text: string): boolean {
  return (
    isHudAppearanceRequest(text) ||
    isHudControlFault(text) ||
    (/\b(?:repair|fix|review|inspect|modify|change|improve)\b/i.test(text) &&
      /\b(?:source(?: code)?|stylesheet|css|interface|ui)\b/i.test(text) &&
      /\b(?:your|yourself|gematron|igris|hud|hoodie)\b/i.test(text))
  );
}

export interface ReviewDiagnosis {
  ok: boolean;
  incidentId?: string;
  category?: string;
  summary: string;
}
export interface SourceReviewHooks {
  projectRoot: string;
  reviewDir: string;
  diagnose: (summary: string, source: 'text' | 'voice') => Promise<ReviewDiagnosis>;
  confirm: (request: { title: string; detail: string; acceptLabel: string }) => Promise<boolean>;
  validate?: (input: IsolatedSourceInput, signal?: AbortSignal) => Promise<IsolatedSourceResult>;
  generate: (
    input: { file: string; source: string; diagnosis: string },
    signal?: AbortSignal,
  ) => Promise<string>;
}
export interface SourceReviewResult {
  status: 'staged' | 'declined' | 'unsupported' | 'failed' | 'busy';
  summary: string;
  proposalId?: string;
}

function checkPath(path: string, createDirectories = false): void {
  const full = resolve(path);
  const root = parse(full).root;
  let current = root;
  for (const part of relative(root, full).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (!existsSync(current) && createDirectories) mkdirSync(current, { mode: 0o700 });
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error('Linked repair path is not permitted.');
    if (createDirectories && !stat.isDirectory()) throw new Error('Invalid proposal directory.');
  }
}

function readSource(root: string, file: string): { source: string; sha: string } {
  const path = resolve(root, file);
  const rel = relative(resolve(root), path);
  if (!rel || rel.startsWith('..') || rel !== file.split('/').join(sep))
    throw new Error('Source path not allowed.');
  checkPath(path);
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES)
      throw new Error('Source is not a bounded regular file.');
    const buffer = Buffer.alloc(MAX_SOURCE_BYTES + 1);
    let count = 0;
    while (count < buffer.length) {
      const n = readSync(fd, buffer, count, buffer.length - count, count);
      if (n === 0) break;
      count += n;
    }
    if (count > MAX_SOURCE_BYTES) throw new Error('Source grew beyond review limit.');
    const bytes = buffer.subarray(0, count);
    const source = bytes.toString('utf8');
    if (!Buffer.from(source, 'utf8').equals(bytes)) throw new Error('Invalid UTF-8 source.');
    if (
      redactText(source) !== source ||
      /\b(?:password|api[_-]?key|secret|access[_-]?token)\s*[:=]\s*['"][^'"\r\n]+['"]/i.test(
        source,
      ) ||
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(source)
    )
      throw new Error('Potential secret in source.');
    return { source, sha: createHash('sha256').update(bytes).digest('hex') };
  } finally {
    closeSync(fd);
  }
}

type SuggestedEdit = { target: string; replacement: string; rationale: string; testPlan: string };
function validateEdit(raw: string, source: string): SuggestedEdit {
  if (raw.length > 16000) throw new Error('Oversized model response.');
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid edit.');
  const obj = value as Record<string, unknown>;
  const fields = ['target', 'replacement', 'rationale', 'testPlan'];
  if (
    Object.keys(obj).sort().join(',') !== [...fields].sort().join(',') ||
    fields.some((key) => typeof obj[key] !== 'string')
  )
    throw new Error('Unexpected edit fields.');
  const edit = obj as SuggestedEdit;
  if (
    !edit.target ||
    edit.target.length > 2000 ||
    edit.replacement.length > 4000 ||
    !edit.rationale.trim() ||
    edit.rationale.length > 1000 ||
    !edit.testPlan.trim() ||
    edit.testPlan.length > 1000 ||
    edit.target === edit.replacement ||
    source.split(edit.target).length !== 2 ||
    redactText(JSON.stringify(edit)) !== JSON.stringify(edit)
  )
    throw new Error('Invalid or ambiguous edit.');
  return edit;
}

export class SourceRepairReview {
  private busy = false;
  constructor(private readonly hooks: SourceReviewHooks) {}

  public async review(
    summary: string,
    source: 'text' | 'voice',
    signal?: AbortSignal,
  ): Promise<SourceReviewResult> {
    if (this.busy) return { status: 'busy', summary: 'A source review is already in progress.' };
    this.busy = true;
    const declined = (): SourceReviewResult => ({
      status: 'declined',
      summary: 'Source review was cancelled or declined. No source changed.',
    });
    try {
      if (signal?.aborted) return declined();
      const appearance = isHudAppearanceRequest(summary);
      const controlFault = isHudControlFault(summary);
      const diagnosis = await this.hooks.diagnose(
        appearance ? summary + ' (HUD appearance)' : summary,
        source,
      );
      const file = controlFault
        ? 'apps/desktop-hud/src/renderer/ObsidianHUD.tsx'
        : appearance
          ? /\b(?:corners?|edges?|rounded|rectangular|radius|acrylic|backdrop)\b/i.test(summary)
            ? 'apps/desktop-hud/src/main/window.ts'
            : 'apps/desktop-hud/src/renderer/styles/obsidian.css'
          : diagnosis.category && Object.hasOwn(TARGETS, diagnosis.category)
            ? TARGETS[diagnosis.category]
            : undefined;
      if (!diagnosis.ok || !file)
        return {
          status: 'unsupported',
          summary: 'No bounded source review target matched the diagnosis. No code changed.',
        };
      const before = readSource(this.hooks.projectRoot, file);
      if (
        signal?.aborted ||
        !(await this.hooks.confirm({
          title: 'Allow AI source review?',
          detail:
            'Send one project source file to the configured AI provider to propose a repair. File: ' +
            file +
            '. Potential secrets are screened, but this can disclose proprietary code. No source will be changed.',
          acceptLabel: 'Review source',
        })) ||
        signal?.aborted
      )
        return declined();
      const raw = await this.hooks.generate(
        {
          file,
          source: before.source,
          diagnosis:
            redactText(summary).slice(0, 500) +
            '\nDiagnostic assessment: ' +
            redactText(diagnosis.summary).slice(0, 1200),
        },
        signal,
      );
      if (signal?.aborted) return declined();
      const edit = validateEdit(raw, before.source);
      if (
        !(await this.hooks.confirm({
          title: this.hooks.validate
            ? 'Approve this candidate for isolated verification?'
            : 'Save this source-repair proposal for verification?',
          detail:
            'File: ' +
            file +
            '\nReason: ' +
            edit.rationale +
            '\nBEFORE:\n' +
            edit.target +
            '\nPROPOSED:\n' +
            edit.replacement +
            '\nTest plan (not executed): ' +
            edit.testPlan +
            (this.hooks.validate
              ? '\nRun bounded isolated TypeScript checks, including trusted regression tests if available. This does not authorize source changes, native execution, or deployment.'
              : '\nThis saves an inert JSON proposal only; it does not run code, modify source, or deploy anything.'),
          acceptLabel: this.hooks.validate ? 'Verify candidate' : 'Save proposal',
        })) ||
        signal?.aborted
      )
        return declined();
      if (readSource(this.hooks.projectRoot, file).sha !== before.sha)
        throw new Error('Source changed during review.');
      const candidate = before.source.replace(edit.target, () => edit.replacement);
      const candidateSha256 = createHash('sha256').update(candidate).digest('hex');
      const validation = this.hooks.validate
        ? await this.hooks.validate(
            {
              file,
              original: before.source,
              candidate,
              originalSha256: before.sha,
              candidateSha256,
            },
            signal,
          )
        : undefined;
      if (signal?.aborted || validation?.status === 'cancelled') return declined();
      if (readSource(this.hooks.projectRoot, file).sha !== before.sha)
        throw new Error('Source changed during validation.');
      const proposalId = 'review-' + randomUUID();
      checkPath(this.hooks.reviewDir, true);
      const record = {
        proposalId,
        incidentId: diagnosis.incidentId,
        file,
        originalSha256: before.sha,
        candidateSha256,
        validation,
        ...edit,
        createdAt: new Date().toISOString(),
        status: validation ? 'isolated_verification_recorded' : 'awaiting_isolated_verification',
        approvedFor: validation ? 'isolated_verification_only' : 'inert_review_only',
      };
      writeFileSync(
        join(this.hooks.reviewDir, proposalId + '.json'),
        JSON.stringify(record, null, 2),
        { flag: 'wx', mode: 0o600 },
      );
      return {
        status: 'staged',
        proposalId,
        summary:
          'Source proposal ' +
          proposalId +
          (validation
            ? ' was approved for isolated checks. ' + validation.summary
            : ' was approved and saved for isolated verification.') +
          ' No live source has changed and no repair was deployed.',
      };
    } catch {
      return {
        status: 'failed',
        summary:
          'Source review failed validation or the provider was unavailable. No repair was deployed.',
      };
    } finally {
      this.busy = false;
    }
  }
}
