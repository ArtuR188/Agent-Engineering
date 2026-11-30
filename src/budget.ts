import type { LanguageModelUsage } from 'ai';
import { readDynamicMaxRequests } from './flags';

export interface DayCounters {
  readonly date: string;
  readonly requests: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface DayLimits {
  readonly requests: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export type UsageLike = Pick<LanguageModelUsage, 'inputTokens' | 'outputTokens'>;

export interface BudgetStore {
  load(date: string): Promise<DayCounters>;
  increment(
    date: string,
    delta: { requests: number; inputTokens: number; outputTokens: number },
  ): Promise<void>;
}

/**
 * Ліміти свідомо нижчі за квоту Free Tier з AI Studio (2026-11-30):
 * gemini-3.5-flash-lite = 15 RPM / 250K TPM / 500 RPD.
 */
export const DEFAULT_DAY_LIMITS: DayLimits = {
  requests: 200,
  inputTokens: 1_000_000,
  outputTokens: 200_000,
};

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export async function resolveDayLimits(): Promise<DayLimits> {
  const dynReq = await readDynamicMaxRequests();
  return {
    requests:
      dynReq ?? parsePositiveInt(process.env.DAILY_MAX_REQUESTS, DEFAULT_DAY_LIMITS.requests),
    inputTokens: parsePositiveInt(
      process.env.DAILY_MAX_INPUT_TOKENS,
      DEFAULT_DAY_LIMITS.inputTokens,
    ),
    outputTokens: parsePositiveInt(
      process.env.DAILY_MAX_OUTPUT_TOKENS,
      DEFAULT_DAY_LIMITS.outputTokens,
    ),
  };
}

/**
 * Спільне сховище Upstash Redis REST API (Free: 500K commands/mo, 256 MB).
 * Атомарний інкремент: команда Redis HINCRBY через /pipeline — без втрати запитів під конкурентністю.
 */
export function createUpstashBudgetStore(
  restUrl: string | undefined = process.env.UPSTASH_REDIS_REST_URL?.trim() || process.env.KV_REST_API_URL?.trim(),
  restToken: string | undefined = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || process.env.KV_REST_API_TOKEN?.trim(),
  fetchImpl: typeof fetch = fetch,
): BudgetStore {
  const getConfig = () => {
    if (!restUrl?.trim() || !restToken?.trim()) {
      throw new Error('UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not configured');
    }
    return {
      url: restUrl.trim().replace(/\/+$/, ''),
      token: restToken.trim(),
    };
  };

  return {
    async load(date: string): Promise<DayCounters> {
      const { url, token } = getConfig();
      const key = `lab4:budget:${date}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify(['HGETALL', key]),
      });
      if (!res.ok) throw new Error(`Upstash Redis HTTP ${res.status}`);
      const data = (await res.json()) as { result?: string[] | null };
      const arr = Array.isArray(data.result) ? data.result : [];
      const map: Record<string, number> = {};
      for (let i = 0; i + 1 < arr.length; i += 2) {
        const k = arr[i];
        const v = Number(arr[i + 1] ?? 0);
        if (k !== undefined && Number.isFinite(v)) map[k] = v;
      }
      return {
        date,
        requests: map.requests ?? 0,
        inputTokens: map.inputTokens ?? 0,
        outputTokens: map.outputTokens ?? 0,
      };
    },

    async increment(date, delta): Promise<void> {
      const { url, token } = getConfig();
      const key = `lab4:budget:${date}`;
      const commands: Array<Array<string | number>> = [
        ['HINCRBY', key, 'requests', Math.max(0, Math.round(delta.requests))],
        ['HINCRBY', key, 'inputTokens', Math.max(0, Math.round(delta.inputTokens))],
        ['HINCRBY', key, 'outputTokens', Math.max(0, Math.round(delta.outputTokens))],
        ['EXPIRE', key, 172_800],
      ];
      const res = await fetchImpl(`${url}/pipeline`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify(commands),
      });
      if (!res.ok) throw new Error(`Upstash Redis pipeline HTTP ${res.status}`);
    },
  };
}

export interface BudgetCheckResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly counters?: DayCounters;
  readonly limits?: DayLimits;
}

export async function checkDailyBudget(
  limits?: DayLimits,
  store: BudgetStore = createUpstashBudgetStore(),
  today: string = new Date().toISOString().slice(0, 10),
): Promise<BudgetCheckResult> {
  const effectiveLimits = limits ?? (await resolveDayLimits());
  try {
    const c = await store.load(today);
    if (c.requests >= effectiveLimits.requests) {
      return { ok: false, reason: 'requests', counters: c, limits: effectiveLimits };
    }
    if (c.inputTokens >= effectiveLimits.inputTokens) {
      return { ok: false, reason: 'input_tokens', counters: c, limits: effectiveLimits };
    }
    if (c.outputTokens >= effectiveLimits.outputTokens) {
      return { ok: false, reason: 'output_tokens', counters: c, limits: effectiveLimits };
    }
    return { ok: true, counters: c, limits: effectiveLimits };
  } catch {
    return { ok: false, reason: 'budget_store_unavailable', limits: effectiveLimits };
  }
}

/** Записує totalUsage після прогону атомарним HINCRBY (undefined -> 0 лише в інкременті). */
export async function recordUsage(
  u: UsageLike | undefined,
  store: BudgetStore = createUpstashBudgetStore(),
  today: string = new Date().toISOString().slice(0, 10),
): Promise<void> {
  await store.increment(today, {
    requests: 1,
    inputTokens: u?.inputTokens ?? 0,
    outputTokens: u?.outputTokens ?? 0,
  });
}
