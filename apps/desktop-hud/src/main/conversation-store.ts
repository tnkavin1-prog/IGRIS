import { randomUUID } from 'node:crypto';
import { mergeConversationMessage } from './conversation-projection.js';
import type {
  ConversationMessage,
  VisualBlackboardLesson,
  ConversationSessionEvent,
  ConversationSessionState,
} from './types.js';

export type ConversationHistoryItem = { role: 'user' | 'model'; parts: Array<{ text: string }> };

/** RAM-only authoritative context. No filesystem, account or provider storage. */
export class ConversationStore {
  private messages: ConversationMessage[] = [];
  private epoch: string = randomUUID();
  private sequence = 0;
  private revision = 0;
  constructor(
    private readonly maxMessages = 160,
    private readonly maxBytes = 8 * 1024 * 1024,
  ) {}
  get sessionId(): string {
    return this.epoch;
  }
  nextId(prefix: string): string {
    return prefix + '_' + this.epoch + '_' + ++this.sequence;
  }
  reset(): ConversationSessionEvent {
    this.messages = [];
    this.epoch = randomUUID();
    this.sequence = 0;
    return { type: 'reset', sessionId: this.epoch, revision: ++this.revision };
  }
  append(message: ConversationMessage, sessionId = this.epoch): boolean {
    return this.appendEvent(message, sessionId) !== null;
  }
  appendEvent(
    message: ConversationMessage,
    sessionId = this.epoch,
  ): ConversationSessionEvent | null {
    if (sessionId !== this.epoch) return null;
    const previousIds = this.messages.map((item) => item.id);
    this.messages = mergeConversationMessage(this.messages, structuredClone(message)).slice(
      -this.maxMessages,
    );
    // Evict complete oldest messages rather than partially cutting binary artifacts.
    const sizes = this.messages.map((item) => Buffer.byteLength(JSON.stringify(item), 'utf8'));
    let total = sizes.reduce((sum, size) => sum + size, 0);
    while (total > this.maxBytes && this.messages.length) {
      this.messages.shift();
      total -= sizes.shift() ?? 0;
    }
    const remaining = new Set(this.messages.map((item) => item.id));
    const projected = this.messages.find((item) => item.id === message.id);
    return {
      type: 'upsert',
      sessionId: this.epoch,
      revision: ++this.revision,
      message: projected ? structuredClone(projected) : null,
      evictedIds: previousIds.filter((id) => !remaining.has(id)),
    };
  }
  stateSnapshot(): ConversationSessionState {
    return { sessionId: this.epoch, revision: this.revision, messages: this.snapshot() };
  }
  appendBlackboard(lesson: VisualBlackboardLesson, sessionId = this.epoch): boolean {
    return this.append(
      {
        id: 'board_' + lesson.id,
        kind: 'assistant',
        text: lesson.title,
        title: lesson.title,
        svgMarkup: lesson.svgMarkup,
        at: lesson.createdAt,
      },
      sessionId,
    );
  }
  snapshot(): ConversationMessage[] {
    return structuredClone(this.messages);
  }
  providerHistory(): ConversationHistoryItem[] {
    const history: ConversationHistoryItem[] = [];
    let remaining = 24_000;
    // Work backwards so the most recent context is retained within a fixed prompt budget.
    for (const message of this.messages.slice(-40).reverse()) {
      if (message.kind !== 'user' && message.kind !== 'assistant') continue;
      if (message.kind === 'user' && message.captionState && message.captionState !== 'complete')
        continue;
      const artifacts = [
        message.svgMarkup
          ? 'SVG artifact: ' +
            (message.title ?? 'diagram') +
            '; ' +
            message.svgMarkup.slice(0, 3000)
          : '',
        message.imageGallery?.length
          ? 'Image subjects: ' +
            message.imageGallery.map((image) => image.title.slice(0, 200)).join(', ')
          : '',
        message.imageUrl ? 'A visual screenshot was displayed.' : '',
        message.scene3d
          ? 'Interactive 3D scene: ' +
            message.scene3d.title +
            '; ' +
            JSON.stringify(
              message.scene3d.objects.map(({ kind, position, size, label }) => ({
                kind,
                position,
                size,
                label,
              })),
            ).slice(0, 3000)
          : '',
      ].filter(Boolean);
      const text = [message.text ?? '', ...artifacts]
        .filter(Boolean)
        .join('\n')
        .slice(0, Math.min(6000, remaining));
      if (!text.trim()) continue;
      history.unshift({ role: message.kind === 'user' ? 'user' : 'model', parts: [{ text }] });
      remaining -= text.length;
      if (remaining <= 0 || history.length >= 20) break;
    }
    // Gemini expects a user turn first. Merge consecutive same-role records.
    while (history[0]?.role === 'model') history.shift();
    const merged: ConversationHistoryItem[] = [];
    for (const item of history) {
      const last = merged[merged.length - 1];
      if (last?.role === item.role) last.parts.push(...item.parts);
      else merged.push(item);
    }
    return merged;
  }
}
