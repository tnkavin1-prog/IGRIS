import { DEFAULT_MODEL_ID, GEMINI_4_MODELS, LIVE_MODELS, type LiveModelSpec } from '@gbl/shared';

export interface ProviderRoute {
  live: LiveModelSpec;
  text?: string;
}
export function resolveProviderRoute(raw: string | undefined): ProviderRoute | null {
  const id = (raw || DEFAULT_MODEL_ID).trim().replace(/^models\//, '');
  const live = LIVE_MODELS.find((model) => model.id === id);
  if (live) return { live };
  const text = GEMINI_4_MODELS.find((model) => model.id === id);
  const baseline = LIVE_MODELS.find((model) => model.id === DEFAULT_MODEL_ID);
  return text && baseline ? { live: baseline, text: text.id } : null;
}
