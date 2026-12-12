/**
 * Real-time bidirectional Web Audio controller for Gemini Live:
 * - Captures mic audio at 16kHz PCM (mono, 16-bit little-endian) and emits base64 frames.
 * - Plays back incoming 24kHz PCM chunks sequentially with gapless scheduling.
 * - Supports instant cancellation / interruption clearing.
 */

import { AdaptiveVoiceDetector, type AudioFrameMetadata } from '../main/audio-timeline.js';

interface WorkletFrame {
  samples: Float32Array;
  endFrame: number;
}

/** Streaming windowed-sinc downsampler; the fixed lookahead is under 1 ms at 44.1/48 kHz. */
class StreamingResampler {
  private carry = new Float32Array(0);
  private readPosition = 0;
  private primed = false;
  private readonly radius = 24;
  private readonly phases = new Map<number, Float64Array>();
  constructor(
    private readonly fromRate: number,
    private readonly toRate: number,
  ) {}
  get passthrough(): boolean {
    return this.fromRate === this.toRate;
  }

  private kernel(phase: number): Float64Array {
    const cached = this.phases.get(phase);
    if (cached) return cached;
    const fraction = phase / 512;
    const cutoff = 0.45 * Math.min(1, this.toRate / this.fromRate);
    const weights = new Float64Array(2 * this.radius + 1);
    let sum = 0;
    for (let k = -this.radius; k <= this.radius; k++) {
      const x = k - fraction;
      const u = Math.abs(x) / this.radius;
      const window =
        u >= 1 ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
      const sinc =
        Math.abs(x) < 1e-10 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const value = window * sinc;
      weights[k + this.radius] = value;
      sum += value;
    }
    for (let i = 0; i < weights.length; i++) weights[i] = weights[i]! / sum;
    this.phases.set(phase, weights);
    return weights;
  }

  process(input: Float32Array): Float32Array {
    if (this.passthrough || !input.length) return input;
    if (!this.primed) {
      this.carry = new Float32Array(this.radius).fill(input[0] ?? 0);
      this.readPosition = this.radius;
      this.primed = true;
    }
    const combined = new Float32Array(this.carry.length + input.length);
    combined.set(this.carry);
    combined.set(input, this.carry.length);
    const ratio = this.fromRate / this.toRate;
    const values: number[] = [];
    let position = this.readPosition;
    while (Math.floor(position) + this.radius < combined.length) {
      const center = Math.floor(position);
      const phase = Math.min(511, Math.floor((position - center) * 512));
      const weights = this.kernel(phase);
      let sample = 0;
      for (let k = 0; k < weights.length; k++)
        sample += weights[k]! * combined[center - this.radius + k]!;
      values.push(sample);
      position += ratio;
    }
    const consumed = Math.max(0, Math.floor(position) - this.radius);
    this.carry = combined.slice(consumed);
    this.readPosition = position - consumed;
    return Float32Array.from(values);
  }

  reset(): void {
    this.carry = new Float32Array(0);
    this.readPosition = 0;
    this.primed = false;
  }
}

export class AudioController {
  private micStream: MediaStream | null = null;
  private audioCtxIn: AudioContext | null = null;
  private audioCtxOut: AudioContext | null = null;
  private captureNode: AudioWorkletNode | null = null;
  private resampler: StreamingResampler | null = null;
  private nextPlayTime = 0;
  private playbackBlocked = false;
  private activeSources: AudioBufferSourceNode[] = [];
  private outputGain: GainNode | null = null;
  private outputVolume = 0.5;
  private outputMuted = false;
  private isCapturing = false;
  private captureGeneration = 0;
  private captureStart: Promise<boolean> | null = null;
  public lastError: string | null = null;
  public onError: ((message: string) => void) | null = null;
  private onChunkCallback: ((base64Pcm: string, metadata?: AudioFrameMetadata) => void) | null =
    null;
  private streamId: string | null = null;
  private sequence = 0;
  private sampleOffset = 0;
  private vad = new AdaptiveVoiceDetector();
  public voiceActivity = { speaking: false, rms: 0, noiseFloor: 0.004 };
  public setStreamId(id: string): void {
    this.streamId = id;
    this.sequence = 0;
    this.sampleOffset = 0;
    this.vad = new AdaptiveVoiceDetector();
  }

  constructor(onChunk?: (base64Pcm: string, metadata?: AudioFrameMetadata) => void) {
    if (onChunk) this.onChunkCallback = onChunk;
  }

  public setOnChunk(fn: (base64Pcm: string, metadata?: AudioFrameMetadata) => void): void {
    this.onChunkCallback = fn;
  }

  public startCapture(): Promise<boolean> {
    if (this.isCapturing) return Promise.resolve(true);
    if (this.captureStart) return this.captureStart;
    this.lastError = null;
    const generation = this.captureGeneration;
    const pending = this.openCapture(generation).finally(() => {
      if (this.captureStart === pending) this.captureStart = null;
    });
    this.captureStart = pending;
    return pending;
  }

  private async openCapture(generation: number): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (generation !== this.captureGeneration) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      this.micStream = stream;
      // Use the hardware clock; resampling avoids drivers that silently fail at 16 kHz.
      const context = new AudioContext({ latencyHint: 'interactive' });
      this.audioCtxIn = context;
      await context.resume();
      if (generation !== this.captureGeneration) return false;

      const inRate = context.sampleRate;
      this.resampler = inRate === 16000 ? null : new StreamingResampler(inRate, 16000);

      await context.audioWorklet.addModule(new URL('./capture-worklet.js', document.baseURI).href);
      if (generation !== this.captureGeneration) return false;

      const source = context.createMediaStreamSource(stream);
      this.captureNode = new AudioWorkletNode(this.audioCtxIn, 'hud-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      this.captureNode.port.onmessage = (e: MessageEvent<WorkletFrame | Float32Array>) => {
        if (!this.isCapturing || generation !== this.captureGeneration) return;
        const frame = e.data instanceof Float32Array ? null : e.data;
        const samples = frame ? frame.samples : (e.data as Float32Array);
        if (
          !(samples instanceof Float32Array) ||
          (this.streamId && (!frame || !Number.isSafeInteger(frame.endFrame)))
        )
          return;
        const resampled = this.resampler ? this.resampler.process(samples) : samples;
        if (resampled.length === 0) return;

        this.voiceActivity = this.vad.observe(resampled);
        const pcm16 = this.float32ToInt16(resampled);
        const base64 = this.arrayBufferToBase64(pcm16.buffer);
        if (this.onChunkCallback) {
          if (this.streamId && frame) {
            // Map the audio render clock to local wall time; capture time is not IPC arrival time.
            const capturedAtMs =
              Date.now() - Math.max(0, context.currentTime - frame.endFrame / inRate) * 1000;
            const metadata = {
              streamId: this.streamId,
              sequence: this.sequence++,
              sampleOffset: this.sampleOffset,
              sampleCount: resampled.length,
              capturedAtMs,
              speaking: this.voiceActivity.speaking,
            };
            this.sampleOffset += resampled.length;
            this.onChunkCallback(base64, metadata);
          } else this.onChunkCallback(base64);
        }
      };

      // Chromium only pulls worklets that reach the destination; the muted sink keeps it live silently.
      const sink = this.audioCtxIn.createGain();
      sink.gain.value = 0;
      source.connect(this.captureNode);
      this.captureNode.connect(sink);
      sink.connect(this.audioCtxIn.destination);

      const reportFailure = (message: string) => {
        if (generation !== this.captureGeneration) return;
        this.lastError = message;
        this.stopCapture();
        this.onError?.(message);
      };
      this.captureNode.onprocessorerror = () =>
        reportFailure('Microphone processing stopped. Restart the voice session.');
      stream.getTracks().forEach((track) => {
        track.onended = () =>
          reportFailure('Microphone disconnected. Check your input device and restart.');
      });
      this.isCapturing = true;
      return true;
    } catch (err) {
      if (generation !== this.captureGeneration) return false;
      const name = err instanceof Error ? err.name : '';
      this.lastError =
        name === 'NotAllowedError'
          ? 'Microphone access denied. Allow microphone access in Windows privacy settings.'
          : name === 'NotFoundError'
            ? 'No microphone found. Connect an input device and restart.'
            : 'Microphone unavailable. Check the Windows input device and restart.';
      console.error('[AudioController] Failed to start microphone capture:', err);
      this.stopCapture();
      return false;
    }
  }

  public stopCapture(): void {
    this.captureGeneration++;
    this.streamId = null;
    this.voiceActivity = { speaking: false, rms: 0, noiseFloor: 0.004 };
    this.captureStart = null;
    this.isCapturing = false;
    if (this.resampler) {
      this.resampler.reset();
      this.resampler = null;
    }
    if (this.captureNode) {
      try {
        this.captureNode.port.onmessage = null;
        this.captureNode.onprocessorerror = null;
        this.captureNode.disconnect();
      } catch {}
      this.captureNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      this.micStream = null;
    }
    if (this.audioCtxIn) {
      try {
        void this.audioCtxIn.close().catch(() => undefined);
      } catch {}
      this.audioCtxIn = null;
    }
  }

  public async unlock(): Promise<boolean> {
    const context = this.ensurePlaybackContext();
    if (!context) return false;
    try {
      if (context.state === 'suspended') await context.resume();
      return context.state === 'running';
    } catch (err) {
      console.error('[AudioController] Failed to unlock audio playback:', err);
      return false;
    }
  }

  public setVolume(volume: number): void {
    this.outputVolume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.5;
    this.updateOutputGain();
  }

  public setMuted(muted: boolean): void {
    this.outputMuted = muted;
    this.updateOutputGain();
  }

  private updateOutputGain(): void {
    if (!this.outputGain || !this.audioCtxOut) return;
    this.outputGain.gain.setValueAtTime(
      this.outputMuted ? 0 : this.outputVolume,
      this.audioCtxOut.currentTime,
    );
  }

  private ensurePlaybackContext(): AudioContext | null {
    if (this.audioCtxOut && this.audioCtxOut.state !== 'closed') return this.audioCtxOut;

    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) return null;
      try {
        this.audioCtxOut = new AudioContextCtor({ sampleRate: 24000 });
      } catch {
        this.audioCtxOut = new AudioContextCtor();
      }
      this.outputGain = this.audioCtxOut.createGain();
      this.outputGain.connect(this.audioCtxOut.destination);
      this.updateOutputGain();
      this.nextPlayTime = this.audioCtxOut.currentTime;
      return this.audioCtxOut;
    } catch (err) {
      console.error('[AudioController] Failed to initialize audio playback:', err);
      this.audioCtxOut = null;
      this.outputGain = null;
      return null;
    }
  }

  public playbackClock(): { now: number; end: number } {
    const now = performance.now() / 1000;
    const context = this.audioCtxOut;
    const remaining =
      context?.state === 'running' ? Math.max(0, this.nextPlayTime - context.currentTime) : 0;
    return { now, end: now + remaining };
  }

  public playChunk(base64Pcm: string): void {
    if (this.playbackBlocked) return;
    const context = this.ensurePlaybackContext();
    if (!context) return;

    if (context.state === 'suspended') {
      void context.resume().catch((err) => {
        console.error('[AudioController] Failed to resume audio playback:', err);
      });
    }

    try {
      // 24 kHz PCM16: 48,000 bytes per second; reject an excessive backlog before allocating a buffer.
      const queuedSeconds = Math.max(0, this.nextPlayTime - context.currentTime);
      const approximateSeconds = Math.floor((base64Pcm.length * 3) / 4) / 48000;
      if (queuedSeconds + approximateSeconds > 30 || this.activeSources.length >= 2048) {
        this.clearPlayback();
        this.playbackBlocked = true;
        this.onError?.('Audio playback exceeded its buffer limit. Reconnect voice to continue.');
        return;
      }
      const arrayBuffer = this.base64ToArrayBuffer(base64Pcm);
      const int16Array = new Int16Array(arrayBuffer);
      const float32Array = new Float32Array(int16Array.length);

      for (let i = 0; i < int16Array.length; i++) {
        const val = int16Array[i] ?? 0;
        float32Array[i] = val / 32768;
      }

      const audioBuffer = context.createBuffer(1, float32Array.length, 24000);
      audioBuffer.copyToChannel(float32Array, 0);

      const source = context.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.outputGain ?? context.destination);

      const now = context.currentTime;
      if (this.nextPlayTime < now) {
        this.nextPlayTime = now + 0.02;
      }
      const startTime = Math.max(now, this.nextPlayTime);
      source.start(startTime);
      this.nextPlayTime = startTime + audioBuffer.duration;

      this.activeSources.push(source);
      source.onended = () => {
        const idx = this.activeSources.indexOf(source);
        if (idx !== -1) this.activeSources.splice(idx, 1);
        source.disconnect();
      };
    } catch (err) {
      console.error('[AudioController] Error scheduling audio chunk:', err);
    }
  }

  public clearPlayback(): void {
    this.playbackBlocked = false;
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {}
    }
    this.activeSources = [];
    if (this.audioCtxOut) {
      this.nextPlayTime = this.audioCtxOut.currentTime;
    }
  }

  private float32ToInt16(buffer: Float32Array): Int16Array {
    const l = buffer.length;
    const buf = new Int16Array(l);
    for (let i = 0; i < l; i++) {
      const sample = buffer[i] ?? 0;
      const s = Math.max(-1, Math.min(1, sample));
      buf[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return buf;
  }

  private arrayBufferToBase64(buffer: ArrayBufferLike): string {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      const b = bytes[i] ?? 0;
      binary += String.fromCharCode(b);
    }
    return window.btoa(binary);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryString = window.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }
}
