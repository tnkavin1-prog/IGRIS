import type {
  ConversationMessage,
  ConversationSessionEvent,
  ConversationSessionState,
} from './types.js';

/**
 * Stream-fragment merger for conversation text.
 *
 * The engine emits assistant text in arbitrary chunks. Naively joining chunks
 * with a space corrupts fenced code and SVG (the space lands between ``` and
 * its language, or inside an attribute). Inside an open fence the bytes are
 * therefore appended verbatim; outside, whitespace is only injected where
 * natural prose actually needs it.
 */
export function mergeStreamedText(existing: string, incoming: string): string {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const fenceCount = (existing.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) return existing + incoming;
  if (existing.endsWith('`') || incoming.startsWith('`')) return existing + incoming;
  if (/\s$/.test(existing) || /^\s/.test(incoming)) return existing + incoming;
  // A Unicode combining mark (e.g. Tamil vowel sign or pulli) belongs to the preceding base, never a new word.
  if (/^[\p{M}\u200C\u200D]/u.test(incoming) || /[\u200C\u200D]$/u.test(existing))
    return existing + incoming;
  if (/^[.,!?;:'")\]]/.test(incoming)) return existing + incoming;
  return existing + ' ' + incoming;
}

/** Project a transcript event into the existing conversation regardless of tool interleaving. */
export function mergeConversationMessage(
  previous: ConversationMessage[],
  incoming: ConversationMessage,
): ConversationMessage[] {
  if (incoming.kind !== 'user' && incoming.kind !== 'assistant') return [...previous, incoming];
  const index = previous.findIndex(
    (message) => message.id === incoming.id && message.kind === incoming.kind,
  );
  const existing = previous[index];
  if (index < 0 || !existing) return [...previous, incoming];
  const before = existing.text ?? '';
  const fragment = incoming.text ?? '';
  // Live transcription may send cumulative snapshots or incremental fragments.
  const text = incoming.captionState
    ? fragment
    : fragment.startsWith(before)
      ? fragment
      : incoming.spoken
        ? before + fragment
        : mergeStreamedText(before, fragment);
  const updated: ConversationMessage = {
    ...existing,
    ...incoming,
    text,
    at: existing.at,
    ...(incoming.sources?.length
      ? { sources: incoming.sources }
      : existing.sources
        ? { sources: existing.sources }
        : {}),
  };
  // Keep optional visual fields from the original when the update only carries text/citations.
  if (!incoming.svgMarkup && existing.svgMarkup) updated.svgMarkup = existing.svgMarkup;
  if (!incoming.scene3d && existing.scene3d) updated.scene3d = existing.scene3d;
  if (!incoming.imageUrl && existing.imageUrl) updated.imageUrl = existing.imageUrl;
  if (!incoming.imageGallery?.length && existing.imageGallery)
    updated.imageGallery = existing.imageGallery;
  return previous.map((message, position) => (position === index ? updated : message));
}

/** Apply complete main-process projections, not raw fragments. A missed revision needs snapshot recovery. */
export function projectSessionEvent(
  state: ConversationSessionState,
  event: ConversationSessionEvent,
): ConversationSessionState {
  if (event.revision <= state.revision) return state;
  if (event.type === 'reset')
    return { sessionId: event.sessionId, revision: event.revision, messages: [] };
  if (event.sessionId !== state.sessionId || event.revision !== state.revision + 1) return state;
  const evicted = new Set(event.evictedIds);
  let messages = state.messages.filter((message) => !evicted.has(message.id));
  if (event.message) {
    const next = event.message;
    const existing = messages.findIndex((message) => message.id === next.id);
    messages =
      existing < 0
        ? [...messages, next]
        : messages.map((message, index) => (index === existing ? next : message));
  }
  return { sessionId: event.sessionId, revision: event.revision, messages };
}
