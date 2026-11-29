import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  recall,
  reject,
  remember,
  resolveSafePath,
  type Entry,
} from './store';
import { createProposeMemoryTool } from './tool';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lab4-mem-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const VALID_ENTRY: Entry = {
  at: '2026-11-30T00:00:00.000Z',
  kind: 'constraint',
  text: 'Use npx eslint ./src on Windows because package.json lint script uses ./ prefix.',
  sha: '244d65a',
  repo: 'fork',
  paths: [],
  source: 'lab4-step01',
};

describe('harness memory store, deterministic rejects, staleness, and path safety', () => {
  it('rejects text with >2 newlines, long token-like literals, and key=value secrets', () => {
    expect(reject({ ...VALID_ENTRY, text: 'line1\nline2\nline3\nline4' })).toContain('файл');
    expect(
      reject({ ...VALID_ENTRY, text: 'Token is AIzaSyD1234567890abcdefghijklmnopqr' }),
    ).toContain('ключ');
    expect(
      reject({ ...VALID_ENTRY, text: 'api_key=mysecret12345' }),
    ).toContain('секрет');
    expect(reject(VALID_ENTRY)).toBeNull();
  });

  it('remember writes valid entry and logs rejected entries without writing to store', () => {
    const dir = makeTempDir();
    const storeFile = join(dir, 'store.jsonl');
    const rejectLog = join(dir, 'rejects.jsonl');

    remember(VALID_ENTRY, { file: storeFile, rejectLog });
    expect(() =>
      remember(
        { ...VALID_ENTRY, text: 'Secret token=supersecretvalue99' },
        { file: storeFile, rejectLog },
      ),
    ).toThrow(/запис відхилено/);

    const storeLines = readFileSync(storeFile, 'utf8').trim().split('\n');
    const rejectLines = readFileSync(rejectLog, 'utf8').trim().split('\n');
    expect(storeLines).toHaveLength(1);
    expect(rejectLines).toHaveLength(1);
  });

  it('recall enforces both entry count and byte limits and reports cutBytes', () => {
    const dir = makeTempDir();
    const storeFile = join(dir, 'store.jsonl');
    for (let i = 1; i <= 5; i++) {
      remember(
        {
          ...VALID_ENTRY,
          at: `2026-11-30T00:00:0${i}.000Z`,
          text: `Decision number ${i} with enough padding text to measure byte truncation cleanly.`,
        },
        { file: storeFile, rejectLog: null },
      );
    }

    const rCount = recall({ file: storeFile, maxEntries: 2, maxBytes: 10_000 });
    expect(rCount.used).toBe(2);
    expect(rCount.total).toBe(5);
    expect(rCount.cutBytes).toBeGreaterThan(0);

    const rBytes = recall({ file: storeFile, maxEntries: 20, maxBytes: 180 });
    expect(rBytes.used).toBeLessThan(3);
    expect(rBytes.cutBytes).toBeGreaterThan(0);
  });

  it('fails closed (marks stale) when commit sha is unknown in git', () => {
    const dir = makeTempDir();
    const storeFile = join(dir, 'store.jsonl');
    remember(
      {
        ...VALID_ENTRY,
        sha: '0000000',
        repo: 'course',
        paths: ['package.json'],
      },
      { file: storeFile, rejectLog: null },
    );

    const r = recall({ file: storeFile, courseDir: '.' });
    expect(r.total).toBe(1);
    expect(r.staleDropped).toBe(1);
    expect(r.used).toBe(0);
  });

  it('resolveSafePath blocks ../, encoded %2e%2e%2f, and paths outside root', () => {
    const dir = makeTempDir();
    expect(() => resolveSafePath(dir, '../secrets.env')).toThrow(/обходу шляху/);
    expect(() => resolveSafePath(dir, '%2e%2e%2fsecrets.env')).toThrow(/обходу шляху/);
    expect(resolveSafePath(dir, 'sub/file.ts')).toContain('sub');
  });

  it('proposeMemoryTool validates input and delegates to remember()', async () => {
    const dir = makeTempDir();
    const storeFile = join(dir, 'store.jsonl');
    const memTool = createProposeMemoryTool({ file: storeFile, rejectLog: null });
    const exec = memTool.execute;
    if (!exec) throw new Error('execute missing');

    const okRes = await exec(
      {
        kind: 'decision',
        text: 'Use Object.prototype.hasOwnProperty.call in nicknames lookup.',
        sha: '2ff5e0b',
        repo: 'fork',
        paths: [],
        source: 'lab4-step02',
      },
      ({ toolCallId: 't1', messages: [], context: {} } as unknown as Parameters<typeof exec>[1]),
    );
    expect(okRes).toEqual({ ok: true });

    const badRes = await exec(
      {
        kind: 'outcome',
        text: 'password=verysecretpassword123',
        sha: '2ff5e0b',
        repo: 'fork',
        paths: [],
        source: 'lab4-step02',
      },
      ({ toolCallId: 't2', messages: [], context: {} } as unknown as Parameters<typeof exec>[1]),
    );
    expect(badRes).toMatchObject({ ok: false });
  });
});
