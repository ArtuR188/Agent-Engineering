import { describe, expect, it } from 'vitest';
import { CATALOG } from '../models';
import {
  runMultiAgent,
  runSingleAgent,
  stripThinkTags,
  type BoundModel,
  type FileSnippet,
} from './orchestrator';

const SAMPLE_FILES: readonly FileSnippet[] = [
  { path: 'src/a.ts', content: 'export const x = obj[k];' },
  { path: 'src/b.ts', content: 'export const y = parseInt(s, 10);' },
  { path: 'src/c.ts', content: 'export const z = arr.join();' },
];

function makeMockModel(
  spec: BoundModel['spec'],
  text: string,
  inputTokens = 100,
  outputTokens = 50,
): BoundModel {
  return {
    spec,
    invoke: async () => ({ text, inputTokens, outputTokens }),
  };
}

describe('multi-agent orchestrator & budget', () => {
  it('stripThinkTags strips qwen3 reasoning prefix before </think>', () => {
    const raw = 'Internal thoughts...\n</think>\n\n{"verdicts":[]}';
    expect(stripThinkTags(raw)).toBe('{"verdicts":[]}');
  });

  it('runSingleAgent completes within budget and tracks tokens and cost', async () => {
    const model = makeMockModel(
      CATALOG['gemini-3.5-flash-lite'],
      JSON.stringify({
        findings: [
          {
            file: 'src/a.ts',
            line: 1,
            severity: 'high',
            claim: 'Prototype lookup risk',
            quote: 'obj[k]',
          },
        ],
      }),
      500,
      100,
    );

    const res = await runSingleAgent(SAMPLE_FILES, model, {
      maxTokens: 10_000,
      maxUsd: 0.5,
      maxCalls: 5,
      maxWallMs: 30_000,
    });

    expect(res.status).toBe('completed');
    expect(res.stopReason).toBeNull();
    expect(res.findings).toHaveLength(1);
    expect(res.totals.calls).toBe(1);
    expect(res.totals.totalTokens).toBe(600);
    expect(res.totals.costUsd).toBeGreaterThan(0);
  });

  it('runMultiAgent runs 3 workers + independent verifier from a different family', async () => {
    const worker = makeMockModel(
      CATALOG['gemini-3.5-flash-lite'],
      JSON.stringify({
        findings: [
          {
            file: 'src/a.ts',
            line: 1,
            severity: 'medium',
            claim: 'Unchecked index',
            quote: 'obj[k]',
          },
        ],
      }),
      200,
      80,
    );
    const verifier = makeMockModel(
      CATALOG['ollama-chat'],
      'Thinking...\n</think>\n' +
        JSON.stringify({
          verdicts: [
            { index: 0, supported: true, reason: 'Confirmed in snippet' },
            { index: 1, supported: false, reason: 'Duplicate' },
            { index: 2, supported: true, reason: 'Confirmed' },
          ],
        }),
      400,
      120,
    );

    const res = await runMultiAgent(SAMPLE_FILES, worker, verifier, {
      maxTokens: 20_000,
      maxUsd: 0.5,
      maxCalls: 6,
      maxWallMs: 30_000,
    });

    expect(res.status).toBe('completed');
    expect(res.spans).toHaveLength(4);
    expect(res.spans[0]?.provider).toBe('google');
    expect(res.spans[3]?.provider).toBe('ollama');
    expect(res.findings).toHaveLength(3);
    expect(res.verifiedFindings).toHaveLength(2);
    expect(res.rejectedCount).toBe(1);
  });

  it('stops mid-run with budget_calls and skips remaining worker and verifier', async () => {
    let verifierCalled = false;
    const worker = makeMockModel(
      CATALOG['gemini-3.5-flash-lite'],
      JSON.stringify({ findings: [] }),
      150,
      50,
    );
    const verifier: BoundModel = {
      spec: CATALOG['ollama-chat'],
      invoke: async () => {
        verifierCalled = true;
        return { text: '{"verdicts":[]}', inputTokens: 10, outputTokens: 10 };
      },
    };

    const res = await runMultiAgent(SAMPLE_FILES, worker, verifier, {
      maxTokens: 20_000,
      maxUsd: 0.5,
      maxCalls: 2,
      maxWallMs: 30_000,
    });

    expect(res.status).toBe('stopped_budget');
    expect(res.stopReason).toBe('budget_calls');
    expect(res.totals.calls).toBe(2);
    expect(verifierCalled).toBe(false);
    expect(res.spans.filter((s) => s.status === 'stopped_budget')).toHaveLength(2);
  });

  it('stops before fan-in verifier when worker token usage hits maxTokens', async () => {
    let verifierCalled = false;
    const worker = makeMockModel(
      CATALOG['gemini-3.5-flash-lite'],
      JSON.stringify({ findings: [] }),
      400,
      200,
    );
    const verifier: BoundModel = {
      spec: CATALOG['ollama-chat'],
      invoke: async () => {
        verifierCalled = true;
        return { text: '{"verdicts":[]}', inputTokens: 10, outputTokens: 10 };
      },
    };

    const res = await runMultiAgent(SAMPLE_FILES, worker, verifier, {
      maxTokens: 1000,
      maxUsd: 0.5,
      maxCalls: 10,
      maxWallMs: 30_000,
    });

    expect(res.status).toBe('stopped_budget');
    expect(res.stopReason).toBe('budget_tokens');
    expect(verifierCalled).toBe(false);
  });
});
