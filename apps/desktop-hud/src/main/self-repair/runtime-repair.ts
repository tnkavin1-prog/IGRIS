export interface HudRepairHooks {
  inspect: () => Record<string, unknown>;
  approve: (proposal: { title: string; detail: string }) => Promise<boolean>;
  restore: () => void;
}

export type RuntimeRepairStatus =
  'repaired' | 'healthy' | 'declined' | 'failed' | 'unsupported' | 'busy';
export interface RuntimeRepairResult {
  status: RuntimeRepairStatus;
  summary: string;
}

function needsRestore(state: Record<string, unknown>): boolean {
  return (
    state.alive === true &&
    (state.visible !== true ||
      state.minimized === true ||
      (typeof state.opacity === 'number' && state.opacity < 0.5))
  );
}

export function isRuntimeRepairRequest(text: string): boolean {
  const s = text.trim().toLowerCase();
  // Recognize explicit local HUD repair requests only; not arbitrary source edits.
  return (
    !/\b(?:source|code|file|script|permission|approval|security|install|deploy)\b/.test(s) &&
    (/\b(?:hud|floating window|window visibility|invisible|offscreen|off-screen)\b/.test(s) ||
      /\b(?:repair|fix)\s+yourself\b/.test(s))
  );
}

/** Trusted, bounded runtime recovery. Never executes model-supplied code. */
export class HudRuntimeRepair {
  private busy = false;
  constructor(private readonly hooks: HudRepairHooks) {}

  public async repair(symptom: string, signal?: AbortSignal): Promise<RuntimeRepairResult> {
    if (this.busy) return { status: 'busy', summary: 'A recovery is already awaiting review.' };
    if (!isRuntimeRepairRequest(symptom)) {
      return { status: 'unsupported', summary: 'No supported HUD recovery matches this symptom.' };
    }
    this.busy = true;
    try {
      const initial = this.hooks.inspect();
      if (initial.alive !== true) {
        return {
          status: 'unsupported',
          summary: 'The HUD window does not exist. Source investigation is required.',
        };
      }
      if (!needsRestore(initial))
        return {
          status: 'healthy',
          summary: 'The HUD is currently visible. No recovery was performed.',
        };
      if (signal?.aborted) return { status: 'declined', summary: 'Recovery cancelled.' };
      const consent = await this.hooks.approve({
        title: 'Restore the Gematron floating window?',
        detail:
          'A hidden or minimized HUD was detected. Restore its visibility and normal opacity without modifying source, settings, or other applications.',
      });
      if (!consent || signal?.aborted)
        return { status: 'declined', summary: 'Recovery was not authorized or was cancelled.' };
      const current = this.hooks.inspect();
      if (current.alive !== true)
        return { status: 'unsupported', summary: 'The window no longer exists.' };
      if (!needsRestore(current))
        return {
          status: 'healthy',
          summary: 'The HUD recovered before the approved action. No change was needed.',
        };
      this.hooks.restore();
      const after = this.hooks.inspect();
      if (
        after.alive === true &&
        after.visible === true &&
        after.minimized === false &&
        typeof after.opacity === 'number' &&
        after.opacity >= 0.5
      ) {
        return {
          status: 'repaired',
          summary: 'HUD recovery succeeded: window visible, not minimized, and opacity verified.',
        };
      }
      return {
        status: 'failed',
        summary: 'HUD recovery was attempted but visibility could not be verified.',
      };
    } catch {
      return { status: 'failed', summary: 'HUD recovery failed. No source changes were made.' };
    } finally {
      this.busy = false;
    }
  }
}
