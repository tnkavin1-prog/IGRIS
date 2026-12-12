import { mergeConversationMessage } from '../../../apps/desktop-hud/src/main/conversation-projection.js';
import { describe, expect, it } from 'vitest';
import { SpokenCaption } from '../../../apps/desktop-hud/src/renderer/spoken-caption.js';

describe('spoken caption playback', () => {
  it('preserves mid-word audio token boundaries without adding a space', () => {
    const first = { kind: 'assistant' as const, id: 'speech', spoken: true, text: 'diplom', at: 0 };
    expect(mergeConversationMessage([first], { ...first, text: 'atic relations' })[0]?.text).toBe(
      'diplomatic relations',
    );
  });

  it('follows the audio clock even if text arrives several seconds before playback', () => {
    const line = new SpokenCaption();
    line.append('இரு நாடுகளும் ', 0, 0);
    line.append('இரு நாடுகளும் diplomatic relations ', 0.1, 1);
    line.append('இரு நாடுகளும் diplomatic relations தொடங்கின.', 0.2, 2);
    expect(line.visible(0.2)).toBe('இரு');
    expect(line.visible(0.7)).toBe('இரு நாடுகளும்');
    expect(line.visible(1.2)).toBe('இரு நாடுகளும் diplomatic');
    expect(line.visible(2.1)).toBe('இரு நாடுகளும் diplomatic relations தொடங்கின.');
  });

  it('handles a caption arriving in one burst after buffered audio and partial word completions', () => {
    const line = new SpokenCaption();
    line.append('One two thre', 5, 8);
    expect(line.visible(5)).toBe('One');
    expect(line.visible(6.1)).toBe('One two');
    line.append('One two three', 6.2, 8);
    expect(line.visible(7.2)).toBe('One two three');
  });
});
