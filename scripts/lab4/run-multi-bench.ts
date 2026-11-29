import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateText, type LanguageModel } from 'ai';
import { google } from '@ai-sdk/google';
import { CATALOG, MODELS, type ModelSpec } from '../../src/models';
import {
  runMultiAgent,
  runSingleAgent,
  type BoundModel,
  type FileSnippet,
  type RunResult,
} from '../../src/multi/orchestrator';

function loadEnvLocal(): void {
  if (!existsSync('.env.local')) return;
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    const key = m?.[1];
    const val = m?.[2];
    if (key && val !== undefined && !process.env[key] && val.trim() !== '') {
      process.env[key] = val.trim().replace(/^["']|["']$/g, '');
    }
  }
}

function bindAiSdkModel(spec: ModelSpec, model: LanguageModel): BoundModel {
  return {
    spec,
    invoke: async ({ system, prompt }) => {
      const res = await generateText({
        model,
        system,
        prompt,
        maxRetries: 1,
        abortSignal: AbortSignal.timeout(45_000),
      });
      const inputTokens = res.totalUsage?.inputTokens ?? res.usage?.inputTokens ?? 0;
      const outputTokens = res.totalUsage?.outputTokens ?? res.usage?.outputTokens ?? 0;
      return { text: res.text, inputTokens, outputTokens };
    },
  };
}

interface OllamaChatChunk {
  readonly message?: { readonly content?: string };
  readonly done?: boolean;
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
  readonly error?: string;
}

/** Потоковий виклик Ollama /api/chat: уникає HeadersTimeoutError на повільному CPU. */
const VERIFIER_FORMAT: Record<string, unknown> = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          supported: { type: 'boolean' },
          reason: { type: 'string' },
        },
        required: ['index', 'supported', 'reason'],
      },
    },
  },
  required: ['verdicts'],
};

function bindOllamaStreamModel(
  spec: ModelSpec,
  format?: Record<string, unknown>,
): BoundModel {
  const baseUrl = (spec.baseUrl ?? 'http://localhost:11434').replace(/\/+$/, '');
  return {
    spec,
    invoke: async ({ system, prompt }) => {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          model: spec.id,
          stream: true,
          think: false,
          ...(format !== undefined ? { format } : {}),
          options: {
            temperature: 0,
            num_ctx: 2048,
            num_predict: 400,
          },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
        }),
      });
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        throw new Error(`Ollama HTTP ${res.status}: ${body.slice(0, 200)}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let text = '';
      let inputTokens = 0;
      let outputTokens = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const chunk = JSON.parse(trimmed) as OllamaChatChunk;
          if (chunk.error) throw new Error(`Ollama error: ${chunk.error}`);
          if (chunk.message?.content) text += chunk.message.content;
          if (chunk.done) {
            inputTokens = chunk.prompt_eval_count ?? 0;
            outputTokens = chunk.eval_count ?? 0;
          }
        }
      }
      return { text, inputTokens, outputTokens };
    },
  };
}

function summarize(name: string, r: RunResult): Record<string, unknown> {
  return {
    run: name,
    mode: r.mode,
    status: r.status,
    stopReason: r.stopReason,
    calls: r.totals.calls,
    inputTokens: r.totals.inputTokens,
    outputTokens: r.totals.outputTokens,
    totalTokens: r.totals.totalTokens,
    costUsd: r.totals.costUsd,
    wallMs: r.totals.wallMs,
    findings: r.findings.length,
    verified: r.verifiedFindings.length,
    rejected: r.rejectedCount,
  };
}

async function main(): Promise<void> {
  loadEnvLocal();

  const forkDir =
    process.argv[2] ??
    process.env.FORK_DIR ?? '../lab4-fork-node-cron';

  const targetPaths = [
    'src/pattern/conversion/nicknames.ts',
    'src/pattern/conversion/range-conversion.ts',
    'src/pattern/conversion/asterisk-to-range-conversion.ts',
  ];

  const files: FileSnippet[] = targetPaths.map((rel) => ({
    path: rel,
    content: readFileSync(join(forkDir, rel), 'utf8'),
  }));

  const geminiSpec = CATALOG['gemini-3.5-flash-lite'];
  const ollamaId = process.env.OLLAMA_MODEL?.trim() || MODELS.local.id;
  const ollamaBase = (
    process.env.OLLAMA_BASE_URL?.trim() ||
    MODELS.local.baseUrl ||
    'http://localhost:11434'
  ).replace(/\/+$/, '');
  const ollamaSpec: ModelSpec = { ...MODELS.local, id: ollamaId, baseUrl: ollamaBase };

  const workerModel = bindAiSdkModel(geminiSpec, google(geminiSpec.id));
  const verifierModel = bindOllamaStreamModel(ollamaSpec, VERIFIER_FORMAT);

  console.log('=== Run 1: Single-agent baseline (Gemini) ===');
  const singleRes = await runSingleAgent(files, workerModel, {
    maxTokens: 20_000,
    maxUsd: 0.1,
    maxCalls: 3,
    maxWallMs: 120_000,
  });
  console.log(`Run 1 done in ${singleRes.totals.wallMs} ms (${singleRes.findings.length} findings)`);

  console.log('=== Run 2: Multi-agent fan-out (3x Gemini) + fan-in verifier (Ollama stream) ===');
  const multiRes = await runMultiAgent(files, workerModel, verifierModel, {
    maxTokens: 25_000,
    maxUsd: 0.1,
    maxCalls: 6,
    maxWallMs: 180_000,
  });
  console.log(`Run 2 done in ${multiRes.totals.wallMs} ms (verified ${multiRes.verifiedFindings.length}/${multiRes.findings.length})`);

  console.log('=== Run 3: Multi-agent STOPPED by tight budget (maxCalls=2) ===');
  const stoppedRes = await runMultiAgent(files, workerModel, verifierModel, {
    maxTokens: 25_000,
    maxUsd: 0.1,
    maxCalls: 2,
    maxWallMs: 180_000,
  });
  console.log(`Run 3 done in ${stoppedRes.totals.wallMs} ms (status=${stoppedRes.status}, reason=${stoppedRes.stopReason})`);

  const traceDir = 'docs/lab4/traces';
  mkdirSync(traceDir, { recursive: true });
  writeFileSync(join(traceDir, 'step03-single.json'), JSON.stringify(singleRes, null, 2) + '\n', 'utf8');
  writeFileSync(join(traceDir, 'step03-multi.json'), JSON.stringify(multiRes, null, 2) + '\n', 'utf8');
  writeFileSync(join(traceDir, 'step03-multi-stopped.json'), JSON.stringify(stoppedRes, null, 2) + '\n', 'utf8');

  console.log('=== BENCHMARK SUMMARY ===');
  console.table([
    summarize('single-baseline', singleRes),
    summarize('multi-fanout-fanin', multiRes),
    summarize('multi-tight-budget', stoppedRes),
  ]);

  console.log('=== VERIFIED FINDINGS (MULTI) ===');
  for (const f of multiRes.verifiedFindings) {
    console.log(`- [${f.severity}] ${f.file}:${f.line} — ${f.claim} | quote: ${f.quote}`);
  }
  console.log('=== STOPPED SPANS ===');
  for (const s of stoppedRes.spans) {
    console.log(`- ${s.agent} (${s.modelId}): ${s.status} — ${s.note}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
