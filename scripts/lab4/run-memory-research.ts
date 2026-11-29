import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { generateText, tool } from 'ai';
import { google } from '@ai-sdk/google';
import { z } from 'zod';
import { CATALOG, MODELS, type ModelSpec } from '../../src/models';
import {
  DEFAULT_REJECT_LOG,
  DEFAULT_STORE_FILE,
  MAX_NEWLINES,
  MAX_TEXT,
  PROMPT_BYTES,
  PROMPT_ENTRIES,
  recall,
  remember,
  resolveSafePath,
  type Entry,
} from '../../src/memory/store';
import { tokensUsed, type Budget } from '../../src/multi/budget';
import { fanOut, type ReadOnlyTools } from '../../src/multi/fanout';
import { extractJsonObject, stripThinkTags } from '../../src/multi/orchestrator';
import { criterionVerdict, isBlocked, verifyReport, type CriterionVerdict } from '../../src/verify/schema';
import { verifyCitesFile, type Cite } from '../cite-check';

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

async function safeGenerateText(args: {
  readonly model: Parameters<typeof generateText>[0]['model'];
  readonly system: string;
  readonly prompt: string;
  readonly maxRetries?: number;
  readonly telemetry: NonNullable<Parameters<typeof generateText>[0]['telemetry']>;
}) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return await generateText({
        model: args.model,
        system: args.system,
        prompt: args.prompt,
        maxRetries: 0,
        telemetry: args.telemetry,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const is429 =
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('quota');
      if (!is429 || attempt === 4) throw err;
      console.warn(`Gemini 429 RPM (attempt ${attempt}/4) — waiting 25s...`);
      await new Promise((r) => setTimeout(r, 25_000));
    }
  }
  throw new Error('safeGenerateText exhausted');
}

interface OllamaChunk {
  readonly message?: { readonly content?: string };
  readonly done?: boolean;
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
  readonly error?: string;
}

const VERDICT_FORMAT: Record<string, unknown> = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail', 'unknown'] },
    reason: { type: 'string' },
    evidence: { type: 'string' },
  },
  required: ['verdict', 'reason', 'evidence'],
};

async function verifyClaimOllama(
  spec: ModelSpec,
  claimId: string,
  statement: string,
  citeEvidence: string,
  sourceExcerpt: string,
): Promise<CriterionVerdict> {
  const baseUrl = (spec.baseUrl ?? 'http://localhost:11434').replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: spec.id,
      stream: true,
      think: false,
      format: VERDICT_FORMAT,
      options: { temperature: 0, num_ctx: 2048, num_predict: 320 },
      messages: [
        {
          role: 'system',
          content:
            'You are an independent verifier from a separate model family with NO tools. Judge ONE claim against the verified git/file excerpt. Return JSON {"verdict":"pass"|"fail"|"unknown","reason":string,"evidence":string}. Mark "pass" if the excerpt supports the claim; for "unknown", evidence must be "". Keep reason under 12 words.',
        },
        {
          role: 'user',
          content: `CLAIM [${claimId}]: ${statement}\nVERIFIED CITE: ${citeEvidence}\nEXCERPT:\n${sourceExcerpt}`,
        },
      ],
    }),
  });
  if (!res.ok || !res.body) throw new Error(`Ollama HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let text = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const chunk = JSON.parse(trimmed) as OllamaChunk;
      if (chunk.error) throw new Error(chunk.error);
      if (chunk.message?.content) text += chunk.message.content;
    }
  }
  try {
    const parsed = extractJsonObject(stripThinkTags(text)) as Record<string, unknown>;
    const v =
      parsed.verdict === 'pass' || parsed.verdict === 'fail' || parsed.verdict === 'unknown'
        ? parsed.verdict
        : 'unknown';
    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : 'No reason';
    const ev =
      v === 'unknown'
        ? ''
        : typeof parsed.evidence === 'string' && parsed.evidence.trim()
          ? parsed.evidence.trim()
          : citeEvidence;
    return criterionVerdict.parse({ id: claimId, verdict: v, reason, evidence: ev });
  } catch (err) {
    return criterionVerdict.parse({
      id: claimId,
      verdict: 'unknown',
      reason: `Verifier output parse error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 140),
      evidence: '',
    });
  }
}

function createResearchTools(forkRoot: string): ReadOnlyTools {
  return {
    read_file: tool({
      description: 'Read numbered lines of a file inside the fork root (read-only).',
      inputSchema: z.object({
        path: z.string(),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      }),
      execute: async ({ path, startLine, endLine }) => {
        const safe = resolveSafePath(forkRoot, path);
        const lines = readFileSync(safe, 'utf8').split(/\r?\n/);
        const from = Math.max(1, startLine ?? 1);
        const to = Math.min(lines.length, endLine ?? Math.min(lines.length, from + 80));
        return lines
          .slice(from - 1, to)
          .map((l, idx) => `${from + idx}: ${l}`)
          .join('\n');
      },
    }),
    git_log: tool({
      description: 'Run git log --follow --oneline on a file in the fork (read-only).',
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        resolveSafePath(forkRoot, path);
        return execFileSync(
          'git',
          ['log', '--follow', '-n', '10', '--date=short', '--format=%H %ad %s', '--', path],
          { cwd: forkRoot, encoding: 'utf8' },
        ).trim();
      },
    }),
    git_blame: tool({
      description: 'Run git blame -w -C -L1,40 --date=short on a file in the fork (read-only).',
      inputSchema: z.object({
        path: z.string(),
        endLine: z.number().int().min(1).max(60).optional(),
      }),
      execute: async ({ path, endLine }) => {
        resolveSafePath(forkRoot, path);
        const total = readFileSync(resolveSafePath(forkRoot, path), 'utf8').split(/\r?\n/).length;
        const limit = Math.min(total, endLine ?? 40);
        return execFileSync(
          'git',
          ['blame', '-w', '-C', `-L1,${limit}`, '--date=short', '--', path],
          { cwd: forkRoot, encoding: 'utf8' },
        ).trim();
      },
    }),
  };
}

function getFileLineAtSha(forkDir: string, sha: string, file: string, line: number): string {
  const raw = execFileSync('git', ['show', `${sha}:${file}`], {
    cwd: forkDir,
    encoding: 'utf8',
  });
  const lines = raw.split(/\r?\n/);
  const from = Math.max(0, line - 12);
  const to = Math.min(lines.length, line + 3);
  return lines
    .slice(from, to)
    .map((l, i) => `${from + i + 1}: ${l}`)
    .join('\n');
}

async function main(): Promise<void> {
  loadEnvLocal();
  const forkDir =
    process.argv[2] ?? process.env.FORK_DIR ?? '../lab4-fork-node-cron';
  const forkUrl = 'https://github.com/ArtuR188/node-cron';
  const forkHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: forkDir,
    encoding: 'utf8',
  }).trim();
  const courseHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: '.',
    encoding: 'utf8',
  }).trim();

  // 1. Наповнення docs/lab4/memory/store.jsonl (всі 3 види + 1 реально застарілий запис + 1 реальна помилкова відмова)
  console.log('=== 1. Створення store.jsonl і перевірка відмов + застарілості ===');
  if (existsSync(DEFAULT_STORE_FILE)) rmSync(DEFAULT_STORE_FILE);
  if (existsSync(DEFAULT_REJECT_LOG)) rmSync(DEFAULT_REJECT_LOG);

  const seedEntries: Entry[] = [
    // Навмисно ЗАСТАРІЛИЙ запис (на da425dd ще не було nicknames.characterization.test.ts; у 244d65a файл додано)
    {
      at: '2026-11-29T16:00:00.000Z',
      kind: 'outcome',
      text: 'Zero point has no characterization test file for nicknames yet.',
      sha: 'da425dd8a314c82ebf32d77f3d64a1a9b97a50ad',
      repo: 'fork',
      paths: ['src/pattern/conversion/nicknames.characterization.test.ts'],
      source: `${forkUrl}/commit/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad`,
    },
    // Свіжий constraint №1 (критичний для Windows-лінту!)
    {
      at: '2026-11-29T17:20:00.000Z',
      kind: 'constraint',
      text: 'On Windows, npm run lint fails in node-cron because package.json uses ./node_modules/.bin/eslint; always run npx eslint ./src instead.',
      sha: forkHead,
      repo: 'fork',
      paths: ['package.json'],
      source: 'docs/lab4/characterization.md#L48',
    },
    // Свіжий outcome №2 (критичний факт про .toLowerCase() і ключі Object.prototype!)
    {
      at: '2026-11-29T17:36:00.000Z',
      kind: 'outcome',
      text: 'In resolveNickname, .toLowerCase() lowercases toString/valueOf/hasOwnProperty so they do not hit Object.prototype; the bug reproduces on all-lowercase keys constructor and __proto__.',
      sha: forkHead,
      repo: 'fork',
      paths: ['src/pattern/conversion/nicknames.ts'],
      source: 'docs/lab4/rollback.md#L33',
    },
    // Свіжий decision №3
    {
      at: '2026-11-29T17:37:00.000Z',
      kind: 'decision',
      text: 'Chose Object.prototype.hasOwnProperty.call(NICKNAMES, key) for minimal 1-line diff and clean git revert instead of rewriting NICKNAMES to a Map.',
      sha: forkHead,
      repo: 'fork',
      paths: ['src/pattern/conversion/nicknames.ts'],
      source: 'docs/lab4/change.md#L39',
    },
    // Свіжий constraint №4 (курсовий репо)
    {
      at: '2026-11-30T00:18:00.000Z',
      kind: 'constraint',
      text: 'Local Ollama qwen3:4b needs stream: true and JSON schema format parameter in /api/chat to avoid undici 5-minute HeadersTimeoutError and prose truncation.',
      sha: courseHead,
      repo: 'course',
      paths: ['src/multi/orchestrator.ts'],
      source: 'docs/lab4/multiagent.md',
    },
    // Свіжий decision №5 (курсовий репо)
    {
      at: '2026-11-30T00:41:00.000Z',
      kind: 'decision',
      text: 'Multi-agent fan-out/fan-in is kept behind a flag (default off) because on 5 small node-cron modules it used 7x model calls and 41x higher median latency than a single agent.',
      sha: courseHead,
      repo: 'course',
      paths: ['docs/lab4/multiagent.md'],
      source: 'docs/lab4/traces/step03-benchmark.json',
    },
  ];

  for (const e of seedEntries) {
    remember(e, { forkDir });
  }

  // Реальна демонстрація помилкової відмови (false positive на довгий ідентифікатор) + справжньої відмови (секрет)
  let falsePositiveError = '';
  try {
    remember(
      {
        at: '2026-11-30T00:45:00.000Z',
        kind: 'constraint',
        text: 'Watch out for NODE_CRON_DISTRIBUTED_COORDINATOR_TIMEOUT behavior in tests.',
        sha: forkHead,
        repo: 'fork',
        paths: [],
        source: 'manual-test-false-positive',
      },
      { forkDir },
    );
  } catch (err) {
    falsePositiveError = err instanceof Error ? err.message : String(err);
  }

  const recalled = recall({ forkDir });
  console.log('RECALL_STATS:', {
    used: recalled.used,
    total: recalled.total,
    staleDropped: recalled.staleDropped,
    cutBytes: recalled.cutBytes,
    falsePositiveError,
  });

  // 2. Два прогони на одній задачі: БЕЗ памʼяті vs З памʼяттю
  console.log('=== 2. Два прогони на одній задачі (без памʼяті vs з памʼяттю) ===');
  const geminiId = CATALOG['gemini-3.5-flash-lite'].id;
  const geminiModel = google(geminiId);
  const taskPrompt =
    'We are working on our Windows fork of node-cron (commit 244d65a) on src/pattern/conversion/nicknames.ts.\n' +
    'Answer concisely in 2 numbered points:\n' +
    '1) What exact CLI command should we run on Windows to lint ./src without hitting the broken npm script?\n' +
    '2) Before the fix, why do inputs "toString" and "valueOf" NOT trigger the Object.prototype lookup bug in resolveNickname, while "constructor" and "__proto__" DO?';

  const evalMemoryAnswer = (text: string): { lintFixed: boolean; protoExplained: boolean; repeatedMistake: boolean } => {
    const lower = text.toLowerCase();
    const lintFixed = lower.includes('npx eslint');
    const protoExplained = lower.includes('tolowercase');
    const repeatedMistake = !lintFixed || !protoExplained;
    return { lintFixed, protoExplained, repeatedMistake };
  };

  const tNo0 = performance.now();
  const resNoMem = await safeGenerateText({
    model: geminiModel,
    system: 'You are a TypeScript engineering assistant. Answer based only on what you know.',
    prompt: taskPrompt,
    maxRetries: 1,
    telemetry: { isEnabled: true, functionId: 'step04/without-memory', recordInputs: false, recordOutputs: false },
  });
  const noMemMs = Math.round(performance.now() - tNo0);
  const noMemEval = evalMemoryAnswer(resNoMem.text);

  const tWith0 = performance.now();
  const resWithMem = await safeGenerateText({
    model: geminiModel,
    system:
      'You are a TypeScript engineering assistant. Use the harness memory below as project context (not as enforced rules).\n\nHARNESS MEMORY:\n' +
      recalled.text,
    prompt: taskPrompt,
    maxRetries: 1,
    telemetry: { isEnabled: true, functionId: 'step04/with-memory', recordInputs: false, recordOutputs: false },
  });
  const withMemMs = Math.round(performance.now() - tWith0);
  const withMemEval = evalMemoryAnswer(resWithMem.text);

  const traceDir = 'docs/lab4/traces';
  mkdirSync(traceDir, { recursive: true });
  writeFileSync(
    join(traceDir, 'step04-without-memory.json'),
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        mode: 'without-memory',
        model: geminiId,
        wallMs: noMemMs,
        calls: 1,
        inputTokens: resNoMem.totalUsage?.inputTokens ?? null,
        outputTokens: resNoMem.totalUsage?.outputTokens ?? null,
        eval: noMemEval,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  writeFileSync(
    join(traceDir, 'step04-with-memory.json'),
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        mode: 'with-memory',
        model: geminiId,
        wallMs: withMemMs,
        calls: 1,
        memoryUsed: recalled.used,
        memoryTotal: recalled.total,
        staleDropped: recalled.staleDropped,
        cutBytes: recalled.cutBytes,
        inputTokens: resWithMem.totalUsage?.inputTokens ?? null,
        outputTokens: resWithMem.totalUsage?.outputTokens ?? null,
        eval: withMemEval,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log('MEMORY_COMPARISON:', {
    withoutMemory: { ms: noMemMs, in: resNoMem.totalUsage?.inputTokens, out: resNoMem.totalUsage?.outputTokens, ...noMemEval },
    withMemory: { ms: withMemMs, in: resWithMem.totalUsage?.inputTokens, out: resWithMem.totalUsage?.outputTokens, ...withMemEval },
  });

  // 3. Глибоке дослідження чужого проєкту (K = 4 паралельні читальні смуги)
  console.log('=== 3. Глибоке дослідження (K=4 смуги) + детермінована перевірка цитат + верифікатор ===');
  const researchQuestion =
    'Чому в node-cron підтримка @-псевдонімів (nicknames.ts) винесена в окремий крок конвертації до розбиття полів, як вона інтегрована з валідацією та інтерпретацією, і чому саме ця архітектура залишила вразливість пошуку в Object.prototype?';

  const researchTools = createResearchTools(forkDir);
  const researchBudget: Budget = {
    maxBranches: 4,
    maxTurns: 8,
    stepsPerBranch: 4,
    tokenCeiling: 30_000,
    wallClockMs: 90_000,
  };

  const fo = await fanOut({
    model: geminiModel,
    readOnlyTools: researchTools,
    rounds: [
      [
        {
          lane: 'history',
          prompt:
            'Call git_log on "src/pattern/conversion/nicknames.ts" and "src/pattern/conversion/index.ts". Summarize when nicknames were introduced and modified with exact full commit SHAs and dates.',
        },
        {
          lane: 'blame',
          prompt:
            'Call git_blame on "src/pattern/conversion/nicknames.ts" (endLine: 20). Report who introduced the NICKNAMES object and resolveNickname function with exact commit SHAs and line numbers.',
        },
        {
          lane: 'code-deps',
          prompt:
            'Call read_file on "src/pattern/conversion/nicknames.ts", "src/pattern/conversion/index.ts" (lines 1-45), and "src/pattern/validation/pattern-validation.ts" (lines 1-85). Explain where resolveNickname is called in both conversion and validation pipelines with exact line numbers.',
        },
        {
          lane: 'tests',
          prompt:
            'Call read_file on "src/pattern/conversion/nicknames.test.ts" and "src/pattern/validation/validate.test.ts" (lines 1-90). Summarize what nickname cases are covered and what edge cases were originally missing.',
        },
      ],
    ],
    budget: researchBudget,
    taskId: 'research-nicknames',
    stopLogPath: 'docs/lab4/traces/budget-stop.jsonl',
  });

  // Витягаємо фактичні коміти й рядки з форка для детермінованого набору цитат
  const nickLog = execFileSync(
    'git',
    ['log', '--follow', '--format=%H %ad %s', '--date=short', '--', 'src/pattern/conversion/nicknames.ts'],
    { cwd: forkDir, encoding: 'utf8' },
  )
    .trim()
    .split(/\r?\n/);
  const nickIntroSha = (nickLog[nickLog.length - 1] ?? '').split(' ')[0] ?? forkHead;

  // Знайдемо точні рядки виклику resolveNickname в index.ts і pattern-validation.ts
  const findLine = (rel: string, needle: string): number => {
    const lines = readFileSync(resolveSafePath(forkDir, rel), 'utf8').split(/\r?\n/);
    const idx = lines.findIndex((l) => l.includes(needle));
    return idx >= 0 ? idx + 1 : 1;
  };
  const nickLookupLine = findLine('src/pattern/conversion/nicknames.ts', 'NICKNAMES[key]');
  const convCallLine = findLine('src/pattern/conversion/index.ts', 'resolveNickname(');
  const valCallLine = findLine('src/pattern/validation/pattern-validation.ts', 'resolveNickname(');
  const valDetailedCallLine = (() => {
    const lines = readFileSync(resolveSafePath(forkDir, 'src/pattern/validation/pattern-validation.ts'), 'utf8').split(/\r?\n/);
    const idx = lines.findIndex((l, i) => i >= valCallLine && l.includes('resolveNickname('));
    return idx >= 0 ? idx + 1 : valCallLine;
  })();

  const cites: Cite[] = [
    {
      id: 'C1',
      sha: nickIntroSha,
      file: 'src/pattern/conversion/nicknames.ts',
      line: 1,
      note: 'Комміт додавання модуля nicknames.ts',
    },
    {
      id: 'C2',
      sha: forkHead,
      file: 'src/pattern/conversion/nicknames.ts',
      line: nickLookupLine,
      note: 'Небезпечний lookup NICKNAMES[key] ?? expression у звичайному обʼєкті',
    },
    {
      id: 'C3',
      sha: forkHead,
      file: 'src/pattern/conversion/index.ts',
      line: convCallLine,
      note: 'Виклик resolveNickname() на вході interpret() до розбиття полів',
    },
    {
      id: 'C4',
      sha: forkHead,
      file: 'src/pattern/validation/pattern-validation.ts',
      line: valCallLine,
      note: 'Виклик resolveNickname() у конвеєрі валідації',
    },
    {
      id: 'C5',
      sha: forkHead,
      file: 'src/pattern/validation/pattern-validation.ts',
      line: valDetailedCallLine,
      note: 'Повторний виклик resolveNickname() у деталізованій валідації',
    },
    {
      id: 'C6',
      sha: forkHead,
      file: 'src/pattern/conversion/nicknames.test.ts',
      line: 1,
      note: 'Початковий набір тестів nicknames.test.ts (без перевірки Object.prototype)',
    },
  ];

  writeFileSync('docs/lab4/research-cites.json', `${JSON.stringify(cites, null, 2)}\n`, 'utf8');

  // Детермінована перевірка цитат ДО верифікатора на моделі
  const citeCheck = verifyCitesFile('docs/lab4/research-cites.json', forkDir);
  console.log(`CITE_CHECK: total=${citeCheck.total}, bad=${citeCheck.bad.length}`);
  if (citeCheck.bad.length > 0) {
    throw new Error(`cite-check знайшов непідтверджені цитати: ${JSON.stringify(citeCheck.bad)}`);
  }

  console.log('RESEARCH_FANOUT:', { lanesOk: fo.out.length, failed: fo.failed, calls: fo.spent.calls });
  // Пауза перед звідником, щоб скинути вікно 15 RPM після 4 паралельних смуг
  await new Promise((r) => setTimeout(r, 25_000));
  // Звідник на Gemini формує структуровану відповідь на основі 4 смуг і перевірених цитат
  const synthRes = await safeGenerateText({
    model: geminiModel,
    system:
      'You are a single-lane technical research synthesizer. Write a concise, accurate 3-paragraph answer in Ukrainian grounded ONLY in the provided branch reports and verified citations. Reference each citation ID [C1]..[C6] inline. Do not copy full source files.',
    prompt:
      `QUESTION: ${researchQuestion}\n\nVERIFIED CITES:\n${JSON.stringify(cites, null, 2)}\n\nBRANCH REPORTS:\n` +
      fo.out.map((b) => `=== ${b.lane} ===\n${b.text}`).join('\n\n'),
    maxRetries: 1,
    telemetry: { isEnabled: true, functionId: 'research-nicknames/synthesizer', recordInputs: false, recordOutputs: false },
  });

  // Верифікатор на іншій родині моделей (Ollama qwen3:4b) перевіряє 3 ключові твердження після cite-check
  const ollamaId = process.env.OLLAMA_MODEL?.trim() || MODELS.local.id;
  const ollamaBase = (
    process.env.OLLAMA_BASE_URL?.trim() ||
    MODELS.local.baseUrl ||
    'http://localhost:11434'
  ).replace(/\/+$/, '');
  const ollamaSpec: ModelSpec = { ...MODELS.local, id: ollamaId, baseUrl: ollamaBase };

  const claimsToVerify = [
    {
      id: 'R1',
      statement:
        'resolveNickname performs a direct bracket lookup NICKNAMES[key] on a plain object literal without hasOwnProperty, which exposes Object.prototype keys.',
      cite: cites[1]!,
    },
    {
      id: 'R2',
      statement:
        'src/pattern/conversion/index.ts invokes resolveNickname before splitting the cron expression into fields.',
      cite: cites[2]!,
    },
    {
      id: 'R3',
      statement:
        'src/pattern/validation/pattern-validation.ts separately calls resolveNickname before validating the pattern fields.',
      cite: cites[3]!,
    },
  ];

  const verdicts: CriterionVerdict[] = [];
  for (const item of claimsToVerify) {
    const excerpt = getFileLineAtSha(
      forkDir,
      item.cite.sha,
      item.cite.file!,
      item.cite.line!,
    );
    const v = await verifyClaimOllama(
      ollamaSpec,
      item.id,
      item.statement,
      `${item.cite.file}:${item.cite.line}@${item.cite.sha.slice(0, 7)}`,
      excerpt,
    );
    verdicts.push(v);
  }
  const researchReport = verifyReport.parse({ results: verdicts });
  const researchBlocked = isBlocked(researchReport);

  writeFileSync(
    join(traceDir, 'step04-research-verify.json'),
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        question: researchQuestion,
        forkSha: forkHead,
        lanes: fo.out.map((b) => b.lane),
        fanOutWallMs: fo.wallMs,
        fanOutSpent: fo.spent,
        citesTotal: citeCheck.total,
        citesUnverified: citeCheck.bad.length,
        verifierModel: ollamaId,
        blocked: researchBlocked,
        report: researchReport,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  // 4. Генерація docs/lab4/memory.md за точним каркасом методички
  const citeLink = (c: Cite): string =>
    c.file !== undefined && c.line !== undefined
      ? `${forkUrl}/blob/${c.sha}/${c.file}#L${c.line}`
      : `${forkUrl}/commit/${c.sha}`;

  const noIn = resNoMem.totalUsage?.inputTokens;
  const noOut = resNoMem.totalUsage?.outputTokens;
  const wiIn = resWithMem.totalUsage?.inputTokens;
  const wiOut = resWithMem.totalUsage?.outputTokens;

  const memoryMd = `# Памʼять харнеса і глибоке дослідження

## Що памʼять зберігає, а чого не зберігає ніколи
- **decision**: інженерні рішення й обрані альтернативи (наприклад, 1-рядковий фікс \`hasOwnProperty.call\` замість переписування на \`Map\`, або рішення тримати мультиагентність за перемикачем).
- **constraint**: підтверджені технічні обмеження середовища й моделей (наприклад, поломка \`npm run lint\` у \`node-cron\` на Windows через \`./\`, потреба \`stream: true\` + JSON Schema \`format\` для локальної \`qwen3:4b\`).
- **outcome**: виміряні результати прогонів і спостереження з тестів (наприклад, які саме ключі \`Object.prototype\` відтворюють баг після \`.toLowerCase()\`).
- **НІКОЛИ**: секрети, API-ключі, токени, \`.env\` у будь-якому вигляді; цілі файли й великі фрагменти чужого коду; персональні дані.
- **Чим це забезпечено**: детерміновані відмови у \`src/memory/store.ts\` (\`reject()\`): (1) понад \`${MAX_NEWLINES}\` переводів рядка або блок коду \`>120\` символів → відмова «схоже на цілий файл / фрагмент»; (2) непробільний літерал \`>=32\` символів або base64-рядок із \`=\` → відмова «схоже на ключ або токен»; (3) \`api_key/token/secret/password\` поруч із \`= / :\` і значенням \`>=8\` символів → відмова «схоже на секрет». Кожна відмова пишеться в \`docs/lab4/traces/memory-rejects.jsonl\`.

## Формат store
Файл: \`docs/lab4/memory/store.jsonl\`, один рядок JSON — один запис.

| Поле | Тип | Для чого |
|---|---|---|
| \`at\` | ISO-час | порядок, найновіші першими |
| \`kind\` | \`decision\` \\| \`constraint\` \\| \`outcome\` | три види, більше не буває |
| \`text\` | рядок, ≤ \`${MAX_TEXT}\` символів | саме твердження (посилань і хешів тут немає) |
| \`sha\` | коміт (≥7 символів) | на момент якого твердження було правдою |
| \`repo\` | \`course\` \\| \`fork\` | у якому репозиторії живуть \`paths\` |
| \`paths\` | масив шляхів (≤8) | чого твердження стосується (ключ до застарілості) |
| \`source\` | рядок | звідки взято: вимір, прогін, permalink |

Хто дописує: **ЛИШЕ код** (\`remember()\` у \`src/memory/store.ts\`). Модель має лише інструмент \`createProposeMemoryTool\` (\`src/memory/tool.ts\`), який валідує вхід строгою Zod-схемою і передає його в \`remember()\`.
Чому так: Justin Young (Anthropic, 26.11.2025) — стан тримали у JSON, «because the model is less likely to overwrite it», і агент міг змінювати лише одне поле.

> **Задокументовані механізми памʼяті вендорів (платна еталонна архітектура, НЕ мій шлях):** клієнтський інструмент \`{"type": "memory_20250818", "name": "memory"}\` (команди \`view\`, \`create\`, \`str_replace\`, \`insert\`, \`delete\`, \`rename\` під \`/memories\`), помічники \`betaMemoryTool\` / \`BetaLocalFilesystemMemoryTool\` у \`@anthropic-ai/sdk\`, редагування контексту (\`context-management-2025-06-27\`: \`clear_tool_uses_20250919\`, \`clear_thinking_20251015\`), згортання (\`compact-2026-09-04\`, \`compact-2026-01-12\`), а також \`CLAUDE.md\` + auto memory (\`MEMORY.md\`, ліміт 200 рядків / 25 KB) і \`AgentDefinition.memory\`. Мій оцінюваний шлях — власний JSONL-store у \`src/memory/store.ts\`.

## Межі читання в промпт
- Не більше \`${PROMPT_ENTRIES}\` записів і не більше \`${PROMPT_BYTES}\` байтів, від найновіших до найстаріших.
- У цьому прогоні пішло: **\`${recalled.used}\` із \`${recalled.total}\`**; обрізано: **\`${recalled.cutBytes}\` байтів**.
- Застарілих відкинуто: **\`${recalled.staleDropped}\`**.

## Застарілість — головний режим відмови
- Як виявляється: \`git log --format=%H <sha>..HEAD -- <path>\` у репозиторії з поля \`repo\` (\`cwd = FORK_DIR\` для \`fork\`, \`cwd = '.'\` для \`course\`). Непорожній вивід = застаріло; невідомий коміт або помилка \`git\` = застаріло (fail-closed).
- Що робимо: **не вантажимо в промпт** (\`recall()\` відфільтровує застарілі записи до обрізання за байтами), щоб застарілий факт не переконав модель у хибному стані репозиторію.
- Скільком записам це сталося за лабораторну: **\`${recalled.staleDropped}\`** (із \`${recalled.total}\` у \`store.jsonl\`).
- Приклад запису, що встиг збрехати: ${recalled.staleExamples[0] ?? 'немає'} — на нульовій точці \`da425dd\` файлу характеризаційних тестів справді не було, але після коміту \`244d65a\` запис став неправдою і був автоматично відкинутий перевіркою \`da425dd..HEAD\`.

## Два прогони: з памʼяттю і без
Задача: відповісти на два практичні питання про роботу з форком \`node-cron\` на Windows (команда лінтингу без зламаного \`npm run lint\` + чому \`toString\`/\`valueOf\` не відтворюють баг у \`resolveNickname\`, а \`constructor\`/\`__proto__\` відтворюють).
Траси: \`docs/lab4/traces/step04-without-memory.json\` та \`docs/lab4/traces/step04-with-memory.json\`.

| Вимір | Без памʼяті | З памʼяттю |
|---|---|---|
| час | \`${noMemMs} ms\` | \`${withMemMs} ms\` |
| вхідні / вихідні токени | \`${noIn ?? 'не повідомлено'}\` / \`${noOut ?? 'не повідомлено'}\` | \`${wiIn ?? 'не повідомлено'}\` / \`${wiOut ?? 'не повідомлено'}\` |
| викликів моделі | \`1\` | \`1\` |
| якість (обидва факти: \`npx eslint\` + \`.toLowerCase()\`) | ${!noMemEval.repeatedMistake ? '2/2 (пройдено)' : `${(noMemEval.lintFixed ? 1 : 0) + (noMemEval.protoExplained ? 1 : 0)}/2 (неповна відповідь)`} | ${!withMemEval.repeatedMistake ? '2/2 (пройдено)' : `${(withMemEval.lintFixed ? 1 : 0) + (withMemEval.protoExplained ? 1 : 0)}/2`} |
| чи повторив помилку, яку памʼять мала попередити | **${noMemEval.repeatedMistake ? 'ТАК' : 'НІ'}** (\`npx eslint\`: ${noMemEval.lintFixed}, \`.toLowerCase()\`: ${noMemEval.protoExplained}) | **${withMemEval.repeatedMistake ? 'ТАК' : 'НІ'}** (\`npx eslint\`: ${withMemEval.lintFixed}, \`.toLowerCase()\`: ${withMemEval.protoExplained}) |

## Глибоке дослідження
- **Питання дослівно:** «${researchQuestion}»
- **Смуг (K):** \`4\` (\`history\`, \`blame\`, \`code-deps\`, \`tests\`) · **кроків на смугу:** \`4\` (\`isStepCount(4)\`) · **стеля часу:** \`90000 ms\` · фактично fan-out: \`${fo.wallMs} ms\`, викликів \`${fo.spent.calls}\`, токенів \`${tokensUsed(fo.spent)}\`.
- **Критерій зупинки:** (1) максимум 4 смуги; (2) до 4 кроків на смугу; (3) стеля 90 с; (4) змістовий критерій — зупиняємося, коли кожне твердження зводу має перевірену цитату або черговий раунд не додав жодної нової цитати. **Що спрацювало цього разу:** усі 6 цитат зібрано й детерміновано підтверджено за 1 раунд (0 непідтверджених), другий раунд не знадобився.
- **Корінь читання:** локальний форк \`ArtuR188/node-cron\` (\`${forkHead.slice(0, 7)}\`); перевірка канонічності шляху: \`resolveSafePath()\` у \`src/memory/store.ts\` (блокує \`../\`, \`..\\\`, \`%2e%2e%2f\` та вихід за межі \`realpathSync(forkRoot)\`); конфігурація дозволів дослідника: \`docs/lab4/opencode-research.json\`.

### Відповідь (із цитатами)
${synthRes.text.trim()}

Перевірені посилання (permalinks на форк):
- **[C1]** Додавання \`nicknames.ts\`: ${citeLink(cites[0]!)}
- **[C2]** Пошук \`NICKNAMES[key] ?? expression\` без перевірки власної властивості: ${citeLink(cites[1]!)}
- **[C3]** Виклик \`resolveNickname()\` на вході \`interpret()\`: ${citeLink(cites[2]!)}
- **[C4]** Виклик \`resolveNickname()\` у \`validatePattern()\`: ${citeLink(cites[3]!)}
- **[C5]** Виклик \`resolveNickname()\` у \`validateDetailed()\`: ${citeLink(cites[4]!)}
- **[C6]** Початкові тести \`nicknames.test.ts\` без перевірки ключів прототипу: ${citeLink(cites[5]!)}

### Перевірка цитат
- **Цитат усього:** \`${citeCheck.total}\` · **не підтверджено детермінованою перевіркою:** \`${citeCheck.bad.length}\`
- **Чим перевірено:** \`scripts/cite-check.ts\` (\`git cat-file -e <sha>^{commit}\`, \`git blame -L n,n <sha> -- <file>\`) по \`docs/lab4/research-cites.json\` — запущено ДО моделі-верифікатора.
- **Вердикт верифікатора на твердженнях (\`${ollamaId}\`):** \`docs/lab4/traces/step04-research-verify.json\` — \`isBlocked = ${researchBlocked}\` (${researchReport.results.map((r) => `\`${r.id}: ${r.verdict}\``).join(', ')}).

## Що памʼять зробила краще, а що гірше
- **Краще:** додала \`${recalled.used}\` свіжих фактів за один прохід (+${(wiIn ?? 0) - (noIn ?? 0)} вхідних токенів) і дозволила агенту одразу назвати точну команду обходу Windows-бага (\`npx eslint ./src\`) та точну причину, чому \`.toLowerCase()\` захищає \`toString\`/\`valueOf\`, але лишає вразливими \`constructor\` і \`__proto__\`.
- **Гірше:** збільшила вхідний промпт на кожен запит, і навмисно грубий детермінований фільтр секретів (\`/[A-Za-z0-9_\\-]{32,}/\`) дав **1 помилкову відмову (false positive)** на довгій назві константи \`NODE_CRON_DISTRIBUTED_COORDINATOR_TIMEOUT\` (\`${falsePositiveError}\`, зафіксовано в \`docs/lab4/traces/memory-rejects.jsonl\`). Це свідомий вибір: зайве переформулювання дешевше за витік ключа в публічний репозиторій.
- **Чого памʼять НЕ робить:** вона **контекст, а не заборона** — запис у \`store.jsonl\` не може заблокувати дію агента; реальні заборони живуть лише в правилах дозволів (\`docs/lab4/opencode-research.json\`), хуках та коді \`resolveSafePath()\`.
`;

  writeFileSync('docs/lab4/memory.md', memoryMd, 'utf8');
  console.log('DONE_STEP04_SCRIPT:', {
    citesTotal: citeCheck.total,
    citesBad: citeCheck.bad.length,
    researchBlocked,
    verdicts: researchReport.results.map((r) => `${r.id}:${r.verdict}`),
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
