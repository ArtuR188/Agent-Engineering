# Лабораторна 4 — пакет доказів

- Автор: Artur Vynokur, CS-41 · дата зрізу: `2026-11-30`
- Курсовий репозиторій: [https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering) · базовий SHA до Кроку 08: `98d8f39943d31ae505d05bd75891637e717a072e` *(фінальний SHA оновлюється після Кроку 08 і передзахисту)*
- Форк чужого проєкту: [https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron) · `main` (Крок 01): `244d65a8b32aba2d19c3a79d9d2a55c1abf646d1` · `lab4/change` (Крок 02): `2ff5e0ba5b16750b8ce20049274ac7e8e3e64846` · `lab4/rollback-drill`: `d60e924b66ae80698f35e5fcae39f4b981d826c8` · ліцензія: [ISC License]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/LICENSE.md)
- Задеплоєний застосунок: https://agent-engineering-kappa.vercel.app (захист Vercel Authentication; Shareable Link: https://agent-engineering-kappa.vercel.app?_vercel_share=d76mOq4Gaszstk7LDkhjyYNYint4ASJH)
- Зелений CI на `98d8f39943d31ae505d05bd75891637e717a072e`: [CI workflow]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/actions/runs/46403598173) · [Verify Gate]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/actions/runs/46403598360)

## 1. Таблиця прийняття

| Критерій | Крок | Доказ (permalink) | Стан |
|---|---|---|---|
| Той самий курсовий репозиторій, теки `lab1`–`lab3` на місці | брама | [lab1]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/tree/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab1), [lab2]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/tree/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab2), [lab3]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/tree/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab3) | OK |
| CI зелений на поданому SHA | брама | [CI на `98d8f39943d31ae505d05bd75891637e717a072e`]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/actions/runs/46403598173) | OK (оновити на фінальний SHA) |
| Обидва репозиторії публічні | брама | [Agent-Engineering]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)), [node-cron fork]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)) | OK |
| Чужий проєкт: не мій код, ліцензія автора на місці | брама | [ISC LICENSE.md]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/LICENSE.md) | OK |
| Харнес прогнався по чужому коду | брама | [step03-benchmark.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step03-benchmark.json), [step04-research-verify.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step04-research-verify.json) | OK |
| Журнал автономності — `≥6` сесій | брама | [autonomy-log.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/autonomy-log.md) (`8` сесій, поступові коміти) | OK |
| Прогони без обходу перевірок дозволів | брама | [opencode-readonly.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/opencode-readonly.json), [opencode-change.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/opencode-change.json), [opencode-multi-reader.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/opencode-multi-reader.json), [opencode-research.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/opencode-research.json) | OK |
| Агент не редагував файли тестів | брама | [фікс `2ff5e0b`]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/2ff5e0ba5b16750b8ce20049274ac7e8e3e64846) (тест [`fdb6efe`]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/fdb6efecdde683d8030860b3270b1c96fa1d2d22) до зміни); `tests_untouched` у [run-queue.ts]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/scripts/harness/run-queue.ts) | OK |
| Секретів і персональних даних немає | брама | [.env.example]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/.env.example), [.gitignore]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/.gitignore), аудит у [hardening.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/hardening.md) | OK |
| Відновлений контекст чужого проєкту | 00 | [context.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/context.md), [коміт аналізу `9cf310f`]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/9cf310f) | OK |
| Характеризаційні тести фіксують поточну поведінку | 01 | [characterization.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/characterization.md), [коміт `244d65a`]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/244d65a8b32aba2d19c3a79d9d2a55c1abf646d1), [Stryker 12/12]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/e8f7e33) | OK |
| Обмежена зміна + виконаний відкат | 02 | [change.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/change.md), [rollback.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/rollback.md), [зміна]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/2ff5e0ba5b16750b8ce20049274ac7e8e3e64846), [відкат]([https://github.com/ArtuR188/node-cron](https://github.com/ArtuR188/node-cron)/commit/d60e924b66ae80698f35e5fcae39f4b981d826c8) | OK |
| Мультиагентність із бюджетом + зупинений прогін | 03 | [multiagent.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/multiagent.md), [step03-multi-stopped.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step03-multi-stopped.json), [budget-stop.jsonl]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/budget-stop.jsonl) | OK |
| Памʼять і процедура дослідження з критерієм зупинки | 04 | [memory.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/memory.md), [store.jsonl]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/memory/store.jsonl), [step04-research-verify.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step04-research-verify.json) | OK |
| Мультимодальний вхід + мовлення або транскрипція | 05 | [multimodal.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/multimodal.md), [multimodal-cases.jsonl]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/multimodal-cases.jsonl), [step05-multimodal-eval.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step05-multimodal-eval.json) | OK |
| Зміцнення деплою + доказ спрацювання ліміту | 06 | [hardening.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/hardening.md), [step06-budget-cap.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step06-budget-cap.json), [step06-kill-switch.json]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/traces/step06-kill-switch.json), [langfuse-prod-trace.jpg]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/langfuse-prod-trace.jpg) | OK |
| Аудит вартості одного прогону + екстраполяція ×10 | 07 | [cost.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/cost.md), [cost-table.md]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/docs/lab4/cost-table.md), [cost.ts]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/scripts/harness/cost.ts), [cost-report.ts]([https://github.com/ArtuR188/Agent-Engineering](https://github.com/ArtuR188/Agent-Engineering)/blob/98d8f39943d31ae505d05bd75891637e717a072e/scripts/harness/cost-report.ts) | OK |
| Взаємна перевірка: обидва боки + підтвердження партнера | 08 | `docs/lab4/repro.md` *(заповнюється після парного прогону на занятті 14)* | очікує Кроку 08 |
| Цей звіт: таблиця, посилання, інструменти, як повторити | 09 | `docs/lab4/README.md` *(фінальні permalink і розділ 6 оновлюються після передзахисту)* | чернетка готова |

## 2. Де що лежить

- **Звіти кроків 00–09:** `docs/lab4/{context,characterization,change,rollback,multiagent,memory,multimodal,hardening,cost,repro,autonomy-log,README}.md`
- **Траси та живі виводи:** `docs/lab4/traces/` (`16` файлів) і знімки продакшну `docs/lab4/{langfuse-prod-trace,waf-rate-limit,deployment-protection}.jpg`
- **Конфігурації дозволів:** `docs/lab4/opencode-{readonly,change,multi-reader,research}.json`
- **Код лабораторної 4:** `src/multi/*`, `src/memory/store.ts`, `src/multimodal/*`, `src/flags.ts`, `src/budget.ts`, `src/telemetry/otel.ts`, `scripts/harness/{cost,cost-report,run-queue,with-task-span}.ts`

## 3. Інструменти й моделі з версіями

| Призначення | Інструмент / модель | Версія | Платно? |
|---|---|---|---|
| агент (CLI по форку) | `opencode` + Google Gemini (`gemini-3.5-flash-lite`) | `opencode` CLI + API `2026-11` | ні (Free Tier) |
| агент (харнес AI SDK) | `ai` + `@ai-sdk/google` + `gemini-3.5-flash-lite` / `gemini-3-flash-preview` | `ai@7.0.173`, `@ai-sdk/google@4.0.121` | ні (Free Tier) |
| верифікатор (інша родина) | Ollama `qwen3:4b` | локально | ні (локально) |
| модель продукту + аудіо | `gemini-3.5-flash-lite`, `gemini-3.8-flash-tts`, `gemini-3.5-transcribe` | API `2026-11` | ні (Free Tier) |
| бекенд трас | Langfuse Cloud EU + `@ai-sdk/otel` + OpenTelemetry | `@ai-sdk/otel@1.0.148`, `@opentelemetry/sdk-node@0.300.0` | ні (Hobby / Free) |
| хостинг, прапорці, лічильники | Vercel Hobby (`Global Config`, `WAF`, `Deployment Protection`) + Upstash Redis Free | Next.js `16.3.4`, Node `>=22.12.0` (`v24.22.0`), TS `6.0.3`, Vitest `5.0.0` | ні (Free / Hobby) |

## 4. Як повторити мій прогін

### Передумови
- **Node.js** `>= 22.12.0` (перевірено на `v24.22.0`), **Git**, **npm** (ставити через `npm ci`, щоб підтягнулися зафіксовані версії `typescript@6.0.3` і `vitest@5.0.0`).
- **Свій безкоштовний ключ Google AI Studio** (`[https://aistudio.google.com/apikey](https://aistudio.google.com/apikey)`). Ключами не обмінюємося.

### Частина A — прогін харнеса у курсовому репозиторії (нова порожня тека)

    $dir = "..\repro-course-$(Get-Date -Format yyyyMMdd-HHmm)"
    git clone [https://github.com/ArtuR188/Agent-Engineering.git](https://github.com/ArtuR188/Agent-Engineering.git) $dir
    cd $dir
    git checkout <SHA_КУРСОВОГО_РЕПО>
    Get-Content package.json | Select-String -Pattern '"scripts"' -Context 0,16
    npm ci
    Copy-Item .env.example .env.local
    # Впишіть СВІЙ ключ у .env.local: GOOGLE_GENERATIVE_AI_API_KEY=<ваш_ключ>
    npm test
    npx tsx scripts/harness/run-queue.ts docs/lab3/tasks.jsonl --config A-cheap-escalate --id t-01 --fresh
    npx tsx scripts/harness/cost-report.ts --tasks docs/lab4/traces/cost-A-cheap-escalate.jsonl

**Артефакт:** рядок JSON із `task_id: "t-01"`, `trace_id`, `input_tokens`, `output_tokens`, `passed: true` у `docs/lab4/traces/cost-A-cheap-escalate.jsonl`.

### Частина B — характеризаційні тести у форку `node-cron` (Крок 01, незмінений код)

    $forkDir = "..\repro-fork-$(Get-Date -Format yyyyMMdd-HHmm)"
    git clone [https://github.com/ArtuR188/node-cron.git](https://github.com/ArtuR188/node-cron.git) $forkDir
    cd $forkDir
    git checkout 244d65a8b32aba2d19c3a79d9d2a55c1abf646d1
    npm ci
    npx vitest run src/pattern/conversion/nicknames.test.ts src/pattern/conversion/nicknames.characterization.test.ts

**Очікуваний вивід:** `2 passed (2)`, `17 passed (17)`, код виходу `0`.

### Частина C — відкат обмеженої зміни Кроку 02 за `docs/lab4/rollback.md`

    git switch -c repro-rollback 2ff5e0ba5b16750b8ce20049274ac7e8e3e64846
    git revert --no-edit 2ff5e0ba5b16750b8ce20049274ac7e8e3e64846
    npx vitest run src/pattern/conversion/nicknames.test.ts src/pattern/conversion/nicknames.characterization.test.ts
    npx vitest run src/pattern/conversion/nicknames.prototype-safety.test.ts

Перша команда повертає `0` (`17 passed`), друга — `1` (`3 failed` на прототипних ключах, файл тесту лишається на місці).

## 5. Числа одним місцем

- **Вартість прогону (`docs/lab4/cost.md`):** `A-cheap-escalate` (`gemini-3.5-flash-lite`) — `6/6 (100%)`, `63 с`, `4 914` токенів/пройдену; `B-strong` (`gemini-3-flash-preview`) — `3/6 (50%)`, `159 с`, `21 511` токенів/пройдену. **На ×10 задач (`60` задач):** `A` вкладається в `~170 / 500 RPD` (`~10.5–13.4 хв` локально; у функції Vercel Hobby впреться в `300 с` на `~22–28`-й задачі), `B` зупиняється на `4`-й задачі через `20 RPD`.
- **Бюджет, що зупинив прогін (Крок 03):** `turn-budget` (`maxTurns: 2` при `3` гілках) і `token-budget` (`docs/lab4/traces/step03-multi-stopped.json`).
- **Зміцнення деплою (Крок 06):** вимикач без деплою `503 agent_disabled`, стеля Upstash Redis `429 budget_exhausted` (`requests: 1/1`), WAF `15 req / 60s → 429`, Vercel `413 FUNCTION_PAYLOAD_TOO_LARGE` на `6.87 МБ` PDF, траса Langfuse `973c8b912e50d9c170e32c138e1e9b25` без `Input`/`Output`.
- **Взаємна перевірка (Крок 08):** знайдено припущень `<N>`, виправлено `<M>` (`docs/lab4/repro.md`).
- **Твердження, яке можна перевірити:** на спільному банку `t-01, t-02, t-07, t-08, t-11, t-13` конфігурація `A-cheap-escalate` витрачає у `4.38×` менше токенів на пройдену задачу, ніж `B-strong`, і проходить `6/6` без впирання в `5 RPM / 20 RPD`.

## 6. Зауваження з передзахисту (заняття 14)

| Зауваження дослівно | Що виправлено | Комміт |
|---|---|---|
| *(заповнюється після передзахисту на занятті 14)* | | |

## 7. Чесні обмеження

- **Обсяг банку і один прогін:** аудит вартості побудований на `6` задачах за один прогін без довірчих інтервалів; у `A-cheap-escalate` було `0` підняттів (сумування подвійної спроби перевірено юніт-тестом `tests/harness-cost.test.ts`), а `50%` у `B-strong` викликане добовою квотою `20 RPD`.
- **Неповідомлені поля і модальності:** провайдер не повідомляє `cacheWriteTokens` (`0/6`), а TTS, транскрипція та локальні ембединги не входять у `LanguageModelUsage` і позначені окремо як `не повідомлено`.
- **Vercel Hobby:** відсутні Rolling Releases, Log Drains і Spend Management; журнали живуть `1 год`, Instant Rollback працює на один попередній деплой, а лічильник добового бюджету перед викликом моделі допускає конкурентне перевищення в межах запитів у польоті.
- **Взаємна перевірка:** один партнер, одна машина, одна спроба на бік.
