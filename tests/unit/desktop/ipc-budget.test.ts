import { describe, expect, it } from 'vitest';
import { validateIpcPayloadBudget } from '../../../apps/desktop-hud/src/main/ipc-budget.js';

describe('HUD IPC aggregate payload budget', () => {
  it('accepts ordinary JSON-compatible arguments including optional undefined', () => {
    expect(() =>
      validateIpcPayloadBudget(['hello', undefined, { x: 5, keys: ['Ctrl', 'A'] }], 100),
    ).not.toThrow();
  });
  it('rejects aggregate payloads even when each argument is individually below the byte cap', () => {
    expect(() => validateIpcPayloadBudget(['x'.repeat(600_000), 'y'.repeat(600_000)])).toThrow(
      /byte limit/,
    );
  });
  it('measures UTF-8 bytes rather than JavaScript character count', () => {
    expect(() => validateIpcPayloadBudget(['தமிழ்'.repeat(100_000)])).toThrow(/byte limit/);
  });
  it('rejects structured-clone types whose JSON encoding hides their actual size', () => {
    expect(() => validateIpcPayloadBudget([new Map([['data', 'x'.repeat(2_000_000)]])])).toThrow(
      /unsupported/,
    );
    expect(() => validateIpcPayloadBudget([new Uint8Array(2_000_000)])).toThrow(/unsupported/);
  });
  it('rejects excessive nesting and cycles before expensive serialization', () => {
    let deep: unknown = null;
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(() => validateIpcPayloadBudget([deep])).toThrow(/nesting/);
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(() => validateIpcPayloadBudget([cycle])).toThrow(/cycle/);
  });
  it('counts escaped strings and object keys as part of the budget', () => {
    expect(() => validateIpcPayloadBudget([{ ['"'.repeat(20)]: 'x' }], 40)).toThrow(/byte limit/);
  });
});
