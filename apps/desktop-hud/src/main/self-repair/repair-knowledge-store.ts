import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { IncidentCategory, IncidentOriginDomain, KnowledgeEntry } from './types.js';

export class RepairKnowledgeStore {
  private entries: KnowledgeEntry[] = [];

  constructor(private readonly storePath: string) {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.storePath)) {
      this.entries = [];
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, 'utf8')) as {
        entries?: KnowledgeEntry[];
      };
      this.entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    } catch {
      this.entries = [];
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.${Date.now()}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ updatedAt: new Date().toISOString(), entries: this.entries }, null, 2),
      'utf8',
    );
    renameSync(tmp, this.storePath);
  }

  public recordRepairOutcome(input: {
    category: IncidentCategory;
    originDomain: IncidentOriginDomain;
    cause: string;
    diagnosticProcedure: string;
    failedHypotheses: string[];
    verifiedRepairSummary?: string;
    regressionTests: string[];
    durationMs: number;
  }): KnowledgeEntry {
    const existing = this.entries.find(
      (e) => e.category === input.category && e.cause === input.cause,
    );
    const now = new Date().toISOString();
    if (existing) {
      const prevTotal = existing.avgRepairDurationMs * existing.recurrenceCount;
      existing.recurrenceCount += 1;
      existing.avgRepairDurationMs = Math.round(
        (prevTotal + input.durationMs) / existing.recurrenceCount,
      );
      existing.lastSeenAt = now;
      existing.failedHypotheses = Array.from(
        new Set([...existing.failedHypotheses, ...input.failedHypotheses]),
      );
      existing.regressionTests = Array.from(
        new Set([...existing.regressionTests, ...input.regressionTests]),
      );
      if (input.verifiedRepairSummary) {
        existing.verifiedRepairSummary = input.verifiedRepairSummary;
      }
      this.persist();
      return { ...existing };
    }

    const entry: KnowledgeEntry = {
      id: `rk_${Date.now()}_${this.entries.length + 1}`,
      category: input.category,
      originDomain: input.originDomain,
      cause: input.cause,
      diagnosticProcedure: input.diagnosticProcedure,
      failedHypotheses: [...input.failedHypotheses],
      verifiedRepairSummary: input.verifiedRepairSummary,
      regressionTests: [...input.regressionTests],
      recurrenceCount: 1,
      lastSeenAt: now,
      avgRepairDurationMs: Math.max(0, Math.round(input.durationMs)),
    };
    this.entries.push(entry);
    if (this.entries.length > 500) {
      this.entries.splice(0, this.entries.length - 500);
    }
    this.persist();
    return { ...entry };
  }

  public findByCategory(category: IncidentCategory): KnowledgeEntry[] {
    return this.entries
      .filter((e) => e.category === category)
      .sort((a, b) => b.recurrenceCount - a.recurrenceCount);
  }

  public listAll(): KnowledgeEntry[] {
    return [...this.entries];
  }
}
