import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { IncidentCategory, IncidentReport } from './types.js';

const SECRET_SCRUB =
  /(Bearer\s+[A-Za-z0-9._\-+/=]{12,}|AIza[0-9A-Za-z\-_]{20,}|AQ\.[0-9A-Za-z\-_.]{12,}|sk-[A-Za-z0-9\-_]{16,})/g;

export function redactText(input: string): string {
  return input.replace(SECRET_SCRUB, '[REDACTED]');
}

export function classifyIncidentSymptom(text: string): IncidentCategory {
  const low = text.toLowerCase();
  if (
    /\b(?:web|online|internet)\s+(?:image|photo|picture)s?\b|\b(?:display|show|retrieve)\b.{0,35}\b(?:image|photo|picture)s?\b/.test(
      low,
    )
  )
    return 'web_images';
  if (
    /\b(?:web|online|internet)\s*search\w*\b|\bsearch\w*\s+(?:the\s+)?(?:web|internet)\b/.test(low)
  )
    return 'web_search';
  if (/screen\s*read|ocr|capture|screenshot|grounding/.test(low)) return 'screen_reading';
  if (/voice|live|connect|audio|mic|stuck\s*connecting|websocket/.test(low)) {
    return 'live_connection';
  }
  if (/hud|floating|visible|off[- ]?screen|window|orb|invisible/.test(low)) {
    return 'hud_visibility';
  }
  if (/svg|blackboard|diagram|export|artifact/.test(low)) return 'svg_generation';
  if (/browser|chrome|cdp|tab|click|navigate/.test(low)) return 'browser_action';
  if (/memory|ram|oom|leak|cpu|slow|freeze/.test(low)) return 'memory_pressure';
  return 'general';
}

export class IncidentRecorder {
  constructor(private readonly diagnosticsDir: string) {}

  public record(input: {
    source: IncidentReport['source'];
    summary: string;
    rawTranscript?: string;
    failedOperation?: string;
    errorMessage?: string;
    stackTrace?: string;
    category?: IncidentCategory;
  }): IncidentReport {
    const id = `inc_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const report: IncidentReport = {
      id,
      reportedAt: new Date().toISOString(),
      source: input.source,
      category:
        input.category ?? classifyIncidentSymptom(`${input.summary} ${input.errorMessage ?? ''}`),
      summary: redactText(input.summary).slice(0, 500),
      rawTranscript: input.rawTranscript
        ? redactText(input.rawTranscript).slice(0, 1000)
        : undefined,
      failedOperation: input.failedOperation?.slice(0, 200),
      errorMessage: input.errorMessage ? redactText(input.errorMessage).slice(0, 1000) : undefined,
      stackTrace: input.stackTrace ? redactText(input.stackTrace).slice(0, 4000) : undefined,
    };

    const dir = join(this.diagnosticsDir, 'incidents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(report, null, 2), 'utf8');
    return report;
  }
}
