import { describe, it, expect } from 'vitest';
import {
  AdaptiveVoiceDetector,
  AudioSequenceGate,
  SpeechInputGate,
} from '../../../apps/desktop-hud/src/main/audio-timeline.js';
import { OrderedAudioSender } from '../../../apps/desktop-hud/src/renderer/ordered-audio-sender.js';
const makeSpeechGate = () => ({ gate: new SpeechInputGate() });
describe('adaptive voice activity and capture timeline', () => {
  it('preserves ordered microphone frames during slow IPC and stops explicitly on rejection', async () => {
    const delivered: number[] = [];
    const errors: string[] = [];
    let release: ((ok: boolean) => void) | undefined;
    const sender = new OrderedAudioSender<number>(
      async (value) => {
        delivered.push(value);
        return new Promise<boolean>((r) => {
          release = r;
        });
      },
      (msg) => errors.push(msg),
      4,
    );
    sender.push(1);
    sender.push(2);
    sender.push(3);
    expect(delivered).toEqual([1]);
    release!(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(delivered).toEqual([1, 2]);
    release!(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(delivered).toEqual([1, 2, 3]);
    release!(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toHaveLength(1);
    sender.push(4);
    expect(delivered).toEqual([1, 2, 3]);
    sender.reset();
    sender.push(5);
    expect(delivered).toEqual([1, 2, 3, 5]);
    release!(true);
  });
  it('suppresses isolated room noises and retains the beginning and quiet pauses of a confirmed speech burst', () => {
    const { gate } = makeSpeechGate();
    const noise = new Float32Array(1000);
    let seed = 19;
    for (let i = 0; i < noise.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      noise[i] = (seed / 2147483648) * 0.006;
    }
    const voice = Float32Array.from(
      { length: 1000 },
      (_, i) => 0.06 * Math.sin(i * 0.08) + 0.022 * Math.sin(i * 0.19),
    );
    const impulse = new Float32Array(1000);
    impulse[500] = 0.9;
    const output: Float32Array[] = [];
    for (let i = 0; i < 20; i++) output.push(...gate.process(i === 8 ? impulse : noise));
    expect(output.every((f) => f.every((v) => v === 0))).toBe(true);
    const start = output.length;
    for (let i = 0; i < 6; i++) output.push(...gate.process(voice));
    for (let i = 0; i < 16; i++) output.push(...gate.process(noise));
    for (let i = 0; i < 6; i++) output.push(...gate.process(voice));
    for (let i = 0; i < 8; i++) output.push(...gate.process(noise));
    const forwarded = output.slice(start);
    expect(forwarded.filter((f) => f === voice).length).toBe(12);
    const first = forwarded.indexOf(voice),
      last = forwarded.lastIndexOf(voice);
    expect(forwarded.slice(first, last + 1).filter((f) => f === noise).length).toBe(16);
    gate.reset();
    expect(gate.process(noise)).toEqual([]);
  });
  it('learns a quiet noise floor, detects voiced energy, tolerates short pauses and releases on sustained silence', () => {
    const vad = new AdaptiveVoiceDetector();
    const noise = new Float32Array(1000).fill(0.004);
    for (let i = 0; i < 40; i++) expect(vad.observe(noise).speaking).toBe(false);
    const voice = Float32Array.from({ length: 1000 }, (_, i) => 0.09 * Math.sin(i * 0.12));
    expect(vad.observe(voice).speaking).toBe(false);
    expect(vad.observe(voice).speaking).toBe(true);
    for (let i = 0; i < 4; i++) expect(vad.observe(noise).speaking).toBe(true);
    for (let i = 0; i < 8; i++) vad.observe(noise);
    expect(vad.observe(noise).speaking).toBe(false);
  });
  it('does not accept an old stream, duplicate sequence, overlap, delayed frame or future frame', () => {
    const gate = new AudioSequenceGate();
    gate.begin('new');
    const f = {
      streamId: 'new',
      sequence: 0,
      sampleOffset: 0,
      sampleCount: 1000,
      capturedAtMs: 10000,
      speaking: false,
    };
    expect(gate.admit({ ...f, streamId: 'old' }, 1000, 10010)).toBe(false);
    expect(gate.admit(f, 1000, 10010)).toBe(true);
    expect(gate.admit(f, 1000, 10020)).toBe(false);
    expect(gate.admit({ ...f, sequence: 1, sampleOffset: 999 }, 1000, 10020)).toBe(false);
    expect(
      gate.admit({ ...f, sequence: 2, sampleOffset: 2000, capturedAtMs: 10125 }, 1000, 13000),
    ).toBe(false);
    expect(
      gate.admit({ ...f, sequence: 2, sampleOffset: 2000, capturedAtMs: 14000 }, 1000, 13000),
    ).toBe(false);
    expect(
      gate.admit({ ...f, sequence: 3, sampleOffset: 3000, capturedAtMs: 10187 }, 1000, 10200),
    ).toBe(true);
    gate.end();
    expect(gate.admit({ ...f, sequence: 4, sampleOffset: 4000 }, 1000, 10200)).toBe(false);
  });
});
