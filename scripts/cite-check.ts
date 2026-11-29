import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Cite {
  readonly id?: string | undefined;
  readonly sha: string;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly note?: string | undefined;
}

export function checkCite(c: Cite, forkDir: string): string | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${c.sha}^{commit}`], {
      cwd: forkDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return `коміту ${c.sha} у форку немає`;
  }
  if (c.file === undefined || c.line === undefined) return null;
  try {
    execFileSync(
      'git',
      ['blame', '-L', `${c.line},${c.line}`, c.sha, '--', c.file],
      { cwd: forkDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch {
    return `${c.file}:${c.line} на ${c.sha} не існує`;
  }
  return null;
}

export function verifyCitesFile(
  citesPath: string,
  forkDir: string,
): { total: number; bad: Array<{ c: Cite; why: string }> } {
  const cites = JSON.parse(readFileSync(citesPath, 'utf8')) as Cite[];
  const bad = cites
    .map((c) => ({ c, why: checkCite(c, forkDir) }))
    .filter((r): r is { c: Cite; why: string } => r.why !== null);
  return { total: cites.length, bad };
}

const isCli =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isCli) {
  const citesPath = process.argv[2] ?? 'docs/lab4/research-cites.json';
  const forkDir =
    process.argv[3] ?? process.env.FORK_DIR ?? '../lab4-fork-node-cron';
  const res = verifyCitesFile(citesPath, forkDir);
  for (const r of res.bad) {
    console.error(`${JSON.stringify(r.c)} — ${r.why}`);
  }
  console.log(`цитат: ${res.total}, не підтверджено: ${res.bad.length}`);
  if (res.bad.length > 0) process.exit(1);
}
