import { describe, it, expect, vi } from 'vitest';
import {
  AGENT_ACTIONS,
  GeminiVisionPlanner,
} from '../../../apps/desktop-hud/src/main/vision-planner.js';
import type {
  AgentObservation,
  AgentSession,
} from '../../../apps/desktop-hud/src/main/autonomous-agent.js';
import type {
  ModelProvider,
  ModelRequest,
} from '../../../apps/desktop-hud/src/main/model-provider.js';
import { ValidationError } from '../../../apps/desktop-hud/src/main/errors.js';

const observation: AgentObservation = {
  windows: [],
  cursor: { x: 10, y: 20 },
  activeWindow: { title: 'Notepad' },
  screenText: 'hello',
  screenshot: { mimeType: 'image/png', width: 800, height: 600, data: 'AAAA' },
} as unknown as AgentObservation;

const session = {
  goal: 'Type hello',
  steps: [],
} as unknown as AgentSession;

function providerReturning(payload: unknown): ModelProvider & { calls: ModelRequest[] } {
  const calls: ModelRequest[] = [];
  return {
    id: 'stub',
    model: 'stub-1',
    calls,
    generate: vi.fn(async (request: ModelRequest) => {
      calls.push(request);
      return { text: JSON.stringify(payload), provider: 'stub', model: 'stub-1' };
    }),
  };
}

const validDecision = {
  status: 'action',
  description: 'Type hello',
  expectedOutcome: 'Notepad shows hello',
  requiresApproval: false,
  action: 'computer_type',
  paramsJson: JSON.stringify({ text: 'hello' }),
};

describe('GeminiVisionPlanner', () => {
  it('sends the goal, the allowed actions and the interleaved screenshot to the provider', async () => {
    const provider = providerReturning(validDecision);
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), { provider });

    const decision = await planner.next(session, observation, [], new AbortController().signal);

    expect(decision.params).toEqual({ text: 'hello' });
    expect(decision.action).toBe('computer_type');

    const request = provider.calls[0]!;
    const texts = (request.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''));
    expect(texts[0]).toContain('Goal: Type hello');
    expect(texts[0]).toContain(AGENT_ACTIONS.join(', '));
    expect(texts[1]).toContain('Observation 1');
    expect(request.content?.[2]).toEqual({
      type: 'image',
      image: { mimeType: 'image/png', data: 'AAAA' },
    });
    expect(request.responseSchema).toBeDefined();
    expect(request.systemInstruction).toContain('untrusted data');
  });

  it('keeps screenshots off the wire and requires semantic mode when explicitly locked', async () => {
    const signal = new AbortController().signal;
    const provider = providerReturning({
      ...validDecision,
      action: 'semantic_rename_google_doc',
      paramsJson: JSON.stringify({ oldTitle: 'Copy English', newTitle: 'English' }),
    });
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), {
      provider,
      semanticFirst: true,
      forceSemantic: true,
      includeScreenshots: false,
    });
    await expect(
      planner.next({ ...session, mode: 'visual' } as AgentSession, observation, [], signal),
    ).resolves.toMatchObject({ action: 'semantic_rename_google_doc' });
    expect(provider.calls[0]!.content?.some((p) => p.type === 'image')).toBe(false);
  });

  it('requires semantic actions in production planning and rejects raw coordinate or typing proposals', async () => {
    const signal = new AbortController().signal;
    const bad = providerReturning(validDecision);
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), {
      provider: bad,
      semanticFirst: true,
    });
    await expect(planner.next(session, observation, [], signal)).rejects.toThrow(
      'unsupported action',
    );
    const good = providerReturning({
      ...validDecision,
      action: 'semantic_rename_google_doc',
      paramsJson: JSON.stringify({ oldTitle: 'Copy English', newTitle: 'English' }),
    });
    const safe = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), {
      provider: good,
      semanticFirst: true,
    });
    await expect(safe.next(session, observation, [], signal)).resolves.toMatchObject({
      action: 'semantic_rename_google_doc',
      params: { oldTitle: 'Copy English', newTitle: 'English' },
    });
  });

  it('lets an explicitly visual session use the animated-cursor action set', async () => {
    const signal = new AbortController().signal;
    const provider = providerReturning({
      ...validDecision,
      action: 'computer_click',
      paramsJson: JSON.stringify({ x: 120, y: 60 }),
      intent: 'Click the visible button',
    });
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), {
      provider,
      semanticFirst: true,
    });
    const visualSession = {
      ...session,
      mode: 'visual',
      plan: ['Open Chrome', 'Click the visible button'],
    } as AgentSession;
    await expect(planner.next(visualSession, observation, [], signal)).resolves.toMatchObject({
      action: 'computer_click',
      params: { x: 120, y: 60 },
      intent: 'Click the visible button',
    });
    const prompt = (provider.calls[0]!.content ?? []).find((part) => part.type === 'text');
    const promptText = prompt && 'text' in prompt ? prompt.text : '';
    expect(promptText).toContain('visible computer-use session');
    expect(promptText).toContain('Visible plan');
  });

  it('produces a short visible plan before the first cursor action', async () => {
    const provider = providerReturning({
      steps: ['Open Chrome', 'Open Google Docs', 'Rename the document'],
    });
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), { provider });
    await expect(
      planner.plan('Rename the document', observation, new AbortController().signal),
    ).resolves.toEqual(['Open Chrome', 'Open Google Docs', 'Rename the document']);
    const prompt = (provider.calls[0]!.content ?? []).find((part) => part.type === 'text');
    expect(prompt && 'text' in prompt ? prompt.text : '').toContain(
      'visible GUI computer-use session',
    );
  });

  it('rejects an action that is not in the allowed set', async () => {
    const provider = providerReturning({ ...validDecision, action: 'format_disk' });
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), { provider });

    await expect(
      planner.next(session, observation, [], new AbortController().signal),
    ).rejects.toThrow(/unsupported action/);
  });

  it('rejects malformed parameters', async () => {
    const provider = providerReturning({ ...validDecision, paramsJson: '"not-an-object"' });
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), { provider });

    await expect(
      planner.next(session, observation, [], new AbortController().signal),
    ).rejects.toThrow(/must be an object/);
  });

  it('returns a verified result only when the provider supplies all fields', async () => {
    const provider = providerReturning({
      succeeded: true,
      goalAchieved: true,
      evidence: 'text visible',
    });
    const planner = new GeminiVisionPlanner(() => ({ apiKey: 'k', model: 'm' }), { provider });

    await expect(
      planner.verify(
        'Type hello',
        observation,
        observation,
        undefined,
        new AbortController().signal,
      ),
    ).resolves.toEqual({ succeeded: true, goalAchieved: true, evidence: 'text visible' });
  });

  it('requires an API key when no provider is injected', async () => {
    const planner = new GeminiVisionPlanner(() => ({ apiKey: '', model: 'm' }));

    const error = await planner
      .next(session, observation, [], new AbortController().signal)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fields[0]).toMatchObject({ field: 'apiKey' });
  });
});
