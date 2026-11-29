import { effectivePrice, type ModelSpec } from '../models';

export type StopReason =
  | 'budget_tokens'
  | 'budget_usd'
  | 'budget_calls'
  | 'budget_time';

export interface BudgetLimits {
  readonly maxTokens: number;
  readonly maxUsd: number;
  readonly maxCalls: number;
  readonly maxWallMs: number;
}

export interface CallUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly durationMs: number;
}

export interface BudgetSnapshot {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly wallMs: number;
  readonly stopReason: StopReason | null;
}

export class BudgetTracker {
  private calls = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private costUsd = 0;
  private readonly startedAtMs: number;
  private stopReason: StopReason | null = null;

  constructor(
    private readonly limits: BudgetLimits,
    nowMs: number = Date.now(),
  ) {
    this.startedAtMs = nowMs;
  }

  /** Перевіряє стан бюджету без резервування нового виклику. */
  checkState(nowMs: number = Date.now()): StopReason | null {
    if (this.stopReason !== null) return this.stopReason;
    if (this.inputTokens + this.outputTokens >= this.limits.maxTokens) {
      this.stopReason = 'budget_tokens';
      return this.stopReason;
    }
    if (this.costUsd >= this.limits.maxUsd) {
      this.stopReason = 'budget_usd';
      return this.stopReason;
    }
    if (nowMs - this.startedAtMs >= this.limits.maxWallMs) {
      this.stopReason = 'budget_time';
      return this.stopReason;
    }
    return null;
  }

  /** Синхронно перевіряє ліміти й резервує слот виклику (безпечно для Promise.all). */
  reserveCall(nowMs: number = Date.now()): StopReason | null {
    const existing = this.checkState(nowMs);
    if (existing !== null) return existing;
    if (this.calls >= this.limits.maxCalls) {
      this.stopReason = 'budget_calls';
      return this.stopReason;
    }
    this.calls += 1;
    return null;
  }

  record(
    spec: ModelSpec,
    inputTokens: number,
    outputTokens: number,
    durationMs: number,
    nowMs: number = Date.now(),
  ): CallUsage {
    const safeIn = Math.max(0, Math.round(inputTokens));
    const safeOut = Math.max(0, Math.round(outputTokens));
    const price = effectivePrice(spec);
    const costUsd =
      (safeIn / 1_000_000) * price.inputPerMTok +
      (safeOut / 1_000_000) * price.outputPerMTok;

    this.inputTokens += safeIn;
    this.outputTokens += safeOut;
    this.costUsd += costUsd;
    this.checkState(nowMs);

    return {
      inputTokens: safeIn,
      outputTokens: safeOut,
      totalTokens: safeIn + safeOut,
      costUsd,
      durationMs,
    };
  }

  snapshot(nowMs: number = Date.now()): BudgetSnapshot {
    return {
      calls: this.calls,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens,
      costUsd: Number(this.costUsd.toFixed(6)),
      wallMs: Math.max(0, nowMs - this.startedAtMs),
      stopReason: this.stopReason,
    };
  }
}
