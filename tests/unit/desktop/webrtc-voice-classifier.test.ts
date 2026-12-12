import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { WebRtcVoiceClassifier } from '../../../apps/desktop-hud/src/main/webrtc-voice-classifier.js';
import { SpeechInputGate } from '../../../apps/desktop-hud/src/main/audio-timeline.js';
const require = createRequire(import.meta.url);
describe('actual offline WebRTC WASM speech detector', () => {
  it('loads the pinned WASM and rejects digital silence and isolated transient through the gate', async () => {
    const vad = await WebRtcVoiceClassifier.load(require.resolve('@echogarden/fvad-wasm'));
    const gate = new SpeechInputGate(vad);
    try {
      const silence = new Float32Array(1000);
      const pulse = new Float32Array(1000);
      pulse[500] = 0.9;
      let seed = 123;
      const noise = Float32Array.from({ length: 1000 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        return (seed / 2147483648) * 0.003;
      });
      const output: Float32Array[] = [];
      for (let i = 0; i < 40; i++)
        output.push(...gate.process(i === 8 ? pulse : i % 2 ? noise : silence));
      expect(output).toHaveLength(36);
      expect(output.every((f) => f.every((v) => v === 0))).toBe(true);
      gate.reset();
      expect(vad.isSpeech(new Float32Array(320))).toBe(false);
    } finally {
      gate.dispose();
    }
    expect(() => vad.isSpeech(new Float32Array(320))).toThrow('closed');
  });
});
