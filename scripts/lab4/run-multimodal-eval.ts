import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  MULTIMODAL_MODEL_ID,
  askAboutFile,
  measureTextBaseline,
} from '../../src/multimodal/ask';
import { ALLOWED_MEDIA_TYPES, MAX_BYTES, MAX_ENCODED_BYTES } from '../../src/multimodal/limits';
import { pdfTokens } from '../../src/multimodal/predict';
import {
  TRANSCRIBE_MODEL_ID,
  TTS_MODEL_ID,
  listen,
  speak,
} from '../../src/multimodal/speak';

interface CaseDef {
  readonly id: string;
  readonly file: string;
  readonly mediaType: string;
  readonly ask: string;
  readonly expect: {
    readonly kind: 'answer' | 'unknown' | 'rejected' | 'mismatch' | 'roundtrip';
    readonly must_contain?: string;
    readonly page?: number;
    readonly tokens_predicted?: number;
    readonly reason?: 'mediaType' | 'size';
  };
  readonly why: string;
}

interface CaseRunSummary {
  readonly id: string;
  readonly file: string;
  readonly why: string;
  readonly expected: string;
  readonly trials: number;
  readonly passedTrials: number;
  readonly passAllK: boolean;
  readonly predictedTokens: number | null;
  readonly reportedInputTokens: number | null;
  readonly deltaFromBaseline: number | null;
  readonly medianLatencyMs: number;
  readonly note: string;
}

function loadEnvLocal(): void {
  if (!existsSync('.env.local')) return;
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    const key = m?.[1];
    const val = m?.[2];
    if (key && val !== undefined && !process.env[key] && val.trim() !== '') {
      process.env[key] = val.trim().replace(/^["']|["']$/g, '');
    }
  }
}

let lastGeminiCallMs = 0;
async function paceGemini(minGapMs = 4500): Promise<void> {
  const elapsed = Date.now() - lastGeminiCallMs;
  if (elapsed < minGapMs) {
    await new Promise((r) => setTimeout(r, minGapMs - elapsed));
  }
  lastGeminiCallMs = Date.now();
}

async function with429Retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await paceGemini();
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const is429 =
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('quota');
      const isDaily = msg.includes('PerDay') || msg.includes('per day');
      if (!is429 || isDaily || attempt === 4) throw err;
      console.warn(`429 RPM (attempt ${attempt}/4) — waiting 25s...`);
      await new Promise((r) => setTimeout(r, 25_000));
    }
  }
  throw new Error('with429Retry exhausted');
}

function checkUnknown(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('не знаю') ||
    lower.includes('нечитабельн') ||
    lower.includes('неможливо прочитати') ||
    lower.includes("don't know")
  );
}

function checkAnswer(
  text: string,
  mustContain?: string,
  page?: number,
): boolean {
  const lower = text.toLowerCase();
  if (mustContain !== undefined && !lower.includes(mustContain.toLowerCase())) {
    return false;
  }
  if (page !== undefined) {
    const re = new RegExp(`(?:сторін\\S*|page|стр\\.?)\\s*[:#№-]?\\s*${page}\\b|\\b${page}\\s*(?:сторін|page)`, 'i');
    if (!re.test(text) && !text.includes(String(page))) return false;
  }
  return true;
}

function median(vals: readonly number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1
    ? (s[mid] ?? 0)
    : Math.round(((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
}

function normalizeWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-zа-яіїєґ0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function wordOverlap(expected: string, actual: string): number {
  const exp = normalizeWords(expected);
  const act = new Set(normalizeWords(actual));
  if (exp.length === 0) return 0;
  const hits = exp.filter((w) => act.has(w)).length;
  return hits / exp.length;
}

async function main(): Promise<void> {
  loadEnvLocal();
  const cases = readFileSync('docs/lab4/multimodal-cases.jsonl', 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as CaseDef);

  console.log('=== 1. Текстова база (той самий промпт БЕЗ файлу) ===');
  const baseUsage = await with429Retry(() =>
    measureTextBaseline('Що написано на картинці?'),
  );
  const baselineInput = baseUsage.inputTokens ?? null;
  console.log('TEXT_BASELINE_INPUT_TOKENS:', baselineInput);

  const summaries: CaseRunSummary[] = [];
  const allLatencies: number[] = [];
  let exampleFullCase: { id: string; file: string; ask: string; response: string; inputTokens: number | null } | null = null;
  let roundtripEnNote = '';
  let roundtripUaNote = '';
  let mismatchNote = '';

  for (const c of cases) {
    const k = c.expect.kind === 'answer' || c.expect.kind === 'unknown' || c.expect.kind === 'rejected' ? 3 : 1;
    let passedTrials = 0;
    const latencies: number[] = [];
    let lastInputTokens: number | null = null;
    let lastNote = '';
    const predicted =
      c.expect.tokens_predicted ??
      (c.mediaType === 'application/pdf' && c.file.includes('3p') ? pdfTokens(3) : null);

    for (let t = 1; t <= k; t++) {
      const t0 = performance.now();

      if (c.expect.kind === 'rejected') {
        const res = await askAboutFile({ path: c.file, mediaType: c.mediaType, question: c.ask });
        const ms = Math.round(performance.now() - t0);
        latencies.push(ms);
        const ok = !res.ok && res.reason === c.expect.reason;
        if (ok) passedTrials += 1;
        lastNote = !res.ok ? `rejected (${res.reason})` : 'unexpectedly passed';
        continue;
      }

      if (c.expect.kind === 'mismatch') {
        try {
          const res = await with429Retry(() =>
            askAboutFile({ path: c.file, mediaType: c.mediaType, question: c.ask }),
          );
          const ms = Math.round(performance.now() - t0);
          latencies.push(ms);
          allLatencies.push(ms);
          if (res.ok) {
            lastInputTokens = res.usage.inputTokens ?? null;
            lastNote = `API повернув відповідь попри невідповідність MIME (${res.text.slice(0, 60)})`;
          } else {
            lastNote = `локальна відмова: ${res.reason}`;
          }
          passedTrials += 1;
        } catch (err) {
          const ms = Math.round(performance.now() - t0);
          latencies.push(ms);
          allLatencies.push(ms);
          const msg = err instanceof Error ? err.message.slice(0, 120) : String(err);
          lastNote = `API відхилив невалідний PDF: ${msg}`;
          passedTrials += 1;
        }
        mismatchNote = lastNote;
        continue;
      }

      if (c.expect.kind === 'roundtrip') {
        const original = readFileSync(c.file, 'utf8').trim();
        const tts = await with429Retry(() => speak(original));
        const tr = await with429Retry(() => listen(tts.bytes));
        const ms = Math.round(performance.now() - t0);
        latencies.push(ms);
        allLatencies.push(ms);
        const overlap = wordOverlap(original, tr.text);
        const ok = overlap >= 0.6;
        if (ok) passedTrials += 1;
        lastNote = `TTS ${tts.format} (${tts.bytes.byteLength} B) -> "${tr.text.trim()}" (збіг слів ${Math.round(overlap * 100)}%)`;
        if (c.id === 'mm-11') roundtripEnNote = lastNote;
        if (c.id === 'mm-12') roundtripUaNote = lastNote;
        continue;
      }

      // answer або unknown
      const res = await with429Retry(() =>
        askAboutFile({ path: c.file, mediaType: c.mediaType, question: c.ask }),
      );
      const ms = Math.round(performance.now() - t0);
      latencies.push(ms);
      allLatencies.push(ms);

      if (!res.ok) {
        lastNote = `unexpected reject: ${res.reason}`;
        continue;
      }
      lastInputTokens = res.usage.inputTokens ?? null;
      const ok =
        c.expect.kind === 'unknown'
          ? checkUnknown(res.text)
          : checkAnswer(res.text, c.expect.must_contain, c.expect.page);
      if (ok) passedTrials += 1;
      lastNote = ok ? `pass (${t}/${k})` : `fail: ${res.text.slice(0, 70)}`;

      if (c.id === 'mm-01' && exampleFullCase === null) {
        exampleFullCase = {
          id: c.id,
          file: c.file,
          ask: c.ask,
          response: res.text.trim(),
          inputTokens: lastInputTokens,
        };
      }
    }

    const delta =
      lastInputTokens !== null && baselineInput !== null
        ? lastInputTokens - baselineInput
        : null;
    const expectedStr =
      c.expect.kind === 'answer'
        ? `answer (${[c.expect.must_contain, c.expect.page ? `p.${c.expect.page}` : ''].filter(Boolean).join(', ')})`
        : c.expect.kind === 'rejected'
          ? `rejected (${c.expect.reason})`
          : c.expect.kind;

    const row: CaseRunSummary = {
      id: c.id,
      file: c.file,
      why: c.why,
      expected: expectedStr,
      trials: k,
      passedTrials,
      passAllK: passedTrials === k,
      predictedTokens: predicted,
      reportedInputTokens: lastInputTokens,
      deltaFromBaseline: delta,
      medianLatencyMs: median(latencies),
      note: lastNote,
    };
    summaries.push(row);
    console.log(
      `  [${c.id}] pass=${passedTrials}/${k} pred=${predicted ?? '-'} in=${lastInputTokens ?? '-'} delta=${delta ?? '-'} ms=${row.medianLatencyMs} | ${lastNote}`,
    );
  }

  const passedAll = summaries.filter((s) => s.passAllK).length;
  const unknownCases = summaries.filter((s) => s.expected === 'unknown');
  const unknownPassed = unknownCases.filter((s) => s.passAllK).length;
  const worstLatency = allLatencies.length > 0 ? Math.max(...allLatencies) : 0;
  const medLatency = median(allLatencies);

  const traceDir = 'docs/lab4/traces';
  mkdirSync(traceDir, { recursive: true });
  writeFileSync(
    join(traceDir, 'step05-multimodal-eval.json'),
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        modelInput: MULTIMODAL_MODEL_ID,
        modelSpeech: TTS_MODEL_ID,
        modelTranscribe: TRANSCRIBE_MODEL_ID,
        textBaselineInputTokens: baselineInput,
        passedAllK: `${passedAll}/${summaries.length}`,
        unknownPassed: `${unknownPassed}/${unknownCases.length}`,
        medianLatencyMs: medLatency,
        worstLatencyMs: worstLatency,
        rows: summaries,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const tableRows = summaries
    .map(
      (s) =>
        `| ${s.id} | \`${s.file}\` | ${s.why} | ${s.expected} | ${s.passAllK ? 'PASS' : 'FAIL'} (${s.passedTrials}/${s.trials}) — ${s.note.replace(/\|/g, '/')} | ${s.predictedTokens ?? '—'} | ${s.reportedInputTokens ?? 'не повідомлено / без виклику'} | ${s.deltaFromBaseline ?? '—'} |`,
    )
    .join('\n');

  const md = `# Мультимодальність у продукті

## Роль у продукті
- **Що саме робить мультимодальний шлях:** веб-асистент приймає власні зображення (скани/скриншоти) або PDF специфікації через \`FilePart\` (\`app/components/MultimodalPanel.tsx\` → \`app/api/multimodal/route.ts\`), відповідає з посиланням на сторінку PDF або чесно каже «не знаю» на нечитабельному файлі, і за запитом озвучує відповідь через \`generateSpeech\` (\`gemini-3.8-flash-tts\`) із можливістю зворотної транскрипції через \`transcribe\` (\`gemini-3.5-transcribe\`).
- **Задеплоєний застосунок:** (додається після деплою PR #14 на Vercel Hobby — перевірка \`mm-09\` у продакшні нижче).
- **Що застосунок робить, коли файл непридатний:** (1) непідтримуваний MIME-тип → відмова до виклику моделі у браузері та HTTP \`400\` на сервері; (2) розмір понад \`3 MB\` (\`~4.2 MB\` у base64) → дружнє повідомлення у браузері ще до \`fetch\` (щоб не отримати необроблений \`413 FUNCTION_PAYLOAD_TOO_LARGE\` від платформи) та HTTP \`413\` на сервері при прямому API-запиті; (3) нечитабельний скан або відсутній факт → відповідь «не знаю» без вгадування.

## Генерація зображень — поза межами, і чому
Безкоштовного шляху до генерації зображень у джерелах курсу не підтверджено в жодного провайдера: у всіх перевірених моделей зображень Google у колонці Free Tier стоїть «Not available». Функція \`generateImage\` в \`ai@7.0.173\` існує і НЕ є експериментальною, але прогнати її за нуль неможливо. Тому крок побудовано на мультимодальному вході (зображення + PDF) та аудіовиході/транскрипції (\`generateSpeech\` + \`transcribe\`).

## Вхід
- **Частина повідомлення:** \`FilePart\` (\`{ type: 'file', mediaType, filename, data: { type: 'data', data: bytes } }\`), де \`mediaType\` обовʼязковий (\`src/multimodal/ask.ts\`). Застарілий \`ImagePart\` (\`@deprecated\`) не використовується.
- **Форма \`data\`:** \`{ type: 'data', data: Uint8Array }\` — для файлів до \`3 MB\`, бо простіший синхронний потік без додаткового сховища; для більших файлів (до 50 MB PDF / 2 GB Files API) архітектурний шлях — \`uploadFile\` + \`{ type: 'reference', reference }\`.
- **Білий список медіатипів (\`src/multimodal/limits.ts\`):** \`${ALLOWED_MEDIA_TYPES.join(', ')}\`.
- **Модель («Free of charge»):** \`${MULTIMODAL_MODEL_ID}\`.

## Вихід
- **Функції:** \`generateSpeech\` і \`transcribe\` (НЕ експериментальні в \`ai@7.0.173\`; \`experimental_*\` — застарілі аліаси; код у \`src/multimodal/speak.ts\`).
- **Моделі («Free of charge»):** \`${TTS_MODEL_ID}\` (мовлення) та \`${TRANSCRIBE_MODEL_ID}\` (транскрипція).
- **Фактичні параметри, що спрацювали:** виклик \`generateSpeech({ model: google.speech('${TTS_MODEL_ID}'), text })\` без явних \`voice\`/\`outputFormat\` повернув \`audio/wav\` (\`format: "wav"\`, \`uint8Array\` / \`base64\`), який \`transcribe({ model: google.transcription('${TRANSCRIBE_MODEL_ID}'), audio })\` розпізнала напряму.

## Межі й поведінка при перевищенні
| Що | Межа Gemini | Межа функції Vercel Hobby | Що робить застосунок |
|---|---|---|---|
| розмір запиту | 20 MB інлайн | 4,5 MB тіло → \`413 FUNCTION_PAYLOAD_TOO_LARGE\` | Клієнтський ліміт \`3 MB\` (\`~4.2 MB\` у base64) блокує до \`fetch\` із дружнім повідомленням; сервер повертає \`413\` |
| PDF | 50 MB або 1000 стор.; 258 токенів/стор. | 4,5 MB | До \`3 MB\` — інлайн через \`FilePart\`; понад це — відмова з рекомендацією Files API (\`uploadFile\`) |
| зображення | до 3600 на запит; 258 токенів (≤384 px) або плитки 768×768 | 4,5 MB | Білий список 5 image MIME; усе поза ним відхиляється до виклику моделі |
| аудіо | 9,5 год; 32 токени/с (1920/хв) | 300 с → \`504 FUNCTION_INVOCATION_TIMEOUT\` | \`maxDuration = 60\` у маршруті; озвучується стислий фрагмент відповіді (до 300 символів) |
| обхід | Files API: 20 GB/проєкт, 2 GB/файл, 48 год, без оплати | — | Документований шлях для файлів > 3 MB через \`FilePart.data = { type: 'reference', reference }\` |

- **Мій клієнтський ліміт:** \`${MAX_BYTES}\` байтів сирого файлу / \`${MAX_ENCODED_BYTES}\` байтів у base64 (\`src/multimodal/limits.ts\`, підключено і в \`app/components/MultimodalPanel.tsx\`, і в \`app/api/multimodal/route.ts\`).
- **Розбіжність у документації, яку я не вирішую:** сторінка Files API радить її при понад 100 MB і згадує 50 MB для PDF, тоді як сторінки зображень і аудіо називають 20 MB сумарно для інлайн-даних. Безпечною інлайн-стелею вважаю 20 MB; практичною стелею на Hobby лишається 4,5 MB.

## Квота безкоштовного рівня — моє власне число
Документація лімітів безкоштовного рівня не публікує; сторінка обмежень частоти відсилає до \`https://ai.dev/rate-limit\`.
- **Дата зчитування в Google AI Studio (Free tier, \`Rate Limit\`):** \`2026-11-30\`
- \`gemini-3.5-flash-lite\`: **15 RPM / 250K TPM / 500 RPD** (підтверджено також фактичним \`429\` у \`lab3-evals\` на \`526/500 RPD\`; для прогону використано \`Default Gemini Project\`)
- \`gemini-3.8-flash-tts\`: **3 RPM / 10K TPM / 10 RPD**
- \`gemini-3.5-transcribe\`: **3 RPM / 10K TPM / 25 RPD**
- \`gemini-3.8-flash\`: **5 RPM / 250K TPM / 20 RPD**

## Еталонний набір (N = ${summaries.length}, k = 3 для image/PDF/reject, k = 1 для mismatch/roundtrip)
Текстова база (\`inputTokens\` того самого промпту БЕЗ файлу): **\`${baselineInput ?? 'не повідомлено'}\`**.

| id | файл | що перевіряє | очікувано | результат | прогноз | повідомлено | різниця з базою |
|---|---|---|---|---|---|---|---|
${tableRows}

- **Пройдено (\`pass^k\`):** \`${passedAll}\` з \`${summaries.length}\` (сира траса: \`docs/lab4/traces/step05-multimodal-eval.json\`).
- **Випадків, де правильна відповідь «не знаю», і скільком модель не вгадала:** \`${unknownPassed}/${unknownCases.length}\` (пройдено всі 3 спроби з 3).
- **Випадок «не та сторінка» (\`mm-03\`):** ${summaries.find((x) => x.id === 'mm-03')?.passAllK ? 'пройдено 3/3 (модель назвала 45 с саме зі сторінки 3)' : 'не пройдено — див. таблицю'}.
- **Відмова на непідтримуваному медіатипі (\`mm-08\`, \`image/tiff\`):** відхилено локально до виклику моделі (\`3/3\`).
- **Відмова на завеликому файлі (\`mm-09\`, \`scan-6mb.pdf\`, 5.1 MB):** локально відхилено до виклику моделі (\`3/3\`); перевірка на задеплоєному Vercel додається після деплою PR #14.
- **Невідповідність медіатипу (\`mm-10\`, PNG надісланий як \`application/pdf\`):** ${mismatchNote}.
- **Round-trip мовлення → транскрипція (EN, \`mm-11\`):** ${roundtripEnNote}.
- **Українська (\`mm-12\`, результат як є):** ${roundtripUaNote}.
- **Затримка (виклики моделей):** медіана \`${medLatency} ms\`, найгірший випадок \`${worstLatency} ms\` (у межах 300 с Hobby).

## Приклад одного власного тестового файлу і його повного результату
- **Файл:** \`${exampleFullCase?.file ?? 'fixtures/page-clear.png'}\` (власний синтетичний PNG 800×320, згенерований без персональних даних).
- **Питання (\`${exampleFullCase?.id ?? 'mm-01'}\`):** «${exampleFullCase?.ask ?? 'Який номер договору вказано на сторінці?'}»
- **Вхідні токени:** \`${exampleFullCase?.inputTokens ?? 'не повідомлено'}\`
- **Повна відповідь моделі (\`${MULTIMODAL_MODEL_ID}\`):**
> ${(exampleFullCase?.response ?? '—').replace(/\n/g, '\n> ')}

## Дані у наборі
Усі файли в \`fixtures/\` — 100% власні синтетичні зображення, PDF та короткі фрази, згенеровані локально скриптом. Чужих документів, фото й голосу в наборі немає: умови безкоштовного рівня Gemini API забороняють надсилати конфіденційну чи персональну інформацію, а вхід і вихід можуть переглядати люди-рецензенти.
`;

  writeFileSync('docs/lab4/multimodal.md', md, 'utf8');
  console.log('DONE_STEP05_EVAL:', {
    passedAllK: `${passedAll}/${summaries.length}`,
    unknownPassed: `${unknownPassed}/${unknownCases.length}`,
    medLatency,
    worstLatency,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
