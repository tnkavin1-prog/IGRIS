import { expect, it } from 'vitest';
import { romanizeTamil } from '../../../apps/desktop-hud/src/renderer/tanglish-display.js';
it('uses English letters for Tamil and preserves English words and dates', () => {
  expect(romanizeTamil('இந்தியாவுக்கும்')).toBe('indhiyaavukkum');
  expect(romanizeTamil('1668-la Surat-la அவங்களோட first factory')).toBe(
    '1668-la Surat-la avangaloda first factory',
  );
  expect(romanizeTamil('தமிழ் பேசுங்க')).toBe('thamizh pesunga');
  expect(romanizeTamil('எப்ப இருந்து diplomatic relationship வச்சிருக்காங்க?')).not.toMatch(
    /[\u0B80-\u0BFF]/,
  );
});
