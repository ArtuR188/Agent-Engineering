/** PDF: кожна сторінка документа оцінюється в 258 токенів. */
export const pdfTokens = (pages: number): number => Math.max(0, pages) * 258;

/**
 * Зображення: 258 токенів, якщо ОБИДВІ сторони <= 384 px;
 * інакше зображення ріжеться на плитки 768x768 по 258 токенів на плитку.
 */
export function imageTokens(width: number, height: number): number {
  if (width <= 384 && height <= 384) return 258;
  const tiles = Math.ceil(width / 768) * Math.ceil(height / 768);
  return tiles * 258;
}

/** Аудіо: 32 токени за секунду (1 хвилина = 1920 токенів). */
export const audioTokens = (seconds: number): number => Math.ceil(Math.max(0, seconds)) * 32;
