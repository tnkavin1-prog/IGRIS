/**
 * Skills registry for Obsidian HUD.
 * Each skill is [emoji, name, description, prompt-or-special].
 * Special prompts: __SCREEN__, __CLIPBOARD__
 */

export const SKILLS: Array<[string, string, string, string]> = [
  [
    '🎨',
    'SVG Studio',
    'Generate a polished vector graphic',
    'Create a beautiful SVG of a glowing phoenix rising, dark background, copper and amber gradients.',
  ],
  [
    '🌌',
    'Aurora Scene',
    'Landscape SVG demo',
    'Draw an SVG of a night mountain landscape with aurora borealis and a lake reflection.',
  ],
  ['📋', 'Explain Clipboard', 'Analyze copied text', '__CLIPBOARD__'],
  ['🖥', 'Summarize Screen', 'Vision screen digest', '__SCREEN__'],
  [
    '📊',
    'System Report',
    'Full diagnostics readout',
    'Give me a witty JARVIS-style system status report. Current time is ' +
      new Date().toLocaleString() +
      '.',
  ],
  [
    '✉️',
    'Draft Email',
    'Professional email writer',
    'Draft a short professional email asking my team for weekly status updates.',
  ],
  [
    '🃏',
    'Daily Brief',
    'News-style briefing template',
    'Give me a structured morning briefing template I can reuse: priorities, schedule, weather placeholder, focus tip.',
  ],
  [
    '🧠',
    'Explain Like Five',
    'Simplify any topic',
    'Explain how large language models work, like I am five, in 4 sentences.',
  ],
];

export const SKILL_PROMPTS = SKILLS.map((s) => s[3]);
