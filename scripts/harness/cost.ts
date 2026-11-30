import type { LanguageModelUsage } from 'ai';

/** null означає «провайдер не повідомив», і це НЕ те саме, що 0. */
export interface TaskCost {
  readonly task_id: string;
  readonly config: string;
  readonly model: string;
  readonly trace_id: string | null;
  readonly steps: number;
  readonly tool_calls: number;
  readonly retries: number;
  readonly input_tokens: number | null;
  readonly cache_read: number | null;
  readonly cache_write: number | null;
  readonly output_tokens: number | null;
  readonly reasoning_tokens: number | null;
  readonly duration_s: number;
  readonly passed: boolean;
  readonly escalated?: boolean;
}

/** null лишається null, поки ЖОДНА спроба цього поля не повідомила. */
function add(a: number | null, v: number | undefined): number | null {
  return v === undefined ? a : (a ?? 0) + v;
}

/**
 * usages — ОДИН totalUsage на звичайну задачу і ДВА на задачу з підняттям моделі:
 * вартість підняття = токени обох спроб, інакше звіт бреше на користь дешевої моделі.
 */
export function toTaskCost(
  base: Omit<
    TaskCost,
    'input_tokens' | 'cache_read' | 'cache_write' | 'output_tokens' | 'reasoning_tokens'
  >,
  usages: readonly LanguageModelUsage[],
): TaskCost {
  let r: TaskCost = {
    ...base,
    input_tokens: null,
    cache_read: null,
    cache_write: null,
    output_tokens: null,
    reasoning_tokens: null,
  };
  for (const u of usages) {
    r = {
      ...r,
      input_tokens: add(r.input_tokens, u.inputTokens),
      cache_read: add(r.cache_read, u.inputTokenDetails?.cacheReadTokens),
      cache_write: add(r.cache_write, u.inputTokenDetails?.cacheWriteTokens),
      output_tokens: add(r.output_tokens, u.outputTokens),
      reasoning_tokens: add(r.reasoning_tokens, u.outputTokenDetails?.reasoningTokens),
    };
  }
  return r;
}

export interface CostSummary {
  readonly tasks: number;
  readonly passed: number;
  readonly pass_share: number;
  readonly escalations: number;
  readonly input_tokens: number;
  readonly input_reported: string;
  readonly cache_read: number;
  readonly cache_read_reported: string;
  readonly cache_write: number;
  readonly cache_write_reported: string;
  readonly output_tokens: number;
  readonly output_reported: string;
  readonly reasoning_tokens: number;
  readonly reasoning_reported: string;
  readonly total_tokens: number;
  readonly duration_s: number;
  readonly tokens_per_passed: number | null;
}

/** Зведення: сума окремо, і ОКРЕМО — скількома задачами поле взагалі повідомлене. */
export function summarise(rows: readonly TaskCost[]): CostSummary {
  const sum = (f: (r: TaskCost) => number | null) => rows.reduce((a, r) => a + (f(r) ?? 0), 0);
  const reported = (f: (r: TaskCost) => number | null) => rows.filter((r) => f(r) !== null).length;
  const passed = rows.filter((r) => r.passed).length;
  const escalations = rows.filter((r) => r.escalated === true).length;
  const inputs = sum((r) => r.input_tokens);
  const outputs = sum((r) => r.output_tokens);
  const totalTokens = inputs + outputs;
  const durationS = Math.round(sum((r) => r.duration_s) * 10) / 10;

  return {
    tasks: rows.length,
    passed,
    pass_share: rows.length === 0 ? 0 : passed / rows.length,
    escalations,
    input_tokens: inputs,
    input_reported: `${reported((r) => r.input_tokens)}/${rows.length}`,
    cache_read: sum((r) => r.cache_read),
    cache_read_reported: `${reported((r) => r.cache_read)}/${rows.length}`,
    cache_write: sum((r) => r.cache_write),
    cache_write_reported: `${reported((r) => r.cache_write)}/${rows.length}`,
    output_tokens: outputs,
    output_reported: `${reported((r) => r.output_tokens)}/${rows.length}`,
    reasoning_tokens: sum((r) => r.reasoning_tokens),
    reasoning_reported: `${reported((r) => r.reasoning_tokens)}/${rows.length}`,
    total_tokens: totalTokens,
    duration_s: durationS,
    tokens_per_passed: passed === 0 ? null : Math.round(totalTokens / passed),
  };
}

export interface RetryDecision {
  readonly retryable: boolean;
  readonly waitMs: number;
  readonly kind: 'rpm_rate_limit' | 'transient' | 'hard_quota' | 'fatal';
  readonly detail: string;
}

/**
 * Розрізняє тимчасовий хвилинний RPM / 503 (можна повторити після паузи)
 * і жорстку добову стелю RPD / enforced_spend_limit_reached (повторювати не можна).
 */
export function classifyQuotaError(err: unknown): RetryDecision {
  const e = err as {
    message?: unknown;
    statusCode?: unknown;
    responseBody?: unknown;
    data?: unknown;
    cause?: { message?: unknown; statusCode?: unknown; responseBody?: unknown; data?: unknown };
  } | null;

  const status =
    typeof e?.statusCode === 'number'
      ? e.statusCode
      : typeof e?.cause?.statusCode === 'number'
        ? e.cause.statusCode
        : 0;

  const raw = [
    typeof e?.message === 'string' ? e.message : String(err),
    typeof e?.responseBody === 'string' ? e.responseBody : '',
    e?.data !== undefined ? JSON.stringify(e.data) : '',
    typeof e?.cause?.message === 'string' ? e.cause.message : '',
    typeof e?.cause?.responseBody === 'string' ? e.cause.responseBody : '',
    e?.cause?.data !== undefined ? JSON.stringify(e.cause.data) : '',
  ].join('\n');

  const secMatch =
    raw.match(/retry in\s+(\d+(?:\.\d+)?)s/i) ??
    raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  const parsedSec = secMatch ? Number(secMatch[1]) : null;
  const quotaIdMatch = raw.match(/"quotaId"\s*:\s*"([^"]+)"/);
  const quotaValMatch = raw.match(/"quotaValue"\s*:\s*"([^"]+)"/);

  const detailParts = [
    status ? `HTTP ${status}` : '',
    quotaIdMatch ? `quotaId=${quotaIdMatch[1]}` : '',
    quotaValMatch ? `limit=${quotaValMatch[1]}` : '',
    parsedSec !== null && Number.isFinite(parsedSec) ? `retry=${Math.ceil(parsedSec)}s` : '',
  ].filter(Boolean);
  const detail =
    detailParts.length > 0
      ? detailParts.join(' ')
      : (raw.split(/\r?\n/)[0] ?? 'unknown error').slice(0, 140);

  if (/enforced_spend_limit_reached|RequestsPerDay|PerDay|free_tier_requests.*per day/i.test(raw)) {
    return { retryable: false, waitMs: 0, kind: 'hard_quota', detail };
  }

  if (parsedSec !== null && Number.isFinite(parsedSec) && parsedSec > 180) {
    return { retryable: false, waitMs: 0, kind: 'hard_quota', detail };
  }

  if (status === 429 || /429|RESOURCE_EXHAUSTED|exceeded your current quota|rate.?limit/i.test(raw)) {
    const waitSec = parsedSec !== null && Number.isFinite(parsedSec) ? Math.ceil(parsedSec) + 2 : 35;
    const waitMs = Math.min(Math.max(waitSec * 1000, 10_000), 75_000);
    return { retryable: true, waitMs, kind: 'rpm_rate_limit', detail };
  }

  if (status === 503 || status === 500 || /503|500|high demand|overloaded|ECONNRESET|ETIMEDOUT|fetch failed/i.test(raw)) {
    return { retryable: true, waitMs: 5_000, kind: 'transient', detail };
  }

  return { retryable: false, waitMs: 0, kind: 'fatal', detail };
}
