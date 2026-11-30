/** Білий список MIME-типів, які підтримує Gemini і приймає наш застосунок. */
export const ALLOWED_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
] as const;

export const ALLOWED = new Set<string>(ALLOWED_MEDIA_TYPES);

/**
 * Ліміт сирого файлу (3 MB) і закодованого base64 (4.2 MB):
 * свідомо нижчий за межу тіла функції Vercel Hobby (4.5 MB -> 413 FUNCTION_PAYLOAD_TOO_LARGE),
 * оскільки base64 роздуває обсяг приблизно на третину.
 */
export const MAX_BYTES = 3_000_000;
export const MAX_ENCODED_BYTES = 4_200_000;

export type FileValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'mediaType' | 'size'; readonly detail: string };

export function estimateBase64Bytes(rawBytes: number): number {
  return Math.ceil(rawBytes / 3) * 4;
}

export function validateFileMeta(
  mediaType: string,
  rawByteLength: number,
): FileValidationResult {
  if (!ALLOWED.has(mediaType)) {
    return {
      ok: false,
      reason: 'mediaType',
      detail: `Непідтримуваний медіатип "${mediaType}". Дозволені: ${ALLOWED_MEDIA_TYPES.join(', ')}`,
    };
  }
  const encodedBytes = estimateBase64Bytes(rawByteLength);
  if (rawByteLength > MAX_BYTES || encodedBytes > MAX_ENCODED_BYTES) {
    return {
      ok: false,
      reason: 'size',
      detail: `Файл завеликий: ${rawByteLength} B (~${encodedBytes} B у base64), ліміт клієнта ${MAX_BYTES} B (межа функції Hobby 4.5 MB -> 413). Стисніть файл або передайте через Gemini Files API.`,
    };
  }
  return { ok: true };
}
