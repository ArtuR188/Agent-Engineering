import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getReady } from '../app/api/ready/route';
import {
  checkDailyBudget,
  recordUsage,
  type BudgetStore,
  type DayCounters,
} from '../src/budget';
import { isAgentEnabled, probeFlagStore } from '../src/flags';
import { withTaskSpan } from '../scripts/harness/with-task-span';

function makeMemoryBudgetStore(initial?: Partial<DayCounters>): BudgetStore {
  const map = new Map<string, DayCounters>();
  return {
    async load(date: string): Promise<DayCounters> {
      return (
        map.get(date) ?? {
          date,
          requests: initial?.requests ?? 0,
          inputTokens: initial?.inputTokens ?? 0,
          outputTokens: initial?.outputTokens ?? 0,
        }
      );
    },
    async increment(date, delta): Promise<void> {
      const cur = await this.load(date);
      map.set(date, {
        date,
        requests: cur.requests + delta.requests,
        inputTokens: cur.inputTokens + delta.inputTokens,
        outputTokens: cur.outputTokens + delta.outputTokens,
      });
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Step 06 hardening: flags, daily budget cap, /api/ready, and task span', () => {
  it('isAgentEnabled enables ONLY on explicit true and fails closed on store outage', async () => {
    expect(await isAgentEnabled(async () => true)).toBe(true);
    expect(await isAgentEnabled(async () => false)).toBe(false);
    expect(await isAgentEnabled(async () => 'true')).toBe(false);
    expect(await isAgentEnabled(async () => undefined)).toBe(false);
    expect(
      await isAgentEnabled(async () => {
        throw new Error('Edge Config unreachable');
      }),
    ).toBe(false);
  });

  it('probeFlagStore distinguishes store reachability from flag=false', async () => {
    expect(await probeFlagStore(async () => false)).toBe(true);
    expect(
      await probeFlagStore(async () => {
        throw new Error('timeout');
      }),
    ).toBe(false);
  });

  it('checkDailyBudget + recordUsage enforce request, input, and output caps', async () => {
    const store = makeMemoryBudgetStore();
    const limits = { requests: 2, inputTokens: 1000, outputTokens: 200 };

    expect((await checkDailyBudget(limits, store, '2026-11-30')).ok).toBe(true);
    await recordUsage({ inputTokens: 400, outputTokens: 50 }, store, '2026-11-30');
    expect((await checkDailyBudget(limits, store, '2026-11-30')).ok).toBe(true);

    await recordUsage({ inputTokens: 300, outputTokens: 50 }, store, '2026-11-30');
    const capped = await checkDailyBudget(limits, store, '2026-11-30');
    expect(capped.ok).toBe(false);
    expect(capped.reason).toBe('requests');
  });

  it('checkDailyBudget enforces token caps and fails closed when store throws', async () => {
    const tokStore = makeMemoryBudgetStore({ inputTokens: 1200 });
    const tokRes = await checkDailyBudget(
      { requests: 50, inputTokens: 1000, outputTokens: 200 },
      tokStore,
      '2026-11-30',
    );
    expect(tokRes.ok).toBe(false);
    expect(tokRes.reason).toBe('input_tokens');

    const brokenStore: BudgetStore = {
      async load() {
        throw new Error('Redis down');
      },
      async increment() {
        throw new Error('Redis down');
      },
    };
    const downRes = await checkDailyBudget(
      { requests: 50, inputTokens: 1000, outputTokens: 200 },
      brokenStore,
      '2026-11-30',
    );
    expect(downRes.ok).toBe(false);
    expect(downRes.reason).toBe('budget_store_unavailable');
  });

  it('GET /api/ready returns 503 without calling model when flagStore and budget store are unconfigured', async () => {
    vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', 'test-dummy-placeholder');
    vi.stubEnv('EDGE_CONFIG', '');
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    vi.stubEnv('GLOBAL_CONFIG', '');
    vi.stubEnv('KV_REST_API_URL', '');
    vi.stubEnv('KV_REST_API_TOKEN', '');

    const res = await getReady();
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      ok: boolean;
      checks: { key: boolean; flagStore: boolean; budget: boolean };
    };
    expect(body.ok).toBe(false);
    expect(body.checks.key).toBe(true);
    expect(body.checks.flagStore).toBe(false);
    expect(body.checks.budget).toBe(false);
  });

  it('withTaskSpan returns a traceId and propagates fn result', async () => {
    const result = await withTaskSpan('t-hardening', async (traceId) => ({
      traceId,
      ok: true,
    }));
    expect(result.ok).toBe(true);
    expect(typeof result.traceId).toBe('string');
    expect(result.traceId.length).toBeGreaterThan(0);
  });
});
