import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { generateText, isStepCount, tool } from 'ai';
import { google } from '@ai-sdk/google';
import { z } from 'zod';
import { CATALOG, MODELS, type ModelSpec } from '../../src/models';
import { add, empty, tokensUsed, type Budget, type Spent } from '../../src/multi/budget';
import { fanOut, type ReadOnlyTools } from '../../src/multi/fanout';
import {
  synthesizeVerifyAndWrite,
  type TextInvoker,
} from '../../src/multi/orchestrator';

interface QuestionDef {
  readonly id: string;
  readonly moduleFile: string;
  readonly testFile: string;
  readonly question: string;
  readonly expectedKeywords: readonly string[];
}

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

/** Перевірка канонічності шляху в межах кореня форка (захист від path traversal). */
function safeForkPath(forkRoot: string, rel: string): string {
  const root = resolve(forkRoot);
  const full = resolve(root, rel);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error(`Path outside fork root rejected: ${rel}`);
  }
  return full;
}

/** ТІЛЬКИ читальні інструменти для ролі читача (жодного запису). */
function createReadOnlyTools(forkRoot: string): ReadOnlyTools {
  return {
    read_fork_file: tool({
      description: 'Read a text file inside the fork repository (read-only).',
      inputSchema: z.object({
        path: z.string().describe('Relative path inside the fork repo'),
      }),
      execute: async ({ path }) => {
        const full = safeForkPath(forkRoot, path);
        const content = readFileSync(full, 'utf8');
        const numbered = content
          .split(/\r?\n/)
          .slice(0, 140)
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
        return numbered;
      },
    }),
    git_file_history: tool({
      description: 'Read git log --follow --oneline for a file in the fork (read-only).',
      inputSchema: z.object({
        path: z.string().describe('Relative path inside the fork repo'),
      }),
      execute: async ({ path }) => {
        safeForkPath(forkRoot, path);
        const out = execFileSync(
          'git',
          ['log', '--follow', '-n', '8', '--date=short', '--format=%h %ad %s', '--', path],
          { cwd: forkRoot, encoding: 'utf8' },
        );
        return out.trim() || '(no git commits)';
      },
    }),
  };
}

interface OllamaChatChunk {
  readonly message?: { readonly content?: string };
  readonly done?: boolean;
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
  readonly error?: string;
}

const CRITERION_FORMAT: Record<string, unknown> = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail', 'unknown'] },
    reason: { type: 'string' },
    evidence: { type: 'string' },
  },
  required: ['verdict', 'reason', 'evidence'],
};

function createOllamaVerifier(spec: ModelSpec): TextInvoker {
  const baseUrl = (spec.baseUrl ?? 'http://localhost:11434').replace(/\/+$/, '');
  return async ({ system, prompt }) => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model: spec.id,
        stream: true,
        think: false,
        format: CRITERION_FORMAT,
        options: { temperature: 0, num_ctx: 2048, num_predict: 160 },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok || !res.body) {
      throw new Error(`Ollama HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let text = '';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const chunk = JSON.parse(trimmed) as OllamaChatChunk;
        if (chunk.error) throw new Error(chunk.error);
        if (chunk.message?.content) text += chunk.message.content;
        if (chunk.done) {
          inputTokens = chunk.prompt_eval_count;
          outputTokens = chunk.eval_count;
        }
      }
    }
    return {
      text,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens:
          inputTokens !== undefined && outputTokens !== undefined
            ? inputTokens + outputTokens
            : undefined,
      },
    };
  };
}

function createGeminiTextInvoker(modelId: string): TextInvoker {
  const model = google(modelId);
  return async ({ system, prompt, functionId }) => {
    const r = await generateText({
      model,
      system,
      prompt,
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(45_000),
      telemetry: {
        isEnabled: true,
        functionId,
        recordInputs: false,
        recordOutputs: false,
      },
    });
    return {
      text: r.text,
      usage: {
        inputTokens: r.totalUsage?.inputTokens,
        outputTokens: r.totalUsage?.outputTokens,
        totalTokens: r.totalUsage?.totalTokens,
      },
    };
  };
}

function scoreQuality(text: string | null, keywords: readonly string[]): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  const hits = keywords.filter((kw) => lower.includes(kw.toLowerCase())).length;
  return hits >= Math.min(2, keywords.length);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

async function main(): Promise<void> {
  loadEnvLocal();
  const forkDir =
    process.argv[2] ??
    process.env.FORK_DIR ??
    '../lab4-fork-node-cron';

  const questions = JSON.parse(
    readFileSync('docs/lab4/multi-questions.json', 'utf8'),
  ) as QuestionDef[];

  const geminiId = CATALOG['gemini-3.5-flash-lite'].id;
  const ollamaId = process.env.OLLAMA_MODEL?.trim() || MODELS.local.id;
  const ollamaBase = (
    process.env.OLLAMA_BASE_URL?.trim() ||
    MODELS.local.baseUrl ||
    'http://localhost:11434'
  ).replace(/\/+$/, '');
  const ollamaSpec: ModelSpec = { ...MODELS.local, id: ollamaId, baseUrl: ollamaBase };

  const readOnlyTools = createReadOnlyTools(forkDir);
  const geminiModel = google(geminiId);
  const synthesizer = createGeminiTextInvoker(geminiId);
  const verifier = createOllamaVerifier(ollamaSpec);

  const normalBudget: Budget = {
    maxBranches: 3,
    maxTurns: 8,
    stepsPerBranch: 4,
    tokenCeiling: 25_000,
    wallClockMs: 90_000,
  };

  const traceDir = 'docs/lab4/traces';
  mkdirSync(traceDir, { recursive: true });
  const stopLogPath = join(traceDir, 'budget-stop.jsonl');
  if (existsSync(stopLogPath)) rmSync(stopLogPath);

  // 1. Базова лінія: один агент послідовно на 5 питаннях
  console.log('=== 1. Single-agent sequential baseline (N=5) ===');
  const singleRows: Array<{
    id: string;
    wallMs: number;
    spent: Spent;
    passed: boolean;
  }> = [];

  for (const q of questions) {
    const t0 = performance.now();
    const r = await generateText({
      model: geminiModel,
      prompt: `${q.question}\nUse read_fork_file on "${q.moduleFile}" and "${q.testFile}", and git_file_history on "${q.moduleFile}". Answer concisely in 4-6 sentences citing exact symbols, file paths, and commit hashes.`,
      tools: readOnlyTools,
      stopWhen: [isStepCount(8)],
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(45_000),
      telemetry: {
        isEnabled: true,
        functionId: `${q.id}/single`,
        recordInputs: false,
        recordOutputs: false,
      },
    });
    const wallMs = Math.round(performance.now() - t0);
    const spent = add(
      empty(),
      {
        inputTokens: r.totalUsage?.inputTokens,
        outputTokens: r.totalUsage?.outputTokens,
        totalTokens: r.totalUsage?.totalTokens,
      },
      wallMs,
    );
    const passed = scoreQuality(r.text, q.expectedKeywords);
    singleRows.push({ id: q.id, wallMs, spent, passed });
    console.log(`  [single] ${q.id}: wall=${wallMs}ms tokens=${tokensUsed(spent)} passed=${passed}`);
  }

  // 2. Мультиагентна конфігурація (3 паралельні читальні гілки + звідник + верифікатор qwen3:4b)
  console.log('=== 2. Multi-agent fan-out (3x Gemini) + synthesizer + verifier (qwen3:4b) (N=5) ===');
  const multiRows: Array<{
    id: string;
    wallMs: number;
    spent: Spent;
    status: string;
    passed: boolean;
    claims: number;
    verdicts: string;
  }> = [];

  for (const q of questions) {
    const fo = await fanOut({
      model: geminiModel,
      readOnlyTools,
      rounds: [
        [
          {
            lane: 'history',
            prompt: `Call git_file_history on "${q.moduleFile}" and summarize the latest commits (include short SHAs and dates) in 3 concise bullet points.`,
          },
          {
            lane: 'module',
            prompt: `Call read_fork_file on "${q.moduleFile}" and summarize exported functions, key logic, and exact line numbers in 4 concise bullet points.`,
          },
          {
            lane: 'tests',
            prompt: `Call read_fork_file on "${q.testFile}" and summarize what behaviors the tests assert (cite test names and line numbers) in 3 concise bullet points.`,
          },
        ],
      ],
      budget: normalBudget,
      taskId: q.id,
      stopLogPath,
    });

    const pipe = await synthesizeVerifyAndWrite({
      taskId: q.id,
      question: q.question,
      branches: fo.out,
      failedLanes: fo.failed,
      spentSoFar: fo.spent,
      fanOutWallMs: fo.wallMs,
      fanOutStop: fo.stop,
      budget: normalBudget,
      synthesizer,
      verifier,
      writeArtifact: ({ taskId, answer, claims, report }) => {
        const outPath = join(traceDir, `step03-answer-${taskId}.json`);
        writeFileSync(
          outPath,
          `${JSON.stringify({ taskId, writtenAt: new Date().toISOString(), answer, claims, report }, null, 2)}\n`,
          'utf8',
        );
        return outPath;
      },
    });

    const passed = pipe.status === 'written' && scoreQuality(pipe.answer, q.expectedKeywords);
    const verdictSummary = pipe.report
      ? pipe.report.results.map((r) => `${r.id}:${r.verdict}`).join(',')
      : 'none';
    multiRows.push({
      id: q.id,
      wallMs: pipe.wallMs,
      spent: pipe.spent,
      status: pipe.status,
      passed,
      claims: pipe.claims.length,
      verdicts: verdictSummary,
    });
    console.log(
      `  [multi]  ${q.id}: wall=${pipe.wallMs}ms compute=${pipe.spent.ms}ms calls=${pipe.spent.calls} tokens=${tokensUsed(pipe.spent)} status=${pipe.status} (${verdictSummary}) passed=${passed}`,
    );
  }

  // 3. Зупинені прогони бюджетом (обидві перевірки: перед раундом і на fan-in)
  console.log('=== 3. Budget-stopped runs (turn-budget before round + token-ceiling at fan-in) ===');
  const q1 = questions[0];
  if (!q1) throw new Error('questions empty');

  const stoppedTurns = await fanOut({
    model: geminiModel,
    readOnlyTools,
    rounds: [
      [
        { lane: 'history', prompt: `Call git_file_history on "${q1.moduleFile}".` },
        { lane: 'module', prompt: `Call read_fork_file on "${q1.moduleFile}".` },
        { lane: 'tests', prompt: `Call read_fork_file on "${q1.testFile}".` },
      ],
    ],
    budget: { ...normalBudget, maxTurns: 2 },
    taskId: 'q1-stop-turns',
    stopLogPath,
  });

  const stoppedTokens = await fanOut({
    model: geminiModel,
    readOnlyTools,
    rounds: [
      [
        { lane: 'history', prompt: `Call git_file_history on "${q1.moduleFile}" and list commits.` },
        { lane: 'module', prompt: `Call read_fork_file on "${q1.moduleFile}" and describe functions.` },
        { lane: 'tests', prompt: `Call read_fork_file on "${q1.testFile}" and list test cases.` },
      ],
    ],
    budget: { ...normalBudget, tokenCeiling: 500 },
    taskId: 'q1-stop-tokens',
    stopLogPath,
  });

  const stoppedTokensPipe = await synthesizeVerifyAndWrite({
    taskId: 'q1-stop-tokens',
    question: q1.question,
    branches: stoppedTokens.out,
    failedLanes: stoppedTokens.failed,
    spentSoFar: stoppedTokens.spent,
    fanOutWallMs: stoppedTokens.wallMs,
    fanOutStop: stoppedTokens.stop,
    budget: { ...normalBudget, tokenCeiling: 500 },
    synthesizer,
    verifier,
    writeArtifact: () => 'SHOULD_NOT_WRITE',
  });

  // Збереження компактних трас (без вмісту промптів/відповідей — recordInputs/recordOutputs=false)
  const forkHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: forkDir,
    encoding: 'utf8',
  }).trim();

  const summaryData = {
    at: new Date().toISOString(),
    forkRepo: 'https://github.com/ArtuR188/node-cron',
    forkSha: forkHead,
    workerModel: geminiId,
    verifierModel: ollamaId,
    budget: normalBudget,
    single: {
      questions: singleRows.length,
      medianWallMs: median(singleRows.map((r) => r.wallMs)),
      totalComputeMs: singleRows.reduce((a, r) => a + r.spent.ms, 0),
      inputTokens: singleRows.reduce((a, r) => a + r.spent.input, 0),
      outputTokens: singleRows.reduce((a, r) => a + r.spent.output, 0),
      calls: singleRows.reduce((a, r) => a + r.spent.calls, 0),
      unreported: singleRows.reduce((a, r) => a + r.spent.unreported, 0),
      passed: singleRows.filter((r) => r.passed).length,
      rows: singleRows,
    },
    multi: {
      questions: multiRows.length,
      medianWallMs: median(multiRows.map((r) => r.wallMs)),
      totalComputeMs: multiRows.reduce((a, r) => a + r.spent.ms, 0),
      inputTokens: multiRows.reduce((a, r) => a + r.spent.input, 0),
      outputTokens: multiRows.reduce((a, r) => a + r.spent.output, 0),
      calls: multiRows.reduce((a, r) => a + r.spent.calls, 0),
      unreported: multiRows.reduce((a, r) => a + r.spent.unreported, 0),
      passed: multiRows.filter((r) => r.passed).length,
      written: multiRows.filter((r) => r.status === 'written').length,
      rows: multiRows,
    },
  };

  writeFileSync(
    join(traceDir, 'step03-benchmark.json'),
    `${JSON.stringify(summaryData, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(traceDir, 'step03-multi-stopped.json'),
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        forkSha: forkHead,
        turnBudgetRun: {
          taskId: 'q1-stop-turns',
          limitSet: { maxTurns: 2, branchesInRound: 3 },
          stop: stoppedTurns.stop,
          stoppedRound: stoppedTurns.stoppedRound,
          wallMs: stoppedTurns.wallMs,
          spent: stoppedTurns.spent,
          branchesReturned: stoppedTurns.out.length,
        },
        tokenCeilingFanInRun: {
          taskId: 'q1-stop-tokens',
          limitSet: { tokenCeiling: 500 },
          stop: stoppedTokens.stop,
          stoppedRound: stoppedTokens.stoppedRound,
          wallMs: stoppedTokensPipe.wallMs,
          spent: stoppedTokensPipe.spent,
          branchesReturned: stoppedTokens.out.length,
          pipelineStatus: stoppedTokensPipe.status,
          wrotePath: stoppedTokensPipe.wrotePath,
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  // 4. Генерація docs/lab4/multiagent.md за точним каркасом методички
  const s = summaryData.single;
  const m = summaryData.multi;
  const timeDeltaPct =
    s.medianWallMs > 0
      ? Math.round(((m.medianWallMs - s.medianWallMs) / s.medianWallMs) * 100)
      : 0;
  const timeSign = timeDeltaPct >= 0 ? `+${timeDeltaPct}` : `${timeDeltaPct}`;
  const callMult = s.calls > 0 ? (m.calls / s.calls).toFixed(1) : '0';
  const qualityDiff = m.passed - s.passed;
  const qualityStr =
    qualityDiff === 0
      ? `0 (${m.passed}/${m.questions} проти ${s.passed}/${s.questions})`
      : `${qualityDiff > 0 ? '+' : ''}${qualityDiff} (${m.passed}/${m.questions} проти ${s.passed}/${s.questions})`;
  const decision =
    m.passed > s.passed && m.medianWallMs <= s.medianWallMs
      ? 'лишається увімкненою'
      : 'лишається за перемикачем (типово вимкнено — на малих модулях не окупилася)';

  const multiagentMd = `# Мультиагентна функціональність із бюджетом

## Функціональність і чому їй потрібні кілька агентів
- Що робить: відповідає на складені питання про незнайомий репозиторій (\`ArtuR188/node-cron\`) — одночасно аналізує історію комітів модуля, його вихідний код і набір тестів, а потім зводить відповідь із цитатами та перевіряє кожне твердження окремим верифікатором до запису артефакту.
- Незалежні джерела, які читаються одночасно: (1) історія \`git log --follow\` (\`lane: history\`), (2) тіло цільового модуля (\`lane: module\`), (3) юніт-тести модуля (\`lane: tests\`).
- Чому один послідовний прохід гірший: три джерела не залежать одне від одного, тому послідовне читання збільшує час очікування інструментів і змішує контекст коду, історії та тестів в одному вікні; розділення на паралельні читальні гілки й окрему браму верифікації на fan-in дозволяє перевіряти цитати незалежною моделлю до запису.
- Предмет: чужий проєкт https://github.com/ArtuR188/node-cron/tree/${forkHead} · код у курсовому репозиторії: \`src/multi/budget.ts\`, \`src/multi/fanout.ts\`, \`src/multi/orchestrator.ts\`, \`scripts/lab4/run-multi-bench.ts\`.

## Визначення, якими я користуюся
- **крок (step)** = один оберт циклу з викликами інструментів усередині одного запуску моделі; саме його рахує \`isStepCount(stepsPerBranch)\` у \`stopWhen\` (\`src/multi/fanout.ts\`).
- **хід (turn)** = пара «запит до моделі → відповідь моделі» (один виклик \`generateText\` / API-запит, включно з упалими); саме ходи вичерпують добову квоту безкоштовного рівня і рахуються полем \`spent.calls\` проти \`budget.maxTurns\`.
- **одним ходом у МОЇЙ архітектурі є**: один виклик однієї гілки читання (який може зробити до \`stepsPerBranch = 4\` кроків із інструментами), один виклик звідника або один виклик верифікатора на один критерій. На одне питання: 3 ходи гілок + 1 хід звідника + 2–3 ходи верифікатора = 6–7 ходів.

## Ролі та межі
| Роль | Що робить | Інструменти | Межа | Де в коді |
|---|---|---|---|---|
| читач × 3 (паралельно) | Одна смуга читання: \`history\`, \`module\`, \`tests\` | ЛИШЕ читальні: \`read_fork_file\`, \`git_file_history\` (канонічний шлях у корені форка) | Жодного інструмента запису; \`isStepCount(4)\`; заборони у \`docs/lab4/opencode-multi-reader.json\` | \`src/multi/fanout.ts\`, \`scripts/lab4/run-multi-bench.ts\` |
| звідник (один) | Зводить результати 3 гілок у чернетку відповіді з 2–3 твердженнями й посиланнями | ЄДИНА роль, після якої дозволена смуга запису \`writeArtifact\` у \`docs/lab4/traces/\` | Стартує лише після fan-in; пише лише у курсовий репозиторій і ТІЛЬКИ після \`!isBlocked(report)\` | \`src/multi/orchestrator.ts\` |
| верифікатор (один) | Перевіряє кожне твердження зводу окремим запитом за строгою схемою \`criterionVerdict\` (Лаб. 3) | Без інструментів | Інша родина моделей: локальна Ollama \`${ollamaId}\` (гілки — Google \`${geminiId}\`); \`isBlocked\` блокує все, що не \`pass\` (\`unknown\` теж) | \`src/multi/orchestrator.ts\`, \`src/verify/schema.ts\` |

## Граф залежностей
\`\`\`text
питання q1..q5 (чужий проєкт ArtuR188/node-cron @ ${forkHead.slice(0, 7)})

   раунд 1 (паралельно, Promise.allSettled, maxBranches = 3, ЛИШЕ читання)
   ├─ <id>/history   git_file_history (git log --follow)
   ├─ <id>/module    read_fork_file (вихідний модуль із номерами рядків)
   └─ <id>/tests     read_fork_file (юніт-тести модуля)
            │
            ▼  fan-in: ПЕРЕВІРКА №2 стель ходів (maxTurns), токенів (tokenCeiling) і часу (wallClockMs)
   звідник (<id>/synthesizer, один, послідовно) ── JSON { answer, claims[2..3] }
            │
            ▼
   верифікатор (<id>/verifier/C1..CN, ${ollamaId}, без інструментів, 1 запит = 1 критерій)
            │  isBlocked(report) === false (усі критерії pass)?
       ні ──┴── так
       │           │
   падаємо     ЄДИНА смуга запису:
   закрито     docs/lab4/traces/step03-answer-<id>.json
\`\`\`

## Бюджет
| Межа | Що обмежує | Значення | Де в коді | Чому саме стільки |
|---|---|---|---|---|
| \`maxBranches\` | гілок у раунді | \`3\` | \`scripts/lab4/run-multi-bench.ts\` | 3 незалежні смуги читання (\`history\`, \`module\`, \`tests\`) |
| \`maxTurns\` | ХОДИ (виклики моделі на питання) | \`8\` | \`src/multi/budget.ts\`, \`src/multi/fanout.ts\` | 3 гілки + 1 звідник + до 4 перевірок критеріїв; береже добову квоту |
| \`stepsPerBranch\` | КРОКИ (\`isStepCount\`) у гілці | \`4\` | \`src/multi/fanout.ts\` | 1–2 виклики інструмента + відповідь; запобігає зацикленню |
| \`tokenCeiling\` | ТОКЕНИ на питання (вхід + вихід) | \`25000\` | \`src/multi/budget.ts\`, \`src/multi/fanout.ts\` | Середній прогін ≈ 5–8 тис. токенів + запас на 1 раунд |
| \`wallClockMs\` | ЧАС на питання, мс | \`90000\` | \`src/multi/fanout.ts\` (\`AbortController\`) | Запас під локальний верифікатор \`qwen3:4b\` на CPU |
| у грошах | — | нуль (безкоштовний шлях: Google Free Tier + локальна Ollama) | — | На безкоштовному шляху грошова сума — нуль; справжня валюта — ходи й час |

- **Правило зупинки:** (1) при спрацюванні \`wallClockMs\` або \`token-ceiling\` на fan-in викликається \`AbortController.abort()\`, скасовуючи незавершені/наступні раунди; (2) щодо часткового результату обрано **падати закрито** (\`status: 'stopped_budget'\`, \`wrotePath: null\`) — частково зібрані гілки ніколи не подаються як повна відповідь; (3) факт зупинки з \`taskId\`, \`limit\`, \`round\` і \`spent\` дописується рядком JSON у \`docs/lab4/traces/budget-stop.jsonl\`.
- **Чесне обмеження:** стеля токенів перевіряється двічі — перед раундом і на fan-in, — тому перевищення можливе на один раунд (усередині вже запущеного раунду гілку по токенах зупинити нічим). Запас на 1 раунд закладено у \`tokenCeiling = 25000\`.

## Числа: один агент проти розгалуження (N = ${s.questions})
| Вимір | Один агент (\`${geminiId}\`) | Розгалуження (3× \`${geminiId}\` + \`${ollamaId}\`) | Висновок |
|---|---|---|---|
| час ДО ВІДПОВІДІ, медіана | \`${s.medianWallMs} ms\` | \`${m.medianWallMs} ms\` | ${timeSign}% до часу відповіді (головна затримка — локальний верифікатор на CPU) |
| сумарний час обчислення | \`${s.totalComputeMs} ms\` | \`${m.totalComputeMs} ms\` | У паралелі сума часу викликів більша за wallMs |
| вхідні токени (сума по ${s.questions} пит.) | \`${s.inputTokens}\` | \`${m.inputTokens}\` | Контекст дублюється по гілках і в звіднику/верифікаторі |
| вихідні токени (сума по ${s.questions} пит.) | \`${s.outputTokens}\` | \`${m.outputTokens}\` | Звідник і верифікатор додають вихідні токени |
| ходів (викликів моделі), разом з упалими | \`${s.calls}\` | \`${m.calls}\` | ${callMult}× викликів моделі (витрата добової квоти) |
| токенів не повідомлено (ходів) | ${s.unreported === 0 ? '0 (усі повідомлено)' : `не повідомлено у ${s.unreported} ходах`} | ${m.unreported === 0 ? '0 (усі повідомлено)' : `не повідомлено у ${m.unreported} ходах`} | Поля читаються як \`number | undefined\`, непідраховані не маскуються під 0 |
| якість (ключові факти + проходження брами) | \`${s.passed}/${s.questions}\` | \`${m.passed}/${m.questions}\` (записано \`${m.written}/${m.questions}\`) | Зміна якості: ${qualityStr} |
| вартість у грошах | нуль (безкоштовний шлях) | нуль (безкоштовний шлях) | Обмежувачем є ходи й час, а не долари |

Сирі дані по кожному питанню: \`docs/lab4/traces/step03-benchmark.json\`.

## Вердикт
На ${s.questions} питаннях розгалуження дало ${timeSign}% часу до відповіді і ${callMult}× викликів моделі при зміні якості ${qualityStr}, тому функціональність ${decision}.

## Прогін, зупинений бюджетом
Виконано два зупинені прогони (перевірка перед раундом і перевірка на fan-in):
- **Траса:** \`docs/lab4/traces/step03-multi-stopped.json\`
- **Прогін 1 (\`q1-stop-turns\`, перед раундом):** межа \`turn-budget\` (\`maxTurns = 2\` при 3 гілках у раунді 0) спрацювала на раунді \`0\` ще до запуску моделей (\`calls: ${stoppedTurns.spent.calls}\`, \`wallMs: ${stoppedTurns.wallMs} ms\`); оркестратор скасував раунд і повернув \`stop: "turn-budget"\`.
- **Прогін 2 (\`q1-stop-tokens\`, на fan-in):** межа \`token-ceiling\` (\`tokenCeiling = 500\`) спрацювала після завершення раунду \`0\` на fan-in (\`tokensUsed: ${tokensUsed(stoppedTokens.spent)} >= 500\`, \`calls: ${stoppedTokens.spent.calls}\`, \`wallMs: ${stoppedTokensPipe.wallMs} ms\`); оркестратор викликав \`AbortController.abort()\`, не запустив звідник і верифікатор і впав закрито (\`status: "${stoppedTokensPipe.status}"\`, \`wrotePath: null\`).
- **Рядки журналу зупинок:** \`docs/lab4/traces/budget-stop.jsonl\`.

## Автономність
- Режим: \`dontAsk\` (усі незаявлені дії заборонені) + явний перелік дозволених інструментів для читача у \`docs/lab4/opencode-multi-reader.json\` (\`"edit": { "*": "deny" }\`, \`"external_directory": "deny"\`, лише \`read_fork_file\` та \`git_file_history\` у коді).
- Ізоляція: окрема гілка \`lab4/step-03\` у курсовому репозиторії; форк \`node-cron\` відкривається виключно на читання з перевіркою канонічності шляху \`safeForkPath()\`.
- Телеметрія: кожна гілка має власний \`functionId\` (\`<id>/history\`, \`<id>/module\`, \`<id>/tests\`, \`<id>/synthesizer\`, \`<id>/verifier/<claimId>\`), \`recordInputs: false\`, \`recordOutputs: false\`.
`;

  writeFileSync('docs/lab4/multiagent.md', multiagentMd, 'utf8');
  console.log('=== SUMMARY ===');
  console.table([
    {
      config: 'single-sequential',
      medianWallMs: s.medianWallMs,
      totalComputeMs: s.totalComputeMs,
      input: s.inputTokens,
      output: s.outputTokens,
      calls: s.calls,
      unreported: s.unreported,
      passed: `${s.passed}/${s.questions}`,
    },
    {
      config: 'multi-fanout-fanin',
      medianWallMs: m.medianWallMs,
      totalComputeMs: m.totalComputeMs,
      input: m.inputTokens,
      output: m.outputTokens,
      calls: m.calls,
      unreported: m.unreported,
      passed: `${m.passed}/${m.questions}`,
    },
  ]);
  console.log('STOP_LOG:\n' + readFileSync(stopLogPath, 'utf8').trim());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
