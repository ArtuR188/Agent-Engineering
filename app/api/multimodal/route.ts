import { after } from 'next/server';
import { withTaskSpan } from '../../../scripts/harness/with-task-span';
import { checkDailyBudget, recordUsage } from '../../../src/budget';
import { isAgentEnabled } from '../../../src/flags';
import { json } from '../../../src/http';
import { askAboutBytes } from '../../../src/multimodal/ask';
import { validateFileMeta } from '../../../src/multimodal/limits';
import { speak } from '../../../src/multimodal/speak';
import { flushTelemetry } from '../../../src/telemetry';

export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  after(async () => {
    await flushTelemetry();
  });

  if (!(await isAgentEnabled())) {
    return json({ ok: false, error: 'agent_disabled' }, 503);
  }

  const budget = await checkDailyBudget();
  if (!budget.ok) {
    return json(
      {
        ok: false,
        error: 'budget_exhausted',
        reason: budget.reason,
      },
      429,
    );
  }

  let payload: {
    question?: unknown;
    mediaType?: unknown;
    filename?: unknown;
    dataBase64?: unknown;
    withSpeech?: unknown;
    taskId?: unknown;
  };
  try {
    payload = (await req.json()) as typeof payload;
  } catch {
    return json({ ok: false, error: 'Некоректний JSON у тілі запиту' }, 400);
  }

  const question =
    typeof payload.question === 'string' && payload.question.trim() !== ''
      ? payload.question.trim()
      : 'Що зображено або написано в цьому файлі?';
  const mediaType = typeof payload.mediaType === 'string' ? payload.mediaType.trim() : '';
  const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
  const filename = typeof payload.filename === 'string' ? payload.filename : undefined;
  const withSpeech = payload.withSpeech === true;
  const taskId =
    typeof payload.taskId === 'string' && payload.taskId.trim() !== ''
      ? payload.taskId.trim().slice(0, 64)
      : `mm-${Date.now()}`;

  if (!mediaType || !dataBase64) {
    return json({ ok: false, error: 'Потрібні поля mediaType та dataBase64' }, 400);
  }

  const bytes = Buffer.from(dataBase64, 'base64');
  const check = validateFileMeta(mediaType, bytes.byteLength);
  if (!check.ok) {
    return json(check, check.reason === 'size' ? 413 : 400);
  }

  try {
    const out = await withTaskSpan(taskId, async (traceId) => {
      const result = await askAboutBytes({
        bytes,
        mediaType,
        question,
        ...(filename !== undefined ? { filename } : {}),
      });
      if (!result.ok) {
        return { errorResult: result, traceId };
      }
      await recordUsage(result.usage);

      let audioBase64: string | undefined;
      let audioMediaType: string | undefined;
      if (withSpeech) {
        const tts = await speak(result.text.slice(0, 300));
        audioBase64 = tts.base64;
        audioMediaType = tts.mediaType;
      }

      return {
        ok: true as const,
        text: result.text,
        modelId: result.modelId,
        usage: result.usage,
        trace_id: traceId,
        ...(audioBase64 !== undefined ? { audioBase64, audioMediaType } : {}),
      };
    });

    if ('errorResult' in out && out.errorResult) {
      return json(out.errorResult, out.errorResult.reason === 'size' ? 413 : 400);
    }
    return json(out, 200);
  } catch (err) {
    return json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      500,
    );
  }
}
