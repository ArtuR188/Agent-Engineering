import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import {
  criterionVerdict,
  isBlocked,
  verifyReport,
  type CriterionVerdict,
  type VerifyReport,
} from '../verify/schema';
import {
  add,
  addLost,
  tokensUsed,
  type Budget,
  type Spent,
  type Usage,
} from './budget';
import type { BranchOut, Stop } from './fanout';

export const claimSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  evidence: z.string().min(1),
});

export type SynthesisClaim = z.infer<typeof claimSchema>;

export const synthesisSchema = z.object({
  answer: z.string().min(1),
  claims: z.array(claimSchema).min(1).max(4),
});

export type SynthesisDraft = z.infer<typeof synthesisSchema>;

export interface TextInvokeResult {
  readonly text: string;
  readonly usage: Usage;
}

export type TextInvoker = (req: {
  readonly system: string;
  readonly prompt: string;
  readonly functionId: string;
}) => Promise<TextInvokeResult>;

export interface PipelineResult {
  readonly taskId: string;
  readonly status: 'written' | 'blocked_verifier' | 'stopped_budget';
  readonly stop: Stop;
  readonly answer: string | null;
  readonly claims: readonly SynthesisClaim[];
  readonly report: VerifyReport | null;
  readonly wrotePath: string | null;
  readonly spent: Spent;
  readonly wallMs: number;
  readonly failedLanes: readonly string[];
}

/** Прибирає блок міркувань <think>...</think> (зокрема у qwen3:4b). */
export function stripThinkTags(raw: string): string {
  const closeIdx = raw.lastIndexOf('</think>');
  const afterClose =
    closeIdx >= 0 ? raw.slice(closeIdx + '</think>'.length) : raw;
  return afterClose.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export function extractJsonObject(raw: string): unknown {
  const cleaned = stripThinkTags(raw)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error(`No JSON object found: ${cleaned.slice(0, 120)}`);
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

const SYNTH_SYSTEM =
  'You are a single-lane synthesizer combining parallel read-only repository reports. Return ONLY valid JSON: {"answer":string,"claims":[{"id":"C1","statement":string,"evidence":string}]}. Provide 2 to 3 concrete claims; every evidence field MUST cite an exact file path, line/symbol, or commit hash from the branch outputs.';

const VERIFY_CRITERION_SYSTEM =
  'You are an independent verifier from a separate model family with NO tools. Check ONE claim against the provided branch excerpts. Return ONLY valid JSON: {"verdict":"pass"|"fail"|"unknown","reason":string,"evidence":string}. Mark "pass" ONLY if the branch excerpts directly support the claim and its cited path/symbol/commit. For "unknown", evidence MUST be empty string "". Keep reason concise.';

function normalizeVerdict(id: string, rawText: string): CriterionVerdict {
  try {
    const parsed = extractJsonObject(rawText) as Record<string, unknown>;
    const rawVerdict = parsed.verdict;
    let verdict: 'pass' | 'fail' | 'unknown' =
      rawVerdict === 'pass' || rawVerdict === 'fail' || rawVerdict === 'unknown'
        ? rawVerdict
        : 'unknown';
    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim() !== ''
        ? parsed.reason.trim()
        : 'Verifier did not supply a reason';
    let evidence =
      typeof parsed.evidence === 'string' ? parsed.evidence.trim() : '';

    if (verdict === 'unknown') {
      evidence = '';
    } else if (evidence === '') {
      verdict = 'unknown';
      evidence = '';
    }

    return criterionVerdict.parse({ id, verdict, reason, evidence });
  } catch (err) {
    return criterionVerdict.parse({
      id,
      verdict: 'unknown',
      reason: `Parse error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160),
      evidence: '',
    });
  }
}

/**
 * Fan-in: звідник (1 виклик) -> верифікатор іншої родини (1 запит на 1 критерій + isBlocked)
 * -> ЄДИНА смуга запису (тільки якщо всі критерії pass).
 * Політика при перевищенні бюджету або провалі верифікатора: падаємо закрито (нічого не пишемо).
 */
export async function synthesizeVerifyAndWrite(opts: {
  readonly taskId: string;
  readonly question: string;
  readonly branches: readonly BranchOut[];
  readonly failedLanes: readonly string[];
  readonly spentSoFar: Spent;
  readonly fanOutWallMs: number;
  readonly fanOutStop: Stop;
  readonly budget: Budget;
  readonly synthesizer: TextInvoker;
  readonly verifier: TextInvoker;
  /** Єдина функція запису: викликається ТІЛЬКИ після !isBlocked(report). */
  readonly writeArtifact: (payload: {
    readonly taskId: string;
    readonly answer: string;
    readonly claims: readonly SynthesisClaim[];
    readonly report: VerifyReport;
  }) => string;
}): Promise<PipelineResult> {
  const tPipe0 = performance.now();
  let spent = opts.spentSoFar;

  // Якщо fan-out уже зупинився або втратив гілку — падаємо закрито (без часткової підробки)
  if (opts.fanOutStop !== 'none' || opts.failedLanes.length > 0) {
    return {
      taskId: opts.taskId,
      status: 'stopped_budget',
      stop: opts.fanOutStop !== 'none' ? opts.fanOutStop : 'turn-budget',
      answer: null,
      claims: [],
      report: null,
      wrotePath: null,
      spent,
      wallMs: opts.fanOutWallMs + Math.round(performance.now() - tPipe0),
      failedLanes: opts.failedLanes,
    };
  }

  const checkLimit = (nextCalls: number): Stop => {
    if (spent.calls + nextCalls > opts.budget.maxTurns) return 'turn-budget';
    if (tokensUsed(spent) >= opts.budget.tokenCeiling) return 'token-ceiling';
    if (opts.fanOutWallMs + (performance.now() - tPipe0) >= opts.budget.wallClockMs) {
      return 'wall-clock';
    }
    return 'none';
  };

  // 1. Звідник (один послідовний прохід після fan-in)
  const stopBeforeSynth = checkLimit(1);
  if (stopBeforeSynth !== 'none') {
    return {
      taskId: opts.taskId,
      status: 'stopped_budget',
      stop: stopBeforeSynth,
      answer: null,
      claims: [],
      report: null,
      wrotePath: null,
      spent,
      wallMs: opts.fanOutWallMs + Math.round(performance.now() - tPipe0),
      failedLanes: opts.failedLanes,
    };
  }

  const branchContext = opts.branches
    .map((b) => `=== LANE: ${b.lane} ===\n${b.text}`)
    .join('\n\n');

  const ts0 = performance.now();
  let draft: SynthesisDraft;
  try {
    const synthRes = await opts.synthesizer({
      system: SYNTH_SYSTEM,
      prompt: `Question: ${opts.question}\n\nBranch reports:\n${branchContext}`,
      functionId: `${opts.taskId}/synthesizer`,
    });
    spent = add(spent, synthRes.usage, performance.now() - ts0);
    draft = synthesisSchema.parse(extractJsonObject(synthRes.text));
  } catch {
    spent = addLost(spent, performance.now() - ts0);
    return {
      taskId: opts.taskId,
      status: 'blocked_verifier',
      stop: 'none',
      answer: null,
      claims: [],
      report: null,
      wrotePath: null,
      spent,
      wallMs: opts.fanOutWallMs + Math.round(performance.now() - tPipe0),
      failedLanes: opts.failedLanes,
    };
  }

  // 2. Верифікатор на fan-in: 1 запит на 1 твердження, строга схема Л3 + isBlocked
  const verdicts: CriterionVerdict[] = [];
  for (const claim of draft.claims) {
    const stopBeforeVerify = checkLimit(1);
    if (stopBeforeVerify !== 'none') {
      return {
        taskId: opts.taskId,
        status: 'stopped_budget',
        stop: stopBeforeVerify,
        answer: draft.answer,
        claims: draft.claims,
        report: null,
        wrotePath: null,
        spent,
        wallMs: opts.fanOutWallMs + Math.round(performance.now() - tPipe0),
        failedLanes: opts.failedLanes,
      };
    }

    const tv0 = performance.now();
    try {
      const vRes = await opts.verifier({
        system: VERIFY_CRITERION_SYSTEM,
        prompt: `CLAIM [${claim.id}]: ${claim.statement}\nCITED EVIDENCE: ${claim.evidence}\n\nBRANCH EXCERPTS:\n${branchContext.slice(0, 3200)}`,
        functionId: `${opts.taskId}/verifier/${claim.id}`,
      });
      spent = add(spent, vRes.usage, performance.now() - tv0);
      verdicts.push(normalizeVerdict(claim.id, vRes.text));
    } catch {
      spent = addLost(spent, performance.now() - tv0);
      verdicts.push(
        criterionVerdict.parse({
          id: claim.id,
          verdict: 'unknown',
          reason: 'Verifier call failed',
          evidence: '',
        }),
      );
    }
  }

  const report = verifyReport.parse({ results: verdicts });

  // Брама верифікатора: блокує ВСЕ, що не pass (unknown теж)
  if (isBlocked(report)) {
    return {
      taskId: opts.taskId,
      status: 'blocked_verifier',
      stop: 'none',
      answer: draft.answer,
      claims: draft.claims,
      report,
      wrotePath: null,
      spent,
      wallMs: opts.fanOutWallMs + Math.round(performance.now() - tPipe0),
      failedLanes: opts.failedLanes,
    };
  }

  // 3. Єдина смуга запису (досягається ТІЛЬКИ після pass по всіх критеріях)
  const wrotePath = opts.writeArtifact({
    taskId: opts.taskId,
    answer: draft.answer,
    claims: draft.claims,
    report,
  });

  return {
    taskId: opts.taskId,
    status: 'written',
    stop: 'none',
    answer: draft.answer,
    claims: draft.claims,
    report,
    wrotePath,
    spent,
    wallMs: opts.fanOutWallMs + Math.round(performance.now() - tPipe0),
    failedLanes: opts.failedLanes,
  };
}
