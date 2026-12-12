/**
 * Modular Live Transport primitives:
 * - Bounded tool queue with generation & AbortController cancellation propagation
 * - Provider health monitoring (latency, delivery acks, error streaks)
 * - Adaptive capture interval scheduling under backpressure / memory pressure
 */

export type ProviderHealthState = 'healthy' | 'degraded' | 'unhealthy';

export interface ProviderHealthSnapshot {
  provider: string;
  state: ProviderHealthState;
  consecutiveFailures: number;
  lastAckAt: number | null;
  lastError: string | null;
  avgLatencyMs: number;
  deliveriesAcked: number;
  deliveriesSent: number;
  lastResponseAt: number | null;
  deliveriesDropped: number;
}

export class ProviderHealthMonitor {
  private readonly stats = new Map<
    string,
    {
      consecutiveFailures: number;
      lastAckAt: number | null;
      lastError: string | null;
      latencySamples: number[];
      deliveriesAcked: number;
      deliveriesSent: number;
      lastResponseAt: number | null;
      deliveriesDropped: number;
    }
  >();

  private ensure(provider: string) {
    let rec = this.stats.get(provider);
    if (!rec) {
      rec = {
        consecutiveFailures: 0,
        lastAckAt: null,
        lastError: null,
        latencySamples: [],
        deliveriesAcked: 0,
        deliveriesSent: 0,
        lastResponseAt: null,
        deliveriesDropped: 0,
      };
      this.stats.set(provider, rec);
    }
    return rec;
  }

  public recordSent(provider: string): void {
    this.ensure(provider).deliveriesSent += 1;
  }

  public recordResponse(provider: string): void {
    const rec = this.ensure(provider);
    rec.lastResponseAt = Date.now();
    rec.consecutiveFailures = 0;
    rec.lastError = null;
  }

  public recordAck(provider: string, latencyMs?: number): void {
    const rec = this.ensure(provider);
    rec.consecutiveFailures = 0;
    rec.lastAckAt = Date.now();
    rec.lastError = null;
    rec.deliveriesAcked += 1;
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0) {
      rec.latencySamples.push(latencyMs);
      if (rec.latencySamples.length > 25) rec.latencySamples.shift();
    }
  }

  public recordFailure(provider: string, error: string, dropped = false): void {
    const rec = this.ensure(provider);
    rec.consecutiveFailures += 1;
    rec.lastError = error.slice(0, 240);
    if (dropped) rec.deliveriesDropped += 1;
  }

  public getSnapshot(provider: string): ProviderHealthSnapshot {
    const rec = this.ensure(provider);
    const state: ProviderHealthState =
      rec.consecutiveFailures >= 5
        ? 'unhealthy'
        : rec.consecutiveFailures >= 2
          ? 'degraded'
          : 'healthy';
    const avgLatencyMs =
      rec.latencySamples.length > 0
        ? Math.round(rec.latencySamples.reduce((a, b) => a + b, 0) / rec.latencySamples.length)
        : 0;
    return {
      provider,
      state,
      consecutiveFailures: rec.consecutiveFailures,
      lastAckAt: rec.lastAckAt,
      lastError: rec.lastError,
      avgLatencyMs,
      deliveriesAcked: rec.deliveriesAcked,
      deliveriesSent: rec.deliveriesSent,
      lastResponseAt: rec.lastResponseAt,
      deliveriesDropped: rec.deliveriesDropped,
    };
  }

  public getAllSnapshots(): ProviderHealthSnapshot[] {
    return Array.from(this.stats.keys()).map((p) => this.getSnapshot(p));
  }
}

/** Settle a caller even if a provider ignores abort. Late completion is discarded. */
export function awaitWithSignal<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        if (signal.aborted) abort();
        else resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
    if (signal.aborted) {
      cleanup();
      abort();
    }
  });
}

export class BoundedToolQueue {
  private chain: Promise<void> = Promise.resolve();
  private queuedCount = 0;
  private readActive = 0;
  private readonly readWaiters: Array<() => void> = [];
  private activeControllers = new Set<AbortController>();

  constructor(private readonly maxQueued = 16) {}

  public get pendingCount(): number {
    return this.queuedCount;
  }

  public enqueue(
    fn: (signal: AbortSignal) => Promise<void>,
    lane: 'mutation' | 'public-read' = 'mutation',
  ): {
    accepted: boolean;
    done: Promise<void>;
  } {
    if (this.queuedCount >= this.maxQueued) {
      return {
        accepted: false,
        done: Promise.resolve(),
      };
    }

    this.queuedCount += 1;
    const controller = new AbortController();
    this.activeControllers.add(controller);

    const execute = async () => {
      if (controller.signal.aborted) return;
      await fn(controller.signal);
    };
    const run = lane === 'public-read' ? this.runRead(execute) : this.chain.then(execute);
    if (lane === 'mutation') this.chain = run.catch(() => undefined);

    const done = run.finally(() => {
      this.queuedCount = Math.max(0, this.queuedCount - 1);
      this.activeControllers.delete(controller);
    });

    return { accepted: true, done };
  }

  private async runRead(fn: () => Promise<void>): Promise<void> {
    if (this.readActive >= 3) await new Promise<void>((resolve) => this.readWaiters.push(resolve));
    else this.readActive++;
    try {
      await fn();
    } finally {
      const next = this.readWaiters.shift();
      if (next) next();
      else this.readActive--;
    }
  }

  public cancelAll(): void {
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    this.activeControllers.clear();
  }
}

export function computeAdaptiveCaptureIntervalMs(opts: {
  baseIntervalMs: number;
  backpressured: boolean;
  memoryPressure: 'normal' | 'warning' | 'critical';
  windowVisible: boolean;
}): number {
  let interval = Math.max(250, opts.baseIntervalMs);
  if (!opts.windowVisible) interval = Math.max(interval, 5000);
  if (opts.backpressured) interval = Math.min(10_000, interval * 2);
  if (opts.memoryPressure === 'warning') interval = Math.max(interval, 3000);
  if (opts.memoryPressure === 'critical') interval = Math.max(interval, 8000);
  return interval;
}
