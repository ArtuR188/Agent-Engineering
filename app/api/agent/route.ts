import { after } from 'next/server';
import { ToolLoopAgent, tool, isStepCount } from 'ai';
import { google } from '@ai-sdk/google';
import { z } from 'zod';
import { withTaskSpan } from '../../../scripts/harness/with-task-span';
import { checkDailyBudget, recordUsage } from '../../../src/budget';
import { isAgentEnabled } from '../../../src/flags';
import { json } from '../../../src/http';
import { CATALOG } from '../../../src/models';
import { flushTelemetry } from '../../../src/telemetry';

export const maxDuration = 60; // Vercel Hobby: максимум 300 с

export async function POST(req: Request): Promise<Response> {
  after(async () => {
    await flushTelemetry();
  });

  if (!(await isAgentEnabled())) {
    return json({ error: 'agent_disabled' }, 503);
  }

  const budget = await checkDailyBudget();
  if (!budget.ok) {
    return json(
      {
        error: 'budget_exhausted',
        reason: budget.reason,
        counters: budget.counters,
        limits: budget.limits,
      },
      429,
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    prompt?: unknown;
    taskId?: unknown;
  };
  const prompt =
    typeof body.prompt === 'string' && body.prompt.trim() !== ''
      ? body.prompt.trim()
      : 'Котра зараз година?';
  const taskId =
    typeof body.taskId === 'string' && body.taskId.trim() !== ''
      ? body.taskId.trim().slice(0, 64)
      : `web-${Date.now()}`;

  const agent = new ToolLoopAgent({
    model: google(CATALOG['gemini-3.5-flash-lite'].id),
    instructions: 'Для поточного часу використовуй інструмент getTime.',
    tools: {
      getTime: tool({
        description: 'Поточний час сервера (ISO 8601)',
        inputSchema: z.object({}),
        execute: async () => ({ now: new Date().toISOString() }),
      }),
    },
    stopWhen: isStepCount(3),
    telemetry: {
      isEnabled: true,
      functionId: `task-${taskId}`,
      recordInputs: false,
      recordOutputs: false,
    },
  });

  try {
    const out = await withTaskSpan(taskId, async (traceId) => {
      const result = await agent.generate({ prompt });
      await recordUsage(result.totalUsage);
      return { text: result.text, usage: result.totalUsage, trace_id: traceId };
    });
    return json(out, 200);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      500,
    );
  }
}
