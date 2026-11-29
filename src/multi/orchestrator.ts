import { z } from 'zod';
import type { ModelSpec } from '../models';
import {
  BudgetTracker,
  type BudgetLimits,
  type BudgetSnapshot,
  type StopReason,
} from './budget';

export interface FileSnippet {
  readonly path: string;
  readonly content: string;
}

export const auditFindingSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().min(1),
  severity: z.enum(['high', 'medium', 'low']),
  claim: z.string().min(1),
  quote: z.string().min(1),
});

export type AuditFinding = z.infer<typeof auditFindingSchema>;

const workerResponseSchema = z.object({
  findings: z.array(auditFindingSchema),
});

const verifierItemSchema = z.object({
  index: z.number().int().min(0),
  supported: z.boolean(),
  reason: z.string().min(1),
});

const verifierResponseSchema = z.object({
  verdicts: z.array(verifierItemSchema),
});

export interface InvokeResult {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export type ModelInvoker = (req: {
  readonly system: string;
  readonly prompt: string;
}) => Promise<InvokeResult>;

export interface BoundModel {
  readonly spec: ModelSpec;
  readonly invoke: ModelInvoker;
}

export interface AgentSpan {
  readonly agent: string;
  readonly role: 'single' | 'worker' | 'verifier';
  readonly modelId: string;
  readonly provider: string;
  readonly status: 'ok' | 'stopped_budget' | 'error';
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly durationMs: number;
  readonly note: string;
}

export interface RunResult {
  readonly mode: 'single' | 'multi';
  readonly status: 'completed' | 'stopped_budget';
  readonly stopReason: StopReason | null;
  readonly findings: readonly AuditFinding[];
  readonly verifiedFindings: readonly AuditFinding[];
  readonly rejectedCount: number;
  readonly spans: readonly AgentSpan[];
  readonly totals: BudgetSnapshot;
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
    throw new Error(`No JSON object found in model output: ${cleaned.slice(0, 120)}`);
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

function numberLines(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line, idx) => `${idx + 1}: ${line}`)
    .join('\n');
}

function parseFindingsSafe(rawText: string, fallbackFile: string): AuditFinding[] {
  try {
    const parsed = extractJsonObject(rawText);
    const strict = workerResponseSchema.safeParse(parsed);
    if (strict.success) return strict.data.findings;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'findings' in parsed &&
      Array.isArray((parsed as { findings: unknown }).findings)
    ) {
      const items: AuditFinding[] = [];
      for (const entry of (parsed as { findings: unknown[] }).findings) {
        if (typeof entry !== 'object' || entry === null) continue;
        const rec = entry as Record<string, unknown>;
        const candidate = auditFindingSchema.safeParse({
          file: typeof rec.file === 'string' && rec.file.trim() ? rec.file : fallbackFile,
          line: typeof rec.line === 'number' ? Math.max(1, Math.round(rec.line)) : 1,
          severity:
            rec.severity === 'high' || rec.severity === 'medium' || rec.severity === 'low'
              ? rec.severity
              : 'medium',
          claim: typeof rec.claim === 'string' ? rec.claim.trim() : '',
          quote: typeof rec.quote === 'string' ? rec.quote.trim() : '',
        });
        if (candidate.success) items.push(candidate.data);
      }
      return items;
    }
    return [];
  } catch {
    return [];
  }
}

const WORKER_SYSTEM =
  'You are a strict read-only TypeScript code auditor. Find real edge-case bugs or input-handling risks ONLY in the provided numbered source file. Return ONLY valid JSON matching {"findings":[{"file":string,"line":number,"severity":"high"|"medium"|"low","claim":string,"quote":string}]}. Max 2 concrete findings, exact code quote from the file.';

const VERIFIER_SYSTEM =
  'You are an independent audit verifier from a separate model family. Check each candidate finding against the exact source excerpts. Mark supported=true ONLY if the line and quote accurately reflect a real code issue in the snippet. Keep each reason under 8 words. Return ONLY valid JSON matching {"verdicts":[{"index":number,"supported":boolean,"reason":string}]}. /no_think';

export async function runSingleAgent(
  files: readonly FileSnippet[],
  model: BoundModel,
  limits: BudgetLimits,
): Promise<RunResult> {
  const budget = new BudgetTracker(limits);
  const spans: AgentSpan[] = [];

  const stopBefore = budget.reserveCall();
  if (stopBefore !== null) {
    spans.push({
      agent: 'single-auditor',
      role: 'single',
      modelId: model.spec.id,
      provider: model.spec.provider,
      status: 'stopped_budget',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      durationMs: 0,
      note: `Stopped before call: ${stopBefore}`,
    });
    return {
      mode: 'single',
      status: 'stopped_budget',
      stopReason: stopBefore,
      findings: [],
      verifiedFindings: [],
      rejectedCount: 0,
      spans,
      totals: budget.snapshot(),
    };
  }

  const combined = files
    .map((f) => `=== FILE: ${f.path} ===\n${numberLines(f.content)}`)
    .join('\n\n');

  const t0 = Date.now();
  const res = await model.invoke({
    system: WORKER_SYSTEM,
    prompt: `Audit all ${files.length} files below and return JSON only:\n\n${combined}`,
  });
  const durationMs = Date.now() - t0;
  const usage = budget.record(model.spec, res.inputTokens, res.outputTokens, durationMs);
  const findings = parseFindingsSafe(res.text, files[0]?.path ?? 'unknown');

  spans.push({
    agent: 'single-auditor',
    role: 'single',
    modelId: model.spec.id,
    provider: model.spec.provider,
    status: 'ok',
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    durationMs: usage.durationMs,
    note: `Parsed ${findings.length} findings across ${files.length} files`,
  });

  const totals = budget.snapshot();
  return {
    mode: 'single',
    status: totals.stopReason === null ? 'completed' : 'stopped_budget',
    stopReason: totals.stopReason,
    findings,
    verifiedFindings: findings,
    rejectedCount: 0,
    spans,
    totals,
  };
}

export async function runMultiAgent(
  files: readonly FileSnippet[],
  workerModel: BoundModel,
  verifierModel: BoundModel,
  limits: BudgetLimits,
): Promise<RunResult> {
  const budget = new BudgetTracker(limits);
  const spans: AgentSpan[] = [];
  const allFindings: AuditFinding[] = [];

  // Fan-out: паралельні воркери по 1 файлу на агента зі спільним BudgetTracker
  const workerResults = await Promise.all(
    files.map(async (file, idx): Promise<{ span: AgentSpan; findings: AuditFinding[] }> => {
      const agentName = `worker-${idx + 1}`;
      const stopBefore = budget.reserveCall();
      if (stopBefore !== null) {
        return {
          span: {
            agent: agentName,
            role: 'worker',
            modelId: workerModel.spec.id,
            provider: workerModel.spec.provider,
            status: 'stopped_budget',
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            durationMs: 0,
            note: `Skipped ${file.path}: ${stopBefore}`,
          },
          findings: [],
        };
      }

      const t0 = Date.now();
      try {
        const res = await workerModel.invoke({
          system: WORKER_SYSTEM,
          prompt: `Audit ONLY this file and return JSON:\n=== FILE: ${file.path} ===\n${numberLines(file.content)}`,
        });
        const durationMs = Date.now() - t0;
        const usage = budget.record(
          workerModel.spec,
          res.inputTokens,
          res.outputTokens,
          durationMs,
        );
        const findings = parseFindingsSafe(res.text, file.path);
        return {
          span: {
            agent: agentName,
            role: 'worker',
            modelId: workerModel.spec.id,
            provider: workerModel.spec.provider,
            status: 'ok',
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            costUsd: usage.costUsd,
            durationMs: usage.durationMs,
            note: `${file.path}: ${findings.length} findings`,
          },
          findings,
        };
      } catch (err) {
        const durationMs = Date.now() - t0;
        return {
          span: {
            agent: agentName,
            role: 'worker',
            modelId: workerModel.spec.id,
            provider: workerModel.spec.provider,
            status: 'error',
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            durationMs,
            note: err instanceof Error ? err.message : String(err),
          },
          findings: [],
        };
      }
    }),
  );

  for (const wr of workerResults) {
    spans.push(wr.span);
    allFindings.push(...wr.findings);
  }

  // Fan-in: незалежний верифікатор з іншої родини моделей
  const stopBeforeVerify = budget.reserveCall();
  if (stopBeforeVerify !== null) {
    spans.push({
      agent: 'verifier-fanin',
      role: 'verifier',
      modelId: verifierModel.spec.id,
      provider: verifierModel.spec.provider,
      status: 'stopped_budget',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      durationMs: 0,
      note: `Skipped fan-in verification: ${stopBeforeVerify}`,
    });
    const totals = budget.snapshot();
    return {
      mode: 'multi',
      status: 'stopped_budget',
      stopReason: stopBeforeVerify,
      findings: allFindings,
      verifiedFindings: [],
      rejectedCount: 0,
      spans,
      totals,
    };
  }

  const excerptFor = (finding: AuditFinding): string => {
    const match = files.find(
      (f) => f.path === finding.file || f.path.endsWith(finding.file),
    );
    if (!match) return '(file not found)';
    const lines = match.content.split(/\r?\n/);
    const from = Math.max(0, finding.line - 3);
    const to = Math.min(lines.length, finding.line + 2);
    return lines
      .slice(from, to)
      .map((text, offset) => `${from + offset + 1}: ${text}`)
      .join('\n');
  };

  const compactBlock = allFindings
    .map(
      (f, index) =>
        `[${index}] ${f.file}:${f.line} (${f.severity}) ${f.claim}\nQuote: ${f.quote}\nCode:\n${excerptFor(f)}`,
    )
    .join('\n---\n');

  const tv0 = Date.now();
  const verifyRes = await verifierModel.invoke({
    system: VERIFIER_SYSTEM,
    prompt: `Verify each indexed finding against its Code excerpt. Return JSON only.\n\n${compactBlock}\n/no_think`,
  });
  const verifyDurationMs = Date.now() - tv0;
  const verifyUsage = budget.record(
    verifierModel.spec,
    verifyRes.inputTokens,
    verifyRes.outputTokens,
    verifyDurationMs,
  );

  const verifiedFindings: AuditFinding[] = [];
  let rejectedCount = 0;
  let verifyNote = 'Verified';

  try {
    const parsed = verifierResponseSchema.safeParse(extractJsonObject(verifyRes.text));
    if (parsed.success) {
      const verdictMap = new Map<number, boolean>();
      for (const v of parsed.data.verdicts) {
        verdictMap.set(v.index, v.supported);
      }
      allFindings.forEach((f, idx) => {
        if (verdictMap.get(idx) === true) {
          verifiedFindings.push(f);
        } else {
          rejectedCount += 1;
        }
      });
      verifyNote = `Supported ${verifiedFindings.length}/${allFindings.length} (rejected ${rejectedCount})`;
    } else {
      verifyNote = `Verifier schema mismatch: ${parsed.error.issues[0]?.message ?? 'invalid JSON'}`;
      rejectedCount = allFindings.length;
    }
  } catch (err) {
    verifyNote = `Verifier JSON parse error: ${err instanceof Error ? err.message : String(err)}`;
    rejectedCount = allFindings.length;
  }

  spans.push({
    agent: 'verifier-fanin',
    role: 'verifier',
    modelId: verifierModel.spec.id,
    provider: verifierModel.spec.provider,
    status: 'ok',
    inputTokens: verifyUsage.inputTokens,
    outputTokens: verifyUsage.outputTokens,
    costUsd: verifyUsage.costUsd,
    durationMs: verifyUsage.durationMs,
    note: verifyNote,
  });

  const totals = budget.snapshot();
  return {
    mode: 'multi',
    status: totals.stopReason === null ? 'completed' : 'stopped_budget',
    stopReason: totals.stopReason,
    findings: allFindings,
    verifiedFindings,
    rejectedCount,
    spans,
    totals,
  };
}
