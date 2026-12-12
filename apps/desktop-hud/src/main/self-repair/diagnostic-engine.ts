import type {
  DiagnosisHypothesis,
  DiagnosisResult,
  EvidenceBundle,
  IncidentCategory,
  IncidentReport,
} from './types.js';

export interface DiagnosticModelAdapter {
  readonly id: string;
  isAvailable(): Promise<boolean>;
  rankHypotheses(
    incident: IncidentReport,
    evidence: EvidenceBundle,
    candidates: DiagnosisHypothesis[],
  ): Promise<DiagnosisHypothesis[]>;
}

export type HypothesisProbe = (
  hypothesis: DiagnosisHypothesis,
  evidence: EvidenceBundle,
) => Promise<{ passed: boolean; note: string }>;

const CATEGORY_FILE_HINTS: Record<IncidentCategory, string[]> = {
  screen_reading: [
    'apps/desktop-hud/src/main/computer-vision.ts',
    'apps/desktop-hud/src/main/windows-ocr.ts',
    'apps/desktop-hud/src/main/screen-grounding.ts',
  ],
  live_connection: [
    'apps/desktop-hud/src/main/gemini-live.ts',
    'apps/desktop-hud/src/main/live-transport.ts',
    'apps/local-bridge/src/token-service.ts',
  ],
  hud_visibility: [
    'apps/desktop-hud/src/main/window.ts',
    'apps/desktop-hud/src/main/display-mode.ts',
    'apps/desktop-hud/src/main/window-state.ts',
  ],
  svg_generation: [
    'apps/desktop-hud/src/renderer/obsidian/svg-sanitize.ts',
    'apps/desktop-hud/src/renderer/ObsidianHUD.tsx',
    'apps/desktop-hud/src/renderer/VisualBlackboard.tsx',
  ],
  web_search: [
    'apps/desktop-hud/src/main/web-search.ts',
    'apps/desktop-hud/src/main/web-evidence.ts',
    'apps/desktop-hud/src/main/gemini-live.ts',
  ],
  web_images: [
    'apps/desktop-hud/src/main/web-images.ts',
    'apps/desktop-hud/src/renderer/ObsidianHUD.tsx',
    'apps/desktop-hud/src/main/gemini-live.ts',
  ],
  browser_action: [
    'apps/desktop-hud/src/main/cdp-client.ts',
    'apps/desktop-hud/src/main/browser-gateway.ts',
  ],
  memory_pressure: [
    'apps/desktop-hud/src/main/hardware-monitor.ts',
    'apps/desktop-hud/src/main/download-manager.ts',
    'apps/desktop-hud/src/main/gemini-live.ts',
  ],
  general: ['apps/desktop-hud/src/main/index.ts'],
};

export class DiagnosticEngine {
  constructor(
    private readonly probe?: HypothesisProbe,
    private readonly modelAdapter?: DiagnosticModelAdapter,
  ) {}

  public async diagnose(
    incident: IncidentReport,
    evidence: EvidenceBundle,
  ): Promise<DiagnosisResult> {
    // Step 1: Observe + generate competing hypotheses (never jump to first guess)
    const files = CATEGORY_FILE_HINTS[incident.category] ?? CATEGORY_FILE_HINTS.general;
    const candidates: DiagnosisHypothesis[] = [
      {
        id: 'hyp_source_defect',
        title: `Source defect in ${incident.category} pipeline`,
        originDomain: 'source_defect',
        suspectedFiles: files,
        rationale: `Symptom "${incident.summary}" maps to ${files[0]}.`,
        confidence: evidence.originDomain === 'source_defect' ? 0.72 : 0.28,
        supportingEvidence: [
          ...(evidence.reproductionResult.reproduced ? ['Failure reproduced locally'] : []),
          ...(incident.stackTrace ? ['Stack trace captured'] : []),
        ],
        disconfirmingEvidence:
          evidence.originDomain !== 'source_defect'
            ? [`Evidence indicates ${evidence.originDomain}`]
            : [],
      },
      {
        id: 'hyp_env_or_provider',
        title: `External/configuration issue (${evidence.originDomain})`,
        originDomain:
          evidence.originDomain === 'source_defect' ? 'configuration_error' : evidence.originDomain,
        suspectedFiles: [],
        rationale: `Checks whether network, credentials, permissions, or upstream provider caused "${incident.summary}".`,
        confidence: evidence.originDomain !== 'source_defect' ? 0.8 : 0.25,
        supportingEvidence: [
          ...(evidence.originDomain !== 'source_defect'
            ? [`Origin classified as ${evidence.originDomain}`]
            : []),
        ],
        disconfirmingEvidence: [],
      },
    ];

    let iterations = 1;

    // Step 2: Test hypotheses via probes (Observe -> Hypothesize -> Test -> Evaluate -> Refine)
    if (this.probe) {
      iterations += 1;
      for (const hyp of candidates) {
        const outcome = await this.probe(hyp, evidence);
        hyp.probeOutcome = { tested: true, ...outcome };
        if (outcome.passed) {
          hyp.confidence = Math.min(0.98, hyp.confidence + 0.2);
          hyp.supportingEvidence.push(`Probe confirmed: ${outcome.note}`);
        } else {
          hyp.confidence = Math.max(0.05, hyp.confidence - 0.2);
          hyp.disconfirmingEvidence.push(`Probe refuted: ${outcome.note}`);
        }
      }
    }

    // Step 3: Optional AI adapter only if authenticated & available (never hardcode unavailable models)
    let providerUsed = 'deterministic-evaluator';
    if (this.modelAdapter && (await this.modelAdapter.isAvailable())) {
      iterations += 1;
      try {
        const ranked = await this.modelAdapter.rankHypotheses(incident, evidence, candidates);
        if (ranked.length > 0) {
          candidates.splice(0, candidates.length, ...ranked);
          providerUsed = this.modelAdapter.id;
        }
      } catch {
        // Fall back safely to deterministic scoring
      }
    }

    const sorted = [...candidates].sort((a, b) => b.confidence - a.confidence);
    const selected = sorted[0]!;
    const confirmedCause = selected.confidence >= 0.65 && selected.supportingEvidence.length > 0;

    return {
      incidentId: incident.id,
      selectedHypothesis: selected,
      competingHypotheses: sorted.slice(1),
      iterations,
      confirmedCause,
      providerUsed,
    };
  }
}
