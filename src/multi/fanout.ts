import { generateText, isStepCount } from 'ai';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  add,
  addLost,
  empty,
  tokensUsed,
  type Budget,
  type Spent,
  type Usage,
} from './budget';

export type AiModel = Parameters<typeof generateText>[0]['model'];
export type ReadOnlyTools = NonNullable<Parameters<typeof generateText>[0]['tools']>;

export type Branch = {
  readonly lane: string;
  readonly prompt: string;
};

export type BranchOut = {
  readonly lane: string;
  readonly text: string;
};

export type Stop = 'none' | 'token-ceiling' | 'turn-budget' | 'wall-clock';

export interface BranchRunnerInput {
  readonly lane: string;
  readonly prompt: string;
  readonly taskId: string;
  readonly stepsPerBranch: number;
  readonly signal: AbortSignal;
}

export interface BranchRunnerOutput {
  readonly text: string;
  readonly usage: Usage;
}

export type BranchRunner = (input: BranchRunnerInput) => Promise<BranchRunnerOutput>;

export interface FanOutResult {
  readonly out: readonly BranchOut[];
  readonly spent: Spent;
  readonly wallMs: number;
  readonly stop: Stop;
  readonly failed: readonly string[];
  readonly stoppedRound: number | null;
}

export function createAiSdkBranchRunner(
  model: AiModel,
  readOnlyTools: ReadOnlyTools,
): BranchRunner {
  return async ({ lane, prompt, taskId, stepsPerBranch, signal }) => {
    const r = await generateText({
      model,
      prompt,
      tools: readOnlyTools,
      stopWhen: [isStepCount(stepsPerBranch)],
      abortSignal: signal,
      maxRetries: 1,
      telemetry: {
        isEnabled: true,
        functionId: `${taskId}/${lane}`,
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

export async function fanOut(opts: {
  readonly model?: AiModel;
  readonly readOnlyTools?: ReadOnlyTools;
  readonly runner?: BranchRunner;
  readonly rounds: readonly (readonly Branch[])[];
  readonly budget: Budget;
  readonly taskId: string;
  /** Шлях до журналу зупинок; null вимикає запис на диск (для юніт-тестів). */
  readonly stopLogPath?: string | null;
}): Promise<FanOutResult> {
  const { budget } = opts;
  const runBranch: BranchRunner =
    opts.runner ??
    (() => {
      if (!opts.model || !opts.readOnlyTools) {
        throw new Error('fanOut вимагає або runner, або (model + readOnlyTools)');
      }
      return createAiSdkBranchRunner(opts.model, opts.readOnlyTools);
    })();

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), budget.wallClockMs);
  const wall0 = performance.now();

  let spent = empty();
  const out: BranchOut[] = [];
  const failed: string[] = [];
  let stop: Stop = 'none';
  let stoppedRound: number | null = null;
  const stopLogPath =
    opts.stopLogPath === undefined ? 'docs/lab4/traces/budget-stop.jsonl' : opts.stopLogPath;

  const over = (nextCalls: number): Stop => {
    if (spent.calls + nextCalls > budget.maxTurns) return 'turn-budget';
    if (tokensUsed(spent) >= budget.tokenCeiling) return 'token-ceiling';
    if (ac.signal.aborted) return 'wall-clock';
    return 'none';
  };

  try {
    for (const [i, round] of opts.rounds.entries()) {
      if (round.length > budget.maxBranches) {
        throw new Error(`раунд ${i}: гілок ${round.length}, межа ${budget.maxBranches}`);
      }
      // Перша перевірка: ПЕРЕД раундом
      stop = over(round.length);
      if (stop !== 'none') {
        stoppedRound = i;
        logStop(stopLogPath, opts.taskId, stop, i, spent);
        break;
      }

      const settled = await Promise.allSettled(
        round.map(async (b) => {
          const t0 = performance.now();
          try {
            const res = await runBranch({
              lane: b.lane,
              prompt: b.prompt,
              taskId: opts.taskId,
              stepsPerBranch: budget.stepsPerBranch,
              signal: ac.signal,
            });
            return {
              ok: true as const,
              lane: b.lane,
              text: res.text,
              usage: res.usage,
              ms: performance.now() - t0,
            };
          } catch {
            return {
              ok: false as const,
              lane: b.lane,
              ms: performance.now() - t0,
            };
          }
        }),
      );

      for (const [j, s] of settled.entries()) {
        const fallbackLane = round[j]?.lane ?? `branch-${j}`;
        if (s.status !== 'fulfilled') {
          failed.push(fallbackLane);
          spent = addLost(spent, 0);
          continue;
        }
        if (s.value.ok) {
          spent = add(spent, s.value.usage, s.value.ms);
          out.push({ lane: s.value.lane, text: s.value.text });
        } else {
          failed.push(s.value.lane);
          spent = addLost(spent, s.value.ms);
        }
      }

      // Друга перевірка: ПІСЛЯ раунду (на fan-in), інакше при 1 раунді стеля токенів не спрацює
      stop = over(0);
      if (stop !== 'none') {
        stoppedRound = i;
        ac.abort();
        logStop(stopLogPath, opts.taskId, stop, i, spent);
        break;
      }
    }
  } finally {
    clearTimeout(timer);
  }

  return {
    out,
    spent,
    wallMs: Math.round(performance.now() - wall0),
    stop,
    failed,
    stoppedRound,
  };
}

function logStop(
  logPath: string | null,
  taskId: string,
  limit: Stop,
  round: number,
  spent: Spent,
): void {
  if (logPath === null) return;
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(
    logPath,
    `${JSON.stringify({ at: new Date().toISOString(), taskId, limit, round, spent })}\n`,
    'utf8',
  );
}
