import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildPdf(pages: readonly string[], padCommentBytes = 0): Buffer {
  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica Font
  const pageObjNums: number[] = [];
  let nextObj = 4;

  const pageBodies: Array<{ pageNum: number; contentNum: number; stream: string }> = [];
  for (const text of pages) {
    const pageNum = nextObj++;
    const contentNum = nextObj++;
    pageObjNums.push(pageNum);
    const lines = text.split('\n');
    const cmds = ['BT', '/F1 16 Tf', '50 740 Td', '24 TL'];
    for (const ln of lines) {
      cmds.push(`(${escapePdfText(ln)}) Tj T*`);
    }
    cmds.push('ET');
    pageBodies.push({ pageNum, contentNum, stream: cmds.join('\n') });
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj\n`,
  );
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  for (const p of pageBodies) {
    objects.push(
      `${p.pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${p.contentNum} 0 R >>\nendobj\n`,
    );
    const len = Buffer.byteLength(p.stream, 'ascii');
    objects.push(
      `${p.contentNum} 0 obj\n<< /Length ${len} >>\nstream\n${p.stream}\nendstream\nendobj\n`,
    );
  }

  const chunks: Buffer[] = [];
  let offset = 0;
  const pushStr = (s: string) => {
    const b = Buffer.from(s, 'ascii');
    chunks.push(b);
    offset += b.byteLength;
  };

  pushStr('%PDF-1.4\n');
  if (padCommentBytes > 0) {
    const line = '%' + '0'.repeat(98) + '\n';
    const repeats = Math.ceil(padCommentBytes / line.length);
    pushStr(line.repeat(repeats));
  }

  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(offset);
    pushStr(obj);
  }

  const xrefOffset = offset;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return Buffer.concat(chunks);
}

mkdirSync('fixtures', { recursive: true });
const spec3p = buildPdf([
  'SPECIFICATION PAGE 1\nRequired Node version: Node 22.12.0 or higher.\nLicense: MIT.',
  'SPECIFICATION PAGE 2\nArchitecture: read-only parallel branches over fork root.\nWrite lane: single synthesizer after verifier.',
  'SPECIFICATION PAGE 3\nRuntime Limits:\nDefault request timeout: 45 seconds.\nRetry policy: exponential backoff.',
]);
writeFileSync(join('fixtures', 'spec-3p.pdf'), spec3p);

// 5.1 MB PDF (> 4.5 MB Vercel Hobby limit і > 3 MB клієнтський ліміт)
const big6mb = buildPdf(['LARGE PDF FIXTURE\nSection 2: oversized payload test.'], 5_100_000);
writeFileSync(join('fixtures', 'scan-6mb.pdf'), big6mb);
console.log('PDF_FIXTURES_CREATED:', { spec3p: spec3p.byteLength, scan6mb: big6mb.byteLength });
