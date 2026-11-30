import { generateText } from 'ai';
import { google } from '@ai-sdk/google';
import { readFile } from 'node:fs/promises';
import { CATALOG } from '../models';
import { validateFileMeta } from './limits';

export const MULTIMODAL_MODEL_ID = CATALOG['gemini-3.5-flash-lite'].id;

export const FILE_PROMPT_INSTRUCTION =
  'Якщо відповіді у файлі немає або файл нечитабельний — відповідай дослівно «не знаю» і нічого не вгадуй. Для PDF обовʼязково вкажи номер сторінки (наприклад: сторінка 3).';

export type AskUsage = {
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly totalTokens: number | undefined;
};

export type AskResult =
  | { readonly ok: false; readonly reason: 'mediaType' | 'size'; readonly detail: string }
  | { readonly ok: true; readonly text: string; readonly usage: AskUsage; readonly modelId: string };

/** Виклик того самого промпту БЕЗ файлу — текстова база для порівняння прогнозу токенів. */
export async function measureTextBaseline(question: string): Promise<AskUsage> {
  const r = await generateText({
    model: google.languageModel(MULTIMODAL_MODEL_ID),
    maxRetries: 0,
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: `${question}\n${FILE_PROMPT_INSTRUCTION}` }],
      },
    ],
    telemetry: {
      isEnabled: true,
      functionId: 'multimodal/text-baseline',
      recordInputs: false,
      recordOutputs: false,
    },
  });
  return {
    inputTokens: r.totalUsage?.inputTokens,
    outputTokens: r.totalUsage?.outputTokens,
    totalTokens: r.totalUsage?.totalTokens,
  };
}

export async function askAboutBytes(args: {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly question: string;
  readonly filename?: string;
}): Promise<AskResult> {
  const check = validateFileMeta(args.mediaType, args.bytes.byteLength);
  if (!check.ok) return check;

  const filePart = {
    type: 'file' as const,
    mediaType: args.mediaType,
    ...(args.filename !== undefined ? { filename: args.filename } : {}),
    data: { type: 'data' as const, data: args.bytes },
  };

  const r = await generateText({
    model: google.languageModel(MULTIMODAL_MODEL_ID),
    maxRetries: 0,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: `${args.question}\n${FILE_PROMPT_INSTRUCTION}` },
          filePart,
        ],
      },
    ],
    telemetry: {
      isEnabled: true,
      functionId: `multimodal/${args.mediaType}`,
      recordInputs: false,
      recordOutputs: false,
    },
  });

  return {
    ok: true,
    text: r.text,
    modelId: MULTIMODAL_MODEL_ID,
    usage: {
      inputTokens: r.totalUsage?.inputTokens,
      outputTokens: r.totalUsage?.outputTokens,
      totalTokens: r.totalUsage?.totalTokens,
    },
  };
}

export async function askAboutFile(args: {
  readonly path: string;
  readonly mediaType: string;
  readonly question: string;
}): Promise<AskResult> {
  const bytes = await readFile(args.path);
  return askAboutBytes({
    bytes,
    mediaType: args.mediaType,
    question: args.question,
    filename: args.path,
  });
}
