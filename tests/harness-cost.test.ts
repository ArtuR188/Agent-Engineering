import type { LanguageModelUsage } from 'ai';
import { describe, expect, it } from 'vitest';

import { classifyQuotaError, summarise, toTaskCost } from '../scripts/harness/cost';

function makeUsage(overrides: Partial<LanguageModelUsage> = {}): LanguageModelUsage {
  return {
    inputTokens: 100,
    inputTokenDetails: {
      noCacheTokens: 100,
      cacheReadTokens: undefined,
      cacheWriteTokens: undefined,
    },
    outputTokens: 40,
    outputTokenDetails: {
      textTokens: 40,
      reasoningTokens: undefined,
    },
    totalTokens: 140,
    ...overrides,
  };
}

describe('scripts/harness/cost', () => {
  it('зберігає null для неповідомлених полів замість 0', () => {
    const row = toTaskCost(
      {
        task_id: 't-01',
        config: 'A-cheap-escalate',
        model: 'gemini-3.5-flash-lite',
        trace_id: 'abc',
        steps: 2,
        tool_calls: 1,
        retries: 0,
        duration_s: 3.2,
        passed: true,
        escalated: false,
      },
      [makeUsage()],
    );

    expect(row.input_tokens).toBe(100);
    expect(row.output_tokens).toBe(40);
    expect(row.cache_read).toBeNull();
    expect(row.cache_write).toBeNull();
    expect(row.reasoning_tokens).toBeNull();
  });

  it('сумує totalUsage обох спроб при піднятті моделі', () => {
    const first = makeUsage({ inputTokens: 120, outputTokens: 30 });
    const second = makeUsage({
      inputTokens: 200,
      outputTokens: 80,
      outputTokenDetails: { textTokens: 30, reasoningTokens: 50 },
    });
    const row = toTaskCost(
      {
        task_id: 't-02',
        config: 'A-cheap-escalate',
        model: 'gemini-3.5-flash-lite -> gemini-3.6-flash',
        trace_id: 'def',
        steps: 5,
        tool_calls: 3,
        retries: 1,
        duration_s: 7.5,
        passed: true,
        escalated: true,
      },
      [first, second],
    );

    expect(row.input_tokens).toBe(320);
    expect(row.output_tokens).toBe(110);
    expect(row.reasoning_tokens).toBe(50);
    expect(row.cache_read).toBeNull();
  });

  it('рахує tokens_per_passed і окремо кількість повідомлених полів', () => {
    const r1 = toTaskCost(
      {
        task_id: 't-01',
        config: 'B-strong',
        model: 'gemini-3.6-flash',
        trace_id: '1',
        steps: 2,
        tool_calls: 1,
        retries: 0,
        duration_s: 4.0,
        passed: true,
        escalated: false,
      },
      [makeUsage({ inputTokens: 300, outputTokens: 100, outputTokenDetails: { textTokens: 40, reasoningTokens: 60 } })],
    );
    const r2 = toTaskCost(
      {
        task_id: 't-02',
        config: 'B-strong',
        model: 'gemini-3.6-flash',
        trace_id: '2',
        steps: 2,
        tool_calls: 1,
        retries: 0,
        duration_s: 6.0,
        passed: false,
        escalated: false,
      },
      [makeUsage({ inputTokens: 200, outputTokens: 100 })],
    );

    const s = summarise([r1, r2]);
    expect(s.tasks).toBe(2);
    expect(s.passed).toBe(1);
    expect(s.pass_share).toBe(0.5);
    expect(s.tokens_per_passed).toBe(700);
    expect(s.reasoning_reported).toBe('1/2');
    expect(s.cache_read_reported).toBe('0/2');
  });

  it('розрізняє тимчасовий RPM 429 і жорстку добову стелю RPD / spend cap', () => {
    const rpm = classifyQuotaError(
      new Error('You exceeded your current quota. Please retry in 22s.'),
    );
    expect(rpm.retryable).toBe(true);
    expect(rpm.kind).toBe('rpm_rate_limit');
    expect(rpm.waitMs).toBe(24_000);

    const rpd = classifyQuotaError(
      new Error('GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded. Please retry in 11079s.'),
    );
    expect(rpd.retryable).toBe(false);
    expect(rpd.kind).toBe('hard_quota');

    const spendCap = classifyQuotaError(new Error('429 enforced_spend_limit_reached'));
    expect(spendCap.retryable).toBe(false);
    expect(spendCap.kind).toBe('hard_quota');
  });});
