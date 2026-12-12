import { SelfRepairCoordinator } from './index.js';
import { redactText } from './incident-recorder.js';
import { DATA_ROOT, LOGS_DIR, REPO_ROOT } from '../runtime-paths.js';
import { join } from 'node:path';

export interface SelfDiagnosisResult {
  ok: boolean;
  incidentId?: string;
  category?: string;
  summary: string;
  repairStatus: 'diagnosis_only';
}

export type SelfDiagnosis = (
  summary: string,
  source: 'voice' | 'text',
) => Promise<SelfDiagnosisResult>;

export function isSelfDiagnosisRequest(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?(?:gematron|igris)[,\s:]+/, '');
  return (
    (/\b(?:problems?|issues?|limitations?|errors?|diagnostics?|not working|cannot|can't)\b/.test(
      normalized,
    ) &&
      /\b(?:gematron|igris|yourself|your|facing you)\b/.test(normalized) &&
      /\b(?:web|search\w*|images?|voice|hud|capabilities|tools?)\b/.test(normalized)) ||
    /^(?:please\s+)?(?:diagnose(?:\s+and\s+repair)?|repair|fix)\s+(?:yourself|your own (?:code|software|application)|gematron|igris)\b/.test(
      normalized,
    ) ||
    /^(?:please\s+)?(?:diagnose|repair|fix)\s+(?:your|the (?:gematron|igris))\s+(?:hud|floating window|screen reading|voice|svg|browser|connection)\b/.test(
      normalized,
    )
  );
}

let coordinator: SelfRepairCoordinator | undefined;
let inFlight = false;

export const diagnoseSelf: SelfDiagnosis = async (summary, source) => {
  const symptom = redactText(summary).trim().slice(0, 500);
  if (!symptom)
    return {
      ok: false,
      summary: 'Describe the Gematron symptom first.',
      repairStatus: 'diagnosis_only',
    };
  if (inFlight)
    return {
      ok: false,
      summary: 'A self-diagnosis is already running.',
      repairStatus: 'diagnosis_only',
    };
  inFlight = true;
  try {
    coordinator ??= new SelfRepairCoordinator({
      projectRoot: REPO_ROOT,
      logsDir: LOGS_DIR,
      agentDir: join(DATA_ROOT, '.agent'),
    });
    const { incident, evidence, diagnosis } = await coordinator.analyzeIncident({
      source,
      summary: symptom,
    });
    const reproduced =
      evidence.reproductionResult.reproduced && evidence.reproductionResult.attempted;
    const verified =
      reproduced &&
      diagnosis.confirmedCause &&
      diagnosis.selectedHypothesis.probeOutcome?.passed === true;
    const suspected = diagnosis.selectedHypothesis.suspectedFiles.slice(0, 5);
    // Never return raw logs, settings, credentials or arbitrary file contents to the model.
    return {
      ok: true,
      incidentId: incident.id,
      category: incident.category,
      summary: [
        'Diagnostic evidence collected.',
        verified
          ? 'A diagnostic probe confirmed the suspected cause.'
          : 'The cause is not yet verified; reproduction and engineering review are required.',
        'Suggested inspection targets: ' +
          (suspected.join(', ') || 'configuration and provider health') +
          '.',
        'No source files have been edited and no repair has been deployed.',
      ].join(' '),
      repairStatus: 'diagnosis_only',
    };
  } catch {
    return {
      ok: false,
      summary: 'Local diagnosis failed. Check the application diagnostics.',
      repairStatus: 'diagnosis_only',
    };
  } finally {
    inFlight = false;
  }
};
