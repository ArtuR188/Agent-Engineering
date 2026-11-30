import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { summarise, type TaskCost } from './cost';

function fmt(v: number | null): string {
  return v === null ? 'не повідомлено' : String(v);
}

function fmtAgg(total: number, reported: string): string {
  return reported.startsWith('0/') ? `не повідомлено (${reported})` : `${total} (${reported})`;
}

function readRows(filePath: string): TaskCost[] {
  return readFileSync(filePath, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as TaskCost);
}

function formatSummaryTable(dir: string): string {
  const files = readdirSync(dir)
    .filter((f) => f.startsWith('cost-') && f.endsWith('.jsonl'))
    .sort();

  const lines: string[] = [
    '| Конфігурація | Задач | Пройдено | Вхід | Кеш-читання | Кеш-запис | Вихід | Reasoning | Час, с | Підняттів | Токенів на пройдену |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];

  for (const f of files) {
    const rows = readRows(join(dir, f));
    const s = summarise(rows);
    const label = f.replace(/^cost-|\.jsonl$/g, '');
    const pct = s.tasks === 0 ? '0%' : `${Math.round(s.pass_share * 100)}%`;
    lines.push(
      `| ${label} | ${s.tasks} | ${s.passed}/${s.tasks} (${pct}) | ${fmtAgg(s.input_tokens, s.input_reported)} | ${fmtAgg(s.cache_read, s.cache_read_reported)} | ${fmtAgg(s.cache_write, s.cache_write_reported)} | ${fmtAgg(s.output_tokens, s.output_reported)} | ${fmtAgg(s.reasoning_tokens, s.reasoning_reported)} | ${Math.round(s.duration_s)} | ${s.escalations} | ${s.tokens_per_passed ?? 'немає пройдених'} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function formatPerTaskTable(filePath: string): string {
  const rows = readRows(filePath);
  const lines: string[] = [
    '| task_id | модель | кроків | викликів інстр. | повторів | вхід | кеш-читання | кеш-запис | вихід | reasoning | час, с | пройдено |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.task_id} | ${r.model} | ${r.steps} | ${r.tool_calls} | ${r.retries} | ${fmt(r.input_tokens)} | ${fmt(r.cache_read)} | ${fmt(r.cache_write)} | ${fmt(r.output_tokens)} | ${fmt(r.reasoning_tokens)} | ${r.duration_s} | ${r.passed ? 'так' : 'ні'} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

const args = process.argv.slice(2);
const tasksIdx = args.indexOf('--tasks');
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined;

let output: string;
if (tasksIdx >= 0 && args[tasksIdx + 1]) {
  output = formatPerTaskTable(args[tasksIdx + 1]!);
} else {
  const dir = args.find((a) => !a.startsWith('--') && a !== outPath) ?? 'docs/lab4/traces';
  output = formatSummaryTable(dir);
}

if (outPath) {
  writeFileSync(outPath, output, 'utf8');
} else {
  process.stdout.write(output);
}
