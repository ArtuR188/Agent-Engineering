import { after } from 'next/server';
import { flushTelemetry } from '../../../src/telemetry/otel';
import { askAboutBytes } from '../../../src/multimodal/ask';
import { validateFileMeta } from '../../../src/multimodal/limits';
import { speak } from '../../../src/multimodal/speak';

export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  after(async () => {
    await flushTelemetry();
  });

  let payload: {
    question?: unknown;
    mediaType?: unknown;
    filename?: unknown;
    dataBase64?: unknown;
    withSpeech?: unknown;
  };
  try {
    payload = (await req.json()) as typeof payload;
  } catch {
    return Response.json({ ok: false, error: 'Некоректний JSON у тілі запиту' }, { status: 400 });
  }

  const question =
    typeof payload.question === 'string' && payload.question.trim() !== ''
      ? payload.question.trim()
      : 'Що зображено або написано в цьому файлі?';
  const mediaType = typeof payload.mediaType === 'string' ? payload.mediaType.trim() : '';
  const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
  const filename = typeof payload.filename === 'string' ? payload.filename : undefined;
  const withSpeech = payload.withSpeech === true;

  if (!mediaType || !dataBase64) {
    return Response.json(
      { ok: false, error: 'Потрібні поля mediaType та dataBase64' },
      { status: 400 },
    );
  }

  const bytes = Buffer.from(dataBase64, 'base64');
  const check = validateFileMeta(mediaType, bytes.byteLength);
  if (!check.ok) {
    const status = check.reason === 'size' ? 413 : 400;
    return Response.json(check, { status });
  }

  try {
    const result = await askAboutBytes({
      bytes,
      mediaType,
      question,
      ...(filename !== undefined ? { filename } : {}),
    });
    if (!result.ok) {
      return Response.json(result, { status: result.reason === 'size' ? 413 : 400 });
    }

    let audioBase64: string | undefined;
    let audioMediaType: string | undefined;
    if (withSpeech) {
      const tts = await speak(result.text.slice(0, 300));
      audioBase64 = tts.base64;
      audioMediaType = tts.mediaType;
    }

    return Response.json({
      ok: true,
      text: result.text,
      modelId: result.modelId,
      usage: result.usage,
      ...(audioBase64 !== undefined ? { audioBase64, audioMediaType } : {}),
    });
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
