const aliases: Record<string, string> = {
  chrome: 'chrome',
  'google chrome': 'chrome',
  notepad: 'notepad',
  calculator: 'calc',
  'file explorer': 'explorer',
  paint: 'mspaint',
};
export function parseLocalLaunch(text: string): string | null {
  const normalized = text
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[?!।.]$/u, '')
    .trim();
  const match =
    normalized.match(
      /^(?:(?:hey igris,? |please |can you |could you )?)(?:open|launch|start) (chrome|google chrome|notepad|calculator|file explorer|paint)(?: please)?$/u,
    ) ??
    normalized.match(
      /^(chrome|google chrome|notepad|calculator|file explorer|paint) (?:திறக்கவும்|திறங்க|ஓபன் பண்ணுங்க|open பண்ணுங்க)$/u,
    );
  return match ? (aliases[match[1]!] ?? null) : null;
}
type LaunchReceipt = { ok: boolean; verified?: boolean; windowTitle?: string; error?: string };
export async function executeLocalLaunch(
  app: string,
  launch: (name: string) => Promise<LaunchReceipt>,
): Promise<{ success: boolean; verified: boolean; windowTitle?: string; error?: string }> {
  if (!Object.values(aliases).includes(app))
    return { success: false, verified: false, error: 'Unsupported exact local application.' };
  try {
    const result = await launch(app);
    if (result.ok === true && result.verified === true)
      return { success: true, verified: true, windowTitle: result.windowTitle };
    return {
      success: false,
      verified: false,
      error: result.error ?? 'Application window not verified. No retry attempted.',
    };
  } catch {
    return {
      success: false,
      verified: false,
      error: 'Application launch outcome unknown. No retry attempted.',
    };
  }
}
