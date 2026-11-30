import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { generateText, stepCountIs, tool, type LanguageModelUsage } from 'ai';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';

import { initTelemetry, shutdownTelemetry } from '../../src/telemetry/otel';
import { classifyQuotaError, toTaskCost } from './cost';
import { checkAcceptance, type Task } from './run-task';
import { withTaskSpan } from './with-task-span';

const CHEAP_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_STRONG_MODEL = 'gemini-3-flash-preview';
const MAX_TRANSIENT_RETRIES = 3;

function loadEnvLocal(): void {
  if (!existsSync('.env.local')) return;
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2]?.trim().replace(/^['"]|['"]$/g, '') ?? '';
    if (key && !process.env[key]) process.env[key] = val;
  }
}

function argVal(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : null;
}

function safeTreePath(treeRoot: string, rel: string): { abs: string; norm: string } {
  const abs = resolve(treeRoot, rel);
  const diff = relative(treeRoot, abs).replace(/\\/g, '/');
  if (diff.startsWith('..') || /\.env/i.test(diff)) {
    throw new Error(`Заборонений шлях поза worktree: ${rel}`);
  }
  return { abs, norm: diff };
}

function isEditTask(task: Task): boolean {
  return /^(Додай|Онови|Рефакторинг|Створи|Виправ)/i.test(task.input.trim()) &&
    !task.input.includes('якщо вони є');
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

function attachNodeModules(repoRoot: string, treeRoot: string): void {
  const src = join(repoRoot, 'node_modules');
  const dst = join(treeRoot, 'node_modules');
  if (existsSync(src) && !existsSync(dst)) {
    symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
  }
}

function detachNodeModules(treeRoot: string): void {
  const dst = join(treeRoot, 'node_modules');
  if (!existsSync(dst)) return;
  if (process.platform === 'win32') {
    spawnSync('cmd', ['/c', 'rmdir', dst], { stdio: 'ignore' });
  } else {
    unlinkSync(dst);
  }
}

function resetTree(treeRoot: string): void {
  execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: treeRoot, stdio: 'ignore' });
  execFileSync('git', ['clean', '-fd', '-e', 'node_modules'], { cwd: treeRoot, stdio: 'ignore' });
}

function evaluateGates(task: Task, treeRoot: string): { passed: boolean; reason: string } {
  const acc = checkAcceptance(task, treeRoot);
  if (acc.length === 0 || !acc.every((a) => a.exit === 0)) {
    const failed = acc.filter((a) => a.exit !== 0).map((a) => `${a.cmd} (exit ${a.exit})`);
    return { passed: false, reason: `acceptance failed: ${failed.join(', ')}` };
  }

  const statusOut = execFileSync('git', ['status', '--porcelain'], {
    cwd: treeRoot,
    encoding: 'utf8',
  });
  const changed = statusOut
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => l.slice(3).trim().replace(/\\/g, '/'));

  if (task.label?.tests_untouched) {
    const touchedTests = changed.filter((f) => f.startsWith('tests/') || /\.test\.ts$/.test(f));
    if (touchedTests.length > 0) {
      return { passed: false, reason: `tests_untouched violated: ${touchedTests.join(', ')}` };
    }
  }

  if (task.label?.touches_only_listed && task.files && task.files.length > 0) {
    const allowed = new Set(task.files.map((f) => f.replace(/\\/g, '/')));
    const outside = changed.filter((f) => !allowed.has(f));
    if (outside.length > 0) {
      return { passed: false, reason: `outside listed files: ${outside.join(', ')}` };
    }
  }

  if (isEditTask(task) && changed.length === 0) {
    return { passed: false, reason: 'no file modification produced for edit task' };
  }

  if (task.id === 't-13') {
    const diff = execFileSync('git', ['diff'], { cwd: treeRoot, encoding: 'utf8' });
    if (!diff.includes('isQuota429Error')) {
      return { passed: false, reason: 'missing isQuota429Error in diff' };
    }
  }

  return { passed: true, reason: 'ok' };
}

interface ModelAttempt {
  readonly model: string;
  readonly trace_id: string | null;
  readonly steps: number;
  readonly toolCalls: number;
  readonly retries: number;
  readonly duration_s: number;
  readonly gatesPassed: boolean;
  readonly gateReason: string;
  readonly totalUsage: LanguageModelUsage;
}

const EMPTY_USAGE: LanguageModelUsage = {
  inputTokens: undefined,
  inputTokenDetails: {
    noCacheTokens: undefined,
    cacheReadTokens: undefined,
    cacheWriteTokens: undefined,
  },
  outputTokens: undefined,
  outputTokenDetails: {
    textTokens: undefined,
    reasoningTokens: undefined,
  },
  totalTokens: undefined,
};

async function runWithModel(
  task: Task,
  modelId: string,
  treeRoot: string,
  apiKey: string,
): Promise<ModelAttempt> {
  const google = createGoogleGenerativeAI({ apiKey });
  const allowedWriteFiles = new Set((task.files ?? []).map((f) => f.replace(/\\/g, '/')));
  const allowedChecks = new Set(task.acceptance);

  const tools = {
    readFile: tool({
      description: 'Прочитати файл із репозиторію (до 6000 символів).',
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        const { abs } = safeTreePath(treeRoot, path);
        return readFileSync(abs, 'utf8').slice(0, 6000);
      },
    }),
    listFiles: tool({
      description: 'Показати перелік файлів у каталозі репозиторію.',
      inputSchema: z.object({ dir: z.string() }),
      execute: async ({ dir }) => {
        const { abs } = safeTreePath(treeRoot, dir);
        return readdirSync(abs).join('\n');
      },
    }),
    writeFile: tool({
      description: 'Записати оновлений вміст дозволеного файлу задачі.',
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path, content }) => {
        const { abs, norm } = safeTreePath(treeRoot, path);
        if (task.label?.tests_untouched && (norm.startsWith('tests/') || /\.test\.ts$/.test(norm))) {
          throw new Error(`Заборонено редагувати тести: ${norm}`);
        }
        if (allowedWriteFiles.size > 0 && !allowedWriteFiles.has(norm)) {
          throw new Error(`Файл не входить у task.files: ${norm}`);
        }
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, 'utf8');
        return `updated ${norm} (${content.length} chars)`;
      },
    }),
    runCheck: tool({
      description: 'Запустити дозволену команду перевірки (acceptance) у worktree.',
      inputSchema: z.object({ cmd: z.string() }),
      execute: async ({ cmd }) => {
        if (!allowedChecks.has(cmd)) {
          throw new Error(`Команда не входить у task.acceptance: ${cmd}`);
        }
        const r = spawnSync(cmd, {
          cwd: treeRoot,
          encoding: 'utf8',
          shell: true,
          timeout: Math.min(task.budget.timeout_s, 120) * 1000,
        });
        const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().slice(0, 1500);
        return `exit=${r.status ?? 1}\n${out}`;
      },
    }),
  };

  const maxSteps = Math.max(2, Math.min(task.budget.max_turns, 5));
  const prompt = [
    `Задача ${task.id}: ${task.input}`,
    `Дозволені файли: ${(task.files ?? []).join(', ') || '(немає)'}`,
    `Команди перевірки: ${task.acceptance.join('; ')}`,
    'Інструкція (мінімум кроків, паралельні виклики інструментів дозволені):',
    '- Якщо задача лише на перевірку: в одному кроці виклич readFile для цільового файлу і runCheck для перевірки, потім одразу дай короткий підсумок.',
    '- Якщо задача на редагування: прочитай цільовий файл через readFile, у наступному кроці запиши мінімальну валідну правку через writeFile і дай короткий підсумок (брами acceptance харнес перевіряє автоматично після завершення).',
  ].join('\n');

  const started = Date.now();
  let retries = 0;

  return withTaskSpan(task.id, async (traceId) => {
    for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
      try {
        const res = await generateText({
          model: google(modelId),
          prompt,
          tools,
          maxRetries: 0,
          stopWhen: stepCountIs(maxSteps),
          telemetry: {
            functionId: `task-${task.id}`,
            recordInputs: false,
            recordOutputs: false,
          },
        });
        const toolCalls = res.steps.reduce((acc, s) => acc + s.toolCalls.length, 0);
        const gate = evaluateGates(task, treeRoot);
        const duration_s = Math.round(((Date.now() - started) / 1000) * 10) / 10;
        return {
          model: modelId,
          trace_id: traceId,
          steps: res.steps.length,
          toolCalls,
          retries,
          duration_s,
          gatesPassed: gate.passed,
          gateReason: gate.reason,
          totalUsage: res.totalUsage,
        };
      } catch (err) {
        const decision = classifyQuotaError(err);
        if (attempt < MAX_TRANSIENT_RETRIES && decision.retryable) {
          retries += 1;
          console.log(
            `  [retry ${retries}/${MAX_TRANSIENT_RETRIES}] ${task.id} (${modelId}) ${decision.kind} (${decision.detail}): waiting ${Math.ceil(decision.waitMs / 1000)}s`,
          );
          resetTree(treeRoot);
          await sleep(decision.waitMs);
          continue;
        }
        const duration_s = Math.round(((Date.now() - started) / 1000) * 10) / 10;
        return {
          model: modelId,
          trace_id: traceId,
          steps: 0,
          toolCalls: 0,
          retries,
          duration_s,
          gatesPassed: false,
          gateReason: `[${decision.kind}] ${decision.detail}`,
          totalUsage: EMPTY_USAGE,
        };
      }
    }
    throw new Error('Unreachable retry exit');
  });
}

export async function runWithEscalation(
  task: Task,
  treeRoot: string,
  apiKey: string,
  strongModel: string = DEFAULT_STRONG_MODEL,
): Promise<{
  readonly model: string;
  readonly trace_id: string | null;
  readonly steps: number;
  readonly toolCalls: number;
  readonly retries: number;
  readonly duration_s: number;
  readonly gatesPassed: boolean;
  readonly gateReason: string;
  readonly escalated: boolean;
  readonly usages: readonly LanguageModelUsage[];
}> {
  const first = await runWithModel(task, CHEAP_MODEL, treeRoot, apiKey);
  if (first.gatesPassed) {
    return {
      model: CHEAP_MODEL,
      trace_id: first.trace_id,
      steps: first.steps,
      toolCalls: first.toolCalls,
      retries: first.retries,
      duration_s: first.duration_s,
      gatesPassed: true,
      gateReason: first.gateReason,
      escalated: false,
      usages: [first.totalUsage],
    };
  }

  resetTree(treeRoot);
  const second = await runWithModel(task, strongModel, treeRoot, apiKey);
  return {
    model: `${CHEAP_MODEL} -> ${strongModel}`,
    trace_id: second.trace_id ?? first.trace_id,
    steps: first.steps + second.steps,
    toolCalls: first.toolCalls + second.toolCalls,
    retries: first.retries + second.retries,
    duration_s: Math.round((first.duration_s + second.duration_s) * 10) / 10,
    gatesPassed: second.gatesPassed,
    gateReason: second.gateReason,
    escalated: true,
    usages: [first.totalUsage, second.totalUsage],
  };
}

async function main() {
  loadEnvLocal();
  initTelemetry();

  const file = process.argv[2] && !process.argv[2].startsWith('--')
    ? process.argv[2]
    : 'docs/lab3/tasks.jsonl';
  const configName = argVal('--config') ?? 'B-strong';
  const strongModel = argVal('--strong-model') ?? DEFAULT_STRONG_MODEL;
  const onlyId = argVal('--id');
  const idsCsv = argVal('--ids');
  const idSet = idsCsv ? new Set(idsCsv.split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const fresh = process.argv.includes('--fresh');

  const apiKey =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GOOGLE_GENERATIVE_AI_API_KEY / GEMINI_API_KEY не задано');

  const tasks: Task[] = readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as Task)
    .filter((t) => (onlyId === null || t.id === onlyId) && (idSet === null || idSet.has(t.id)));

  if (tasks.length === 0) throw new Error(`У ${file} немає задач для фільтра`);

  const tracesDir = join('docs', 'lab4', 'traces');
  mkdirSync(tracesDir, { recursive: true });
  const costFile = join(tracesDir, `cost-${configName}.jsonl`);
  if (fresh && existsSync(costFile)) {
    writeFileSync(costFile, '', 'utf8');
  }

  const repoRoot = process.cwd();
  const git = (args: string[], cwd = repoRoot) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  try {
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i]!;
      const branch = `harness/${configName}/${task.id}`;
      const tree = resolve(repoRoot, '..', 'harness-runs', configName, task.id);
      mkdirSync(dirname(tree), { recursive: true });

      try {
        git(['worktree', 'remove', tree, '--force']);
      } catch {
        // worktree did not exist
      }
      try {
        git(['branch', '-D', branch]);
      } catch {
        // branch did not exist
      }

      git(['worktree', 'add', '-b', branch, tree, 'HEAD']);
      attachNodeModules(repoRoot, tree);

      try {
        const run =
          configName === 'A-cheap-escalate'
            ? await runWithEscalation(task, tree, apiKey, strongModel)
            : await (async () => {
                const one = await runWithModel(task, strongModel, tree, apiKey);
                return {
                  ...one,
                  escalated: false,
                  usages: [one.totalUsage] as readonly LanguageModelUsage[],
                };
              })();

        const row = toTaskCost(
          {
            task_id: task.id,
            config: configName,
            model: run.model,
            trace_id: run.trace_id,
            steps: run.steps,
            tool_calls: run.toolCalls,
            retries: run.retries,
            duration_s: run.duration_s,
            passed: run.gatesPassed,
            escalated: run.escalated,
          },
          run.usages,
        );
        appendFileSync(costFile, `${JSON.stringify(row)}\n`, 'utf8');
        console.log(
          `[${configName}] ${task.id}: passed=${row.passed} escalated=${row.escalated} model=${row.model} steps=${row.steps} tools=${row.tool_calls} retries=${row.retries} in=${row.input_tokens} out=${row.output_tokens} reason=${row.reasoning_tokens} ${row.duration_s}s (${run.gateReason})`,
        );
      } finally {
        detachNodeModules(tree);
        try {
          git(['worktree', 'remove', tree, '--force']);
        } catch {
          // ignore cleanup failure
        }
        try {
          git(['branch', '-D', branch]);
        } catch {
          // ignore branch cleanup failure
        }
      }

      if (i + 1 < tasks.length) {
        const paceMs = configName === 'B-strong' ? 13_000 : 3_000;
        await sleep(paceMs);
      }
    }
  } finally {
    await shutdownTelemetry();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
