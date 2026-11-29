import { describe, expect, it } from 'vitest';
import { add, addLost, empty, tokensUsed, type Budget } from './budget';
import { fanOut, type BranchRunner } from './fanout';
import {
  stripThinkTags,
  synthesizeVerifyAndWrite,
  type TextInvoker,
} from './orchestrator';

const BASE_BUDGET: Budget = {
  maxBranches: 3,
  maxTurns: 8,
  stepsPerBranch: 4,
  tokenCeiling: 10_000,
  wallClockMs: 10_000,
};

describe('multi-agent budget, fan-out, and fan-in verifier gate', () => {
  it('tracks unreported token usage separately instead of silently zeroing it', () => {
    let s = empty();
    s = add(s, { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined }, 120);
    s = add(s, { inputTokens: 300, outputTokens: 50, totalTokens: 350 }, 80);
    s = addLost(s, 40);

    expect(s.calls).toBe(3);
    expect(s.unreported).toBe(2);
    expect(tokensUsed(s)).toBe(350);
    expect(s.ms).toBe(240);
  });

  it('stripThinkTags strips qwen3 reasoning prefix before </think>', () => {
    expect(stripThinkTags('Internal thoughts\n</think>\n{"verdict":"pass"}')).toBe(
      '{"verdict":"pass"}',
    );
  });

  it('fanOut stops BEFORE round when turn-budget is exceeded', async () => {
    let invoked = 0;
    const runner: BranchRunner = async () => {
      invoked += 1;
      return { text: 'ok', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
    };

    const res = await fanOut({
      runner,
      rounds: [[
        { lane: 'history', prompt: 'p1' },
        { lane: 'module', prompt: 'p2' },
        { lane: 'tests', prompt: 'p3' },
      ]],
      budget: { ...BASE_BUDGET, maxTurns: 2 },
      taskId: 'test-turns',
      stopLogPath: null,
    });

    expect(res.stop).toBe('turn-budget');
    expect(res.stoppedRound).toBe(0);
    expect(invoked).toBe(0);
    expect(res.out).toHaveLength(0);
  });

  it('fanOut checks tokenCeiling AFTER round (at fan-in) even for a single round', async () => {
    const runner: BranchRunner = async ({ lane }) => ({
      text: `lane:${lane}`,
      usage: { inputTokens: 250, outputTokens: 50, totalTokens: 300 },
    });

    const res = await fanOut({
      runner,
      rounds: [[
        { lane: 'history', prompt: 'p1' },
        { lane: 'module', prompt: 'p2' },
      ]],
      budget: { ...BASE_BUDGET, tokenCeiling: 500 },
      taskId: 'test-tokens',
      stopLogPath: null,
    });

    expect(res.stop).toBe('token-ceiling');
    expect(res.stoppedRound).toBe(0);
    expect(res.out).toHaveLength(2);
    expect(tokensUsed(res.spent)).toBe(600);
  });

  it('verifier gate blocks single write lane when ANY claim is unknown or fail', async () => {
    let wrote = false;
    const synth: TextInvoker = async () => ({
      text: JSON.stringify({
        answer: 'Summary',
        claims: [
          { id: 'C1', statement: 'Claim 1', evidence: 'src/a.ts:1' },
          { id: 'C2', statement: 'Claim 2', evidence: 'src/b.ts:2' },
        ],
      }),
      usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
    });
    let vCalls = 0;
    const verifier: TextInvoker = async () => {
      vCalls += 1;
      if (vCalls === 1) {
        return {
          text: JSON.stringify({ verdict: 'pass', reason: 'Verified', evidence: 'src/a.ts:1' }),
          usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
        };
      }
      return {
        text: JSON.stringify({ verdict: 'unknown', reason: 'Not in excerpt', evidence: '' }),
        usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
      };
    };

    const res = await synthesizeVerifyAndWrite({
      taskId: 'q-block',
      question: 'Test?',
      branches: [{ lane: 'module', text: 'src/a.ts:1 const x = 1;' }],
      failedLanes: [],
      spentSoFar: empty(),
      fanOutWallMs: 50,
      fanOutStop: 'none',
      budget: BASE_BUDGET,
      synthesizer: synth,
      verifier,
      writeArtifact: () => {
        wrote = true;
        return 'out.json';
      },
    });

    expect(res.status).toBe('blocked_verifier');
    expect(wrote).toBe(false);
    expect(res.wrotePath).toBeNull();
    expect(res.report?.results[1]?.verdict).toBe('unknown');
  });

  it('allows single write lane ONLY when all verifier verdicts are pass', async () => {
    let wrote = false;
    const synth: TextInvoker = async () => ({
      text: JSON.stringify({
        answer: 'Verified summary',
        claims: [{ id: 'C1', statement: 'Claim 1', evidence: 'src/a.ts:1' }],
      }),
      usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
    });
    const verifier: TextInvoker = async () => ({
      text: JSON.stringify({ verdict: 'pass', reason: 'Exact match', evidence: 'src/a.ts:1' }),
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
    });

    const res = await synthesizeVerifyAndWrite({
      taskId: 'q-pass',
      question: 'Test?',
      branches: [{ lane: 'module', text: 'src/a.ts:1 const x = 1;' }],
      failedLanes: [],
      spentSoFar: empty(),
      fanOutWallMs: 50,
      fanOutStop: 'none',
      budget: BASE_BUDGET,
      synthesizer: synth,
      verifier,
      writeArtifact: () => {
        wrote = true;
        return 'docs/lab4/traces/q-pass.json';
      },
    });

    expect(res.status).toBe('written');
    expect(wrote).toBe(true);
    expect(res.wrotePath).toBe('docs/lab4/traces/q-pass.json');
  });
});
