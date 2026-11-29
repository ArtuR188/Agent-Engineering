import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, sep } from 'node:path';
import { z } from 'zod';

export const DEFAULT_STORE_FILE = 'docs/lab4/memory/store.jsonl';
export const DEFAULT_REJECT_LOG = 'docs/lab4/traces/memory-rejects.jsonl';
export const MAX_TEXT = 400;
export const MAX_NEWLINES = 2;
export const PROMPT_ENTRIES = 20;
export const PROMPT_BYTES = 6000;

export const entry = z
  .object({
    at: z.string().min(1),
    /** Рішення / обмеження / результат задачі. Більше видів не буває. */
    kind: z.enum(['decision', 'constraint', 'outcome']),
    text: z.string().min(1).max(MAX_TEXT),
    /** Коміт, на момент якого твердження було правдою (зазвичай HEAD при записі). */
    sha: z.string().min(7),
    /** У якому репозиторії живуть paths: без цього git перевіряє не той репо. */
    repo: z.enum(['course', 'fork']),
    /** Файли, яких твердження стосується; порожній масив — глобальне твердження. */
    paths: z.array(z.string()).max(8),
    /** Звідки взято: вимір, прогін, permalink. Саме тут живуть посилання й хеші. */
    source: z.string().min(1),
  })
  .strict();

export type Entry = z.infer<typeof entry>;

export interface StoreOptions {
  readonly file?: string;
  readonly rejectLog?: string | null;
  readonly forkDir?: string;
  readonly courseDir?: string;
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

/**
 * Перевірка канонічності шляху (захист від path traversal: ../, ..\, %2e%2e%2f, symlinks).
 * OWASP LLM03: жодне читання чи запис не виходить за межі дозволеного кореня.
 */
export function resolveSafePath(rootDir: string, candidatePath: string): string {
  const decoded = decodeURIComponent(candidatePath);
  if (
    candidatePath.includes('..') ||
    decoded.includes('..') ||
    /%2e/i.test(candidatePath)
  ) {
    throw new Error(`Відхилено спробу обходу шляху: ${candidatePath}`);
  }
  const canonicalRoot = existsSync(rootDir) ? realpathSync(rootDir) : resolve(rootDir);
  const target = resolve(canonicalRoot, candidatePath);
  const canonicalTarget = existsSync(target) ? realpathSync(target) : target;
  if (
    canonicalTarget !== canonicalRoot &&
    !canonicalTarget.startsWith(canonicalRoot + sep)
  ) {
    throw new Error(`Шлях поза дозволеним коренем: ${candidatePath}`);
  }
  return canonicalTarget;
}

/**
 * Детерміновані відмови. Перевіряється ЛИШЕ поле text: посилання й хеші живуть
 * у source та sha. Повертає причину або null, якщо запис прийнятний.
 */
export function reject(e: Entry): string | null {
  if ((e.text.match(/\n/g)?.length ?? 0) > MAX_NEWLINES) {
    return 'схоже на цілий файл (перевищено ліміт переводів рядка)';
  }
  if (/```[\s\S]{120,}```/.test(e.text)) {
    return 'схоже на великий фрагмент коду';
  }
  if (/[A-Za-z0-9_\-]{32,}/.test(e.text) || /[A-Za-z0-9+/]{24,}={1,2}/.test(e.text)) {
    return 'схоже на ключ, токен або base64-секрет';
  }
  if (
    /\b(api[_-]?key|token|secret|password|authorization)\b/i.test(e.text) &&
    /[=:]\s*\S{8,}/.test(e.text)
  ) {
    return 'схоже на секрет у форматі ключ=значення';
  }
  return null;
}

function logReject(
  rejectLog: string | null,
  reason: string,
  kind: string,
  preview: string,
): void {
  if (rejectLog === null) return;
  mkdirSync(dirname(rejectLog), { recursive: true });
  appendFileSync(
    rejectLog,
    `${JSON.stringify({
      at: new Date().toISOString(),
      kind,
      reason,
      preview: preview.slice(0, 60),
    })}\n`,
    'utf8',
  );
}

/** ЄДИНЕ місце, яке дописує у store. Модель напряму до файлу не дотягується. */
export function remember(e: Entry, opts: StoreOptions = {}): void {
  const parsed = entry.parse(e);
  const why = reject(parsed);
  const rejectLog =
    opts.rejectLog === undefined ? DEFAULT_REJECT_LOG : opts.rejectLog;
  if (why !== null) {
    logReject(rejectLog, why, parsed.kind, parsed.text);
    throw new Error(`запис відхилено: ${why}`);
  }
  const file = opts.file ?? DEFAULT_STORE_FILE;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(parsed)}\n`, 'utf8');
}

/**
 * Чи були коміти ПІСЛЯ sha, що торкалися paths, у репозиторії з поля repo.
 * Падаємо ЗАКРИТО: невідомий коміт або помилка git = «застаріле».
 */
export function isStale(e: Entry, opts: StoreOptions = {}): boolean {
  if (e.paths.length === 0) return false;
  const forkDir = opts.forkDir ?? process.env.FORK_DIR ?? '../lab4-fork-node-cron';
  const courseDir = opts.courseDir ?? '.';
  const cwd = e.repo === 'fork' ? forkDir : courseDir;

  return e.paths.some((p) => {
    try {
      const after = execFileSync(
        'git',
        ['log', '--format=%H', `${e.sha}..HEAD`, '--', p],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      return after.trim() !== '';
    } catch {
      return true;
    }
  });
}

export interface Recall {
  readonly text: string;
  readonly used: number;
  readonly total: number;
  readonly staleDropped: number;
  readonly staleExamples: readonly string[];
  readonly cutBytes: number;
}

/** Читання в промпт: дві межі (K записів, B байтів), застарілі відкидаються. */
export function recall(opts: StoreOptions = {}): Recall {
  const file = opts.file ?? DEFAULT_STORE_FILE;
  if (!existsSync(file)) {
    return { text: '', used: 0, total: 0, staleDropped: 0, staleExamples: [], cutBytes: 0 };
  }
  const all = readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => entry.parse(JSON.parse(l)));

  const fresh: Entry[] = [];
  const staleExamples: string[] = [];
  for (const e of all) {
    if (isStale(e, opts)) {
      staleExamples.push(`[${e.kind}] ${e.text} (${e.repo}@${e.sha.slice(0, 7)})`);
    } else {
      fresh.push(e);
    }
  }
  const staleDropped = all.length - fresh.length;

  const maxEntries = opts.maxEntries ?? PROMPT_ENTRIES;
  const maxBytes = opts.maxBytes ?? PROMPT_BYTES;
  const lines: string[] = [];
  let bytes = 0;
  let cutBytes = 0;

  for (const e of fresh.slice().reverse()) {
    const line = `- [${e.kind}] ${e.text} (${e.repo}@${e.sha.slice(0, 7)}; ${e.source})`;
    const size = Buffer.byteLength(line, 'utf8');
    if (lines.length >= maxEntries || bytes + size > maxBytes) {
      cutBytes += size;
      continue;
    }
    lines.push(line);
    bytes += size;
  }

  return {
    text: lines.join('\n'),
    used: lines.length,
    total: all.length,
    staleDropped,
    staleExamples,
    cutBytes,
  };
}
