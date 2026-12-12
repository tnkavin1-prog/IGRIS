import { describe, it, expect } from 'vitest';
import { ConversationStore } from '../../../apps/desktop-hud/src/main/conversation-store.js';
import { projectSessionEvent } from '../../../apps/desktop-hud/src/main/conversation-projection.js';
import type { ConversationMessage } from '../../../apps/desktop-hud/src/main/types.js';

const message = (id: string, text: string): ConversationMessage => ({
  id,
  kind: 'assistant',
  text,
  at: 1,
});
describe('authoritative session event projection', () => {
  it('replaces an incorrect provisional caption with a complete independent transcript without contaminating provider history', () => {
    const store = new ConversationStore();
    store.appendEvent({
      id: 'voice',
      kind: 'user',
      text: '¿Me oyes?',
      at: 1,
      captionState: 'pending',
    });
    expect(store.providerHistory()).toEqual([]);
    const previous = store.stateSnapshot();
    const corrected = store.appendEvent({
      id: 'voice',
      kind: 'user',
      text: 'Can you hear me?',
      at: 2,
      captionState: 'complete',
    })!;
    expect(projectSessionEvent(previous, corrected).messages[0]?.text).toBe('Can you hear me?');
    expect(store.providerHistory()[0]?.parts[0]?.text).toBe('Can you hear me?');
  });
  it('preserves Tamil combining signs and mixed-script captions across fragments', () => {
    const store = new ConversationStore();
    for (const fragment of ['வணக்கம்', '!', ' Open Chrome', ' ப', 'ாருங்கள்']) {
      store.appendEvent(message('mixed', fragment));
    }
    expect(store.stateSnapshot().messages[0]?.text).toBe('வணக்கம்! Open Chrome பாருங்கள்');
    const separate = new ConversationStore();
    separate.appendEvent(message('tamil', 'தம'));
    separate.appendEvent(message('tamil', 'ிழ்'));
    expect(separate.stateSnapshot().messages[0]?.text).toBe('தமிழ்');
  });
  it('projects complete merged messages, eviction and reset, without reapplying old events', () => {
    const store = new ConversationStore(2, 4096);
    let view = store.stateSnapshot();
    const first = store.appendEvent(message('a', 'Hello'))!;
    view = projectSessionEvent(view, first);
    const delta = store.appendEvent(message('a', ' world'))!;
    view = projectSessionEvent(view, delta);
    expect(view.messages[0]?.text).toBe('Hello world');
    expect(projectSessionEvent(view, delta)).toBe(view);
    view = projectSessionEvent(view, store.appendEvent(message('b', 'Second'))!);
    view = projectSessionEvent(view, store.appendEvent(message('c', 'Third'))!);
    expect(view.messages.map((m) => m.id)).toEqual(['b', 'c']);
    const reset = store.reset();
    view = projectSessionEvent(view, reset);
    expect(view.messages).toEqual([]);
    expect(projectSessionEvent(view, first)).toBe(view);
    expect(store.appendEvent(message('stale', 'bad'), first.sessionId)).toBeNull();
    expect(view).toEqual(store.stateSnapshot());
  });

  it('requires a fresh snapshot after missing a revision rather than silently merging a partial history', () => {
    const store = new ConversationStore();
    const view = store.stateSnapshot();
    store.appendEvent(message('a', 'missing'));
    const later = store.appendEvent(message('b', 'later'))!;
    expect(projectSessionEvent(view, later)).toBe(view);
    expect(store.stateSnapshot().messages.map((m) => m.id)).toEqual(['a', 'b']);
  });
});
