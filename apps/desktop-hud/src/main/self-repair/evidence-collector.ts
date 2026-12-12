import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { redactText } from './incident-recorder.js';
import type { EvidenceBundle, IncidentOriginDomain, IncidentReport } from './types.js';

export function inferOriginDomain(
  incident: IncidentReport,
  settings: Record<string, unknown>,
  reproDetails: string,
): IncidentOriginDomain {
  const combined =
    `${incident.summary} ${incident.errorMessage ?? ''} ${reproDetails}`.toLowerCase();
  if (/enotfound|econnrefused|etimedout|network|dns|socket hang up|offline/.test(combined)) {
    return 'network_error';
  }
  if (/401|403|api key|quota|resource_exhausted|rate limit|model.*not found|503/.test(combined)) {
    return 'provider_error';
  }
  if (/access denied|eacces|eperm|permission|approval|untrusted/.test(combined)) {
    return 'permission_error';
  }
  if (
    settings.hasApiKey === false ||
    /missing.*config|invalid.*setting|not configured/.test(combined)
  ) {
    return 'configuration_error';
  }
  return 'source_defect';
}

export function sanitizeSettingsSnapshot(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (/key|token|secret|password|auth/i.test(k)) {
      out[k] = v ? '[CONFIGURED_REDACTED]' : '[UNSET]';
    } else {
      out[k] = v;
    }
  }
  out.hasApiKey = Boolean(settings.apiKey);
  return out;
}

export interface EvidenceCollectorOptions {
  projectRoot: string;
  logsDir: string;
  reproducer?: (incident: IncidentReport) => Promise<{ reproduced: boolean; details: string }>;
  settingsProvider?: () => Record<string, unknown>;
}

export class EvidenceCollector {
  constructor(private readonly options: EvidenceCollectorOptions) {}

  public async collect(incident: IncidentReport): Promise<EvidenceBundle> {
    const sanitizedLogs: Array<{ file: string; lines: string[] }> = [];
    for (const fileName of ['hud-startup.log', 'electron-error.log']) {
      const logPath = join(this.options.logsDir, fileName);
      if (existsSync(logPath)) {
        try {
          const raw = readFileSync(logPath, 'utf8');
          const lines = raw
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(-40)
            .map((l) => redactText(l));
          sanitizedLogs.push({ file: fileName, lines });
        } catch {
          /* ignore unreadable log */
        }
      }
    }

    let gitRevision: string | undefined;
    let recentModifications: string[] = [];
    try {
      gitRevision = execSync('git rev-parse HEAD', {
        cwd: this.options.projectRoot,
        encoding: 'utf8',
        timeout: 3000,
      }).trim();
      const statusOut = execSync('git status --porcelain', {
        cwd: this.options.projectRoot,
        encoding: 'utf8',
        timeout: 3000,
      });
      recentModifications = statusOut.split(/\r?\n/).filter(Boolean).slice(0, 30);
    } catch {
      /* git unavailable in test fixture */
    }

    const rawSettings = this.options.settingsProvider ? this.options.settingsProvider() : {};
    const sanitizedSettings = sanitizeSettingsSnapshot(rawSettings);

    let reproductionResult = {
      attempted: false,
      reproduced: false,
      details: 'No automated reproducer registered for this category.',
    };
    if (this.options.reproducer) {
      try {
        const res = await this.options.reproducer(incident);
        reproductionResult = { attempted: true, reproduced: res.reproduced, details: res.details };
      } catch (err) {
        reproductionResult = {
          attempted: true,
          reproduced: true,
          details: redactText(err instanceof Error ? err.message : String(err)),
        };
      }
    }

    const originDomain = inferOriginDomain(incident, sanitizedSettings, reproductionResult.details);

    return {
      incidentId: incident.id,
      collectedAt: new Date().toISOString(),
      originDomain,
      runtimeVersions: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        appVersion: process.versions.electron,
      },
      gitRevision,
      recentModifications,
      sanitizedLogs,
      sanitizedSettings,
      reproductionResult,
      memoryUsageMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    };
  }
}
