# Журнал автономності — Лабораторна 4

Формат відповідає вимогам Лабораторної 4: кожен запис фіксує дату, інструмент і модель, режим дозволів, ізоляцію, репозиторій (форк чужого проєкту чи курсовий `Agent-Engineering`), втручання та докази.

## Сесія 1 · 2026-11-29 (Крок 00 · вибір проєкту і відновлення контексту)

| Поле | Значення |
|---|---|
| Репозиторій | форк `ArtuR188/node-cron` (`lab4-fork-node-cron`, SHA `da425dd`) + докази у `Agent-Engineering` |
| Інструмент і модель | Gemini + локальні команди PowerShell / `npx` (`dependency-cruiser@18.7.0`, `jscpd@5.4.2`, `eslint`) |
| Режим дозволів | Лише читання для чужого коду (`docs/lab4/opencode-readonly.json`: `"*": "deny"` першим правилом, `edit` заборонено, дозволено лише читальні `git` і `npm test`) |
| Ізоляція | Окрема тека клону форка `..\lab4-fork-node-cron`; звіти аналізу винесено в окрему гілку форка `lab4/reports`, `main` форка не змінювався |
| Задача | Відібрати 3 кандидати, пройти фільтр за 30 хв, форкнути переможця (`node-cron`), зібрати історію, граф залежностей, дублювання і заповнити `docs/lab4/context.md` |
| Що зробив агент | Запропонував 3 MIT/ISC кандидати, сформував команди фільтра, знайшов потенційний prototype lookup у `src/pattern/conversion/nicknames.ts:13`, підготував чернетку `context.md` |
| Де і чому я втрутився | 1) Перевірив усі 3 кандидати локально й обрав `node-cron` (644 коміти, ISC, 764/764 зелених тестів). 2) Виявив, що перший скрипт із `Select-String -Path src\**\*.ts` пропустив вкладені файли та записав порожній `depcruise-conversion.txt` — переробив рекурсивним `Get-ChildItem` і оновив звіт на `lab4/reports` (`9cf310f`). 3) Відкрив і перевірив у рантаймі кожне з 3 тверджень (`resolveNickname('constructor')` та `interpret('constructor')`). |
| Прийняті докази | Вивід `npm test` (764/764, код 0), `git rev-parse HEAD` (`da425dd`), permalink звітів у форку (`9cf310f`), `docs/lab4/context.md`, `docs/lab4/opencode-readonly.json` |

## Сесія 2 · 2026-11-29 (Крок 01 · характеризаційні тести, Stryker і план відкоту)

| Поле | Значення |
|---|---|
| Репозиторій | форк `ArtuR188/node-cron` (`244d65a`, `lab4/reports` `e8f7e333e28b192ea1bad5f89bef2fe29662e0e9`) + `Agent-Engineering` (гілка `lab4/step-01`) |
| Інструмент і модель | Gemini + Vitest `4.1.11` + `@stryker-mutator/core@10.0.0` / `@stryker-mutator/vitest-runner@10.0.0` |
| Режим дозволів | Тестовий файл додавався окремим комітом без зміни реалізації (`git diff --stat da425dd` = 1 тестовий файл); Stryker встановлено з `--no-save`, щоб не змінювати чужі `package.json`/`package-lock.json` |
| Ізоляція | Звіт мутацій і `stryker.config.mjs` винесено у гілку форка `lab4/reports`, `main` форка лишився на `244d65a` без артефактів |
| Задача | Написати 7 характеризаційних тестів на `nicknames.ts`, прогнати мутаційне тестування Stryker, оформити `docs/lab4/characterization.md` і закомітити План відкоту (`docs/lab4/rollback.md`, розділ 1) ДО зміни кроку 02 |
| Що зробив агент | Згенерував 7 характеризаційних тестів (включно з навмисним фіксуванням бага `'constructor'`), конфіг Stryker для 1 файла `nicknames.ts` та чернетки `characterization.md` і плану `rollback.md` |
| Де і чому я втрутився | 1) Перевірив `npm run lint` — виявив помилку Windows (`./node_modules/.bin/eslint`) і прогнав `npx eslint ./src` (код 0). 2) Дочекався реального прогону Stryker (`419.5 с`, `12/12` killed) і перевірив `reports/mutation/mutation.json` очима. 3) Виніс звіт Stryker на гілку `lab4/reports` і закомітив план `rollback.md` ДО початку кроку 02 |
| Прийняті докази | Коміт тестів `244d65a`, `git diff --stat da425dd`, `17/17` тестів Vitest, звіт Stryker `12/12 killed` (`e8f7e333e28b192ea1bad5f89bef2fe29662e0e9`), `docs/lab4/characterization.md`, розділ 1 `docs/lab4/rollback.md` |

## Сесія 3 · 2026-11-29 (Крок 02 · обмежена зміна у worktree і виконаний відкот)

| Поле | Значення |
|---|---|
| Репозиторій | форк `ArtuR188/node-cron` (`lab4/change` `2ff5e0b`, `lab4/rollback-drill` `d60e924`) + `Agent-Engineering` (гілка `lab4/step-02`) |
| Інструмент і модель | Gemini + Vitest `4.1.11` + `tsc --noEmit` + `npx eslint ./src` |
| Режим дозволів | Явні `deny`-правила (`docs/lab4/opencode-change.json`, `"*": "deny"` першим, запис лише в `nicknames.ts`), без обходу дозволів |
| Ізоляція | Окремий `git worktree` (`..\lab4-change-tree`) від `244d65a`; після завершення worktree прибрано, основний checkout `main` лишився чистим (`status=[]`) |
| Задача | Додати червоний тест на `Object.prototype` ключі окремим комітом, внести 1-рядковий фікс у `nicknames.ts`, виконати реальний `git revert` на `lab4/rollback-drill` і заповнити `change.md` та `rollback.md` |
| Що зробив агент | Сформував тест `nicknames.prototype-safety.test.ts`, 1-рядковий патч `Object.prototype.hasOwnProperty.call(...)` та протокол відкоту |
| Де і чому я втрутився | 1) Переглянув `git diff` рядок за рядком до тестів і вийшов із пейджера `git diff` вручну. 2) Зафіксував неочікуваний факт, що `toString`/`valueOf`/`hasOwnProperty` проходять через `.toLowerCase()`, а ламаються саме `constructor` і `__proto__`. 3) Перевірив `NEW_TEST_FILE_PRESENT_AFTER_REVERT=True`, зелену характеризацію (`17/17`) і червоний новий тест після `git revert` |
| Прийняті докази | Коміти у форку `fdb6efe` -> `2ff5e0b` -> `d60e924`, повний `npm test` (`777/777`), `docs/lab4/change.md`, `docs/lab4/rollback.md`, `docs/lab4/opencode-change.json` |

## Сесія 4 · 2026-11-30 (Крок 03 · мультиагентний оркестратор, бюджет і бенчмарк по `node-cron`)

| Поле | Значення |
|---|---|
| Репозиторій | `Agent-Engineering` (гілка `lab4/step-03`, читання 3 файлів із форка `node-cron` у read-only режимі) |
| Інструмент і модель | Gemini (`gemini-3.5-flash-lite` для воркерів і single-agent) + локальна Ollama (`qwen3:4b` для fan-in верифікатора) |
| Режим дозволів | Read-only читання файлів форка `node-cron`, запис лише в `src/multi/`, `scripts/lab4/` і `docs/lab4/` в `Agent-Engineering` |
| Ізоляція | Окрема гілка `lab4/step-03` від `main` (`1fbfd61`); форк `node-cron` не модифікувався |
| Задача | Реалізувати спільний `BudgetTracker` і fan-out/fan-in оркестратор із верифікатором іншої родини моделей, довести зупинку по бюджету і порівняти 1 vs N агентів на реальних файлах `node-cron` |
| Що зробив агент | Написав `src/multi/budget.ts`, `src/multi/orchestrator.ts`, `src/multi/multi.test.ts`, `scripts/lab4/run-multi-bench.ts` і звіт `docs/lab4/multi-agent.md` |
| Де і чому я втрутився | 1) Діагностував 404 на `qwen3.5:4b` через порядок ESM-імпортів. 2) Після 20-хвилинного `HeadersTimeoutError` перевів Ollama на потоковий `/api/chat` і вікна коду ±2 рядки. 3) Перевірив `step03-multi.json` очима, знайшов прихований `Verifier JSON parse error` у `qwen3:4b` і виправив його через JSON Schema `format` (`7.9 с`, `Supported 0/1`). 4) Прибрав захардкоджений локальний шлях із `run-multi-bench.ts` |
| Прийняті докази | `5/5` юніт-тестів `src/multi/multi.test.ts`, `typecheck` + `lint` + `npm test`, 3 JSON-траси в `docs/lab4/traces/step03-*.json`, `docs/lab4/multi-agent.md` |

## Сесія 5 · 2026-11-30 (Крок 04 · памʼять JSONL, перевірка застарілості й глибоке дослідження форка)

| Поле | Значення |
|---|---|
| Репозиторій | `Agent-Engineering` (гілка `lab4/step-04`) + read-only дослідження форка `ArtuR188/node-cron` (`244d65a`) |
| Інструмент і модель | Gemini (`gemini-3.5-flash-lite` для 4 читальних смуг і звідника) + Ollama (`qwen3:4b` для верифікатора тверджень) |
| Режим дозволів | Явні заборони у `docs/lab4/opencode-research.json` (`"edit": { "*": "deny" }`, `"external_directory": "deny"`) + перевірка канонічності шляху `resolveSafePath()` |
| Ізоляція | Окрема гілка `lab4/step-04` у курсовому репозиторії; запис у `store.jsonl` виконує лише код `remember()`, модель користується лише інструментом пропозиції `createProposeMemoryTool` |
| Задача | Реалізувати JSONL-памʼять зі схемою, детермінованими відмовами та перевіркою застарілості через `git log`, порівняти прогони без/з памʼяттю та виконати 4-смугове дослідження `nicknames.ts` із `scripts/cite-check.ts` |
| Що зробив агент | Створив `src/memory/store.ts`, `src/memory/tool.ts`, `src/memory/memory.test.ts`, `scripts/cite-check.ts`, `scripts/lab4/run-memory-research.ts` та звіт `docs/lab4/memory.md` |
| Де і чому я втрутився | 1) Виправив типізацію `ToolExecutionOptions` під `ai@7.0.173` і прибрав `answerPreview` із трас (`recordOutputs: false`). 2) Після `429 RESOURCE_EXHAUSTED` (`15 RPM`) додав `safeGenerateText` і паузу 25 с перед звідником. 3) Після обрізання JSON верифікатора на `num_predict: 160` підняв ліміт до `320`, розширив вікно витягу до 12 рядків і додав fail-closed `try/catch`. 4) Прогнав `scripts/cite-check.ts` окремо до верифікатора |
| Прийняті докази | `6/6` юніт-тестів `src/memory/memory.test.ts`, `docs/lab4/memory/store.jsonl`, `docs/lab4/research-cites.json` (`6/6` підтверджено), `docs/lab4/traces/step04-*.json`, `docs/lab4/memory.md` |

## Сесія 6 · 2026-11-30 (Крок 05 · мультимодальність: FilePart, TTS/Transcribe, 12 власних випадків і UI-ліміт)

| Поле | Значення |
|---|---|
| Репозиторій | `Agent-Engineering` (гілка `lab4/step-05`, деплой на Vercel Hobby) |
| Інструмент і модель | Google Gemini Free Tier: `gemini-3.5-flash-lite` (FilePart: image/PDF), `gemini-3.8-flash-tts` (`generateSpeech`), `gemini-3.5-transcribe` (`transcribe`) |
| Режим дозволів | Локальна розробка на окремій гілці `lab4/step-05`; білий список MIME та ліміт `3 MB` застосовуються детерміновано у браузері й на сервері до виклику моделі |
| Ізоляція | Усі тестові файли в `fixtures/` синтетичні й створені локально без жодних персональних даних |
| Задача | Реалізувати мультимодальний вхід через `FilePart` (без `@deprecated ImagePart`), вихід TTS/Transcribe, клієнтську + серверну перевірку < 4.5 MB та прогнати еталонний набір із 12 власних випадків (`pass^3`) |
| Що зробив агент | Створив `src/multimodal/*`, `app/api/multimodal/route.ts`, `app/components/MultimodalPanel.tsx`, `scripts/lab4/make-fixtures.ts`, `scripts/lab4/run-multimodal-eval.ts`, 12 випадків у `docs/lab4/multimodal-cases.jsonl` і `docs/lab4/multimodal.md` |
| Де і чому я втрутився | 1) Замінив застарілий `gemini-2.5-flash` на `gemini-3.5-flash-lite` і зондуванням перевірив реальний формат відповіді `gemini-3.8-flash-tts` (`audio/wav`) та `gemini-3.5-transcribe`. 2) Виніс константи ліміту в `src/multimodal/limits.ts` без `node:*` імпортів для браузера і сервера. 3) Зчитав фактичні квоти Free Tier в AI Studio (`500 RPD` для `3.5-flash-lite`, `10 RPD` для TTS, `25 RPD` для Transcribe) і після вичерпання `526/500` у `lab3-evals` перемкнув `.env.local` на `Default Gemini Project` |
| Прийняті докази | `4/4` юніт-тестів `src/multimodal/multimodal.test.ts`, повний `npm test` + `npm run build`, `docs/lab4/traces/step05-multimodal-eval.json`, `docs/lab4/multimodal.md` |

## Сесія 7 · 2026-11-30 (Крок 06 · зміцнення деплою на Vercel: телеметрія Langfuse, вимикач Global Config, стеля Upstash Redis, WAF, захист доступу)

| Поле | Значення |
|---|---|
| Репозиторій | `Agent-Engineering` (гілки `lab4/step-06` і `lab4/step-06-docs`, продакшн `https://agent-engineering-kappa.vercel.app`) |
| Інструмент і модель | Google Gemini Free Tier (`gemini-3.5-flash-lite`), Vercel Hobby (`Global Config`, `WAF`, `Deployment Protection`), Upstash Redis Free, Langfuse Cloud EU (`@ai-sdk/otel@1.0.148`, `@opentelemetry/sdk-node@0.300.0`) |
| Режим дозволів | Локальна розробка на окремих гілках через PR #15 і PR #16; секрети додано вручну у Vercel Dashboard як `Secret`, без передачі значень у git |
| Ізоляція | Продакшн закрито `Vercel Authentication (All Deployments)`, доступ для перевірки лише через `Shareable Link`; жодних персональних даних |
| Задача | Реалізувати й перевірити на задеплоєному застосунку телеметрію з `trace_id`, вимикач без деплою, `/api/health` + `/api/ready` без виклику моделі, спільну добову стелю бюджету, WAF Rate Limit і аудит історії git на секрети |
| Що зробив агент | Створив `src/flags.ts`, `src/budget.ts`, `src/http.ts`, `src/telemetry.ts`, `scripts/harness/with-task-span.ts`, `app/api/ready/route.ts`, оновив `/api/agent`, `/api/health`, `/api/multimodal`, додав 6 юніт-тестів `tests/hardening.test.ts` і зібрав `docs/lab4/hardening.md` |
| Де і чому я втрутився | 1) У Vercel Global Config створив змінну `GLOBAL_CONFIG` замість `EDGE_CONFIG`, а Upstash Redis — `KV_REST_API_URL`/`KV_REST_API_TOKEN` замість `UPSTASH_REDIS_REST_*` — додали підтримку обох імен у `src/flags.ts` і `src/budget.ts`. 2) Вручну налаштував змінні `Secret`, правило WAF `api-rate-limit` (`15 req / 60s`), `Vercel Authentication` і перемикав `agent-flags` у реальному часі для зняття доказів `503` і `429`. 3) Вручну перевірив трасу `973c8b912e50d9c170e32c138e1e9b25` у Langfuse (вкладені спани + порожні `Input`/`Output`) |
| Прийняті докази | PR #15 (`f72af24`, `14/14` CI), `docs/lab4/hardening.md`, `docs/lab4/langfuse-prod-trace.jpg`, `docs/lab4/waf-rate-limit.jpg`, `docs/lab4/deployment-protection.jpg`, `docs/lab4/traces/step06-prod-trace.json`, `step06-kill-switch.json`, `step06-budget-cap.json` |

## Сесія 8 · 2026-11-30 (Крок 07 · аудит вартості прогону, `--config A-cheap-escalate` vs `B-strong`, екстраполяція ×10)

| Поле | Значення |
|---|---|
| Репозиторій | `Agent-Engineering` (гілка `lab4/step-07`, окремі ізольовані `git worktree` у `../harness-runs/<config>/<task>`) |
| Інструмент і модель | Google Gemini Free Tier: `gemini-3.5-flash-lite` (`A-cheap-escalate`) і `gemini-3-flash-preview` (`B-strong`), `ai@7.0.173`, `tsx` |
| Режим дозволів | Обмежений набір інструментів у `scripts/harness/run-queue.ts` (`readFile`, `listFiles`, `writeFile` лише по `task.files` із забороною чіпати `tests/` при `tests_untouched`, `runCheck` лише по `task.acceptance`); після кожної задачі worktree і гілка `harness/<config>/<id>` видаляються |
| Ізоляція | Окремий `git worktree` на кожну пару `<config>/<task>`, скидання змін (`git reset --hard`) перед ескалацією чи повтором |
| Задача | Реалізувати `scripts/harness/cost.ts` (`toTaskCost` зі збереженням `null`, `summarise`, `classifyQuotaError`), `scripts/harness/cost-report.ts`, підтримку `--config` у `run-queue.ts`, прогнати `A-cheap-escalate` і `B-strong` на спільному банку з 6 задач і скласти `docs/lab4/cost.md` |
| Що зробив агент | Написав `scripts/harness/cost.ts`, `scripts/harness/cost-report.ts`, оновив `scripts/harness/run-queue.ts`, додав юніт-тести `tests/harness-cost.test.ts` (4 тести), згенерував `docs/lab4/cost-table.md` і заповнив `docs/lab4/cost.md` |
| Де і чому я втрутився | 1) Перевірив реальну доступність моделей на Free Tier ключі (`gemini-2.5-*` повернули `404`, `gemini-3.6-flash` вперлася в `20 RPD`). 2) Виправив обробку помилок у `classifyQuotaError`, бо AI SDK не передає `429` у тексті `err.message`, і відокремив повторюваний `5 RPM` від жорсткої стелі `20 RPD`. 3) Перевірив руками, що `cost-report.ts` друкує `не повідомлено (0/6)` замість `0 (0/6)`, і звірив розрахунок `tokens_per_passed` та порівняння на спільних 3 задачах (`t-01, t-02, t-07`) |
| Прийняті докази | `scripts/harness/cost.ts`, `scripts/harness/cost-report.ts`, `scripts/harness/run-queue.ts`, `tests/harness-cost.test.ts` (`184/184`), `docs/lab4/traces/cost-A-cheap-escalate.jsonl`, `docs/lab4/traces/cost-B-strong.jsonl`, `docs/lab4/cost-table.md`, `docs/lab4/cost.md` |

## Сесія 9 · 2026-11-30 (Крок 08–09 · чисте самовідтворення, виправлення URL та фінальний пакет доказів)

| Поле | Значення |
|---|---|
| Репозиторій | `Agent-Engineering` (гілка `lab4/step-09-final`) + чистий тимчасовий клон `node-cron` у `%TEMP%` |
| Інструмент і модель | Локальний прогін без хмарного LLM (`git`, `npm ci`, `vitest`, `gh`) |
| Режим дозволів | Ізольована тимчасова тека для самовідтворення з автоматичним видаленням після прогону |
| Ізоляція | Нова порожня тека `%TEMP%\repro-node-cron-*` |
| Задача | Виконати чисте самовідтворення форка (Кроки 01–02), усунути пошкоджені автоформатуванням URL та заглушки в `docs/lab4/README.md`, заповнити `docs/lab4/repro.md` і закрити фінальний пакет доказів |
| Що зробив агент | Прогнав клон, `npm ci`, характеризаційні тести (`exit 0`) та відкат `git revert` (`exit 0` / `exit 1`), перегенерував `docs/lab4/README.md` і `docs/lab4/repro.md` |
| Де і чому я втрутився | Виявив спотворені посилання `[url](url)` у `README.md` після вставки з буфера й незаповнені плейсхолдери `<...>`; зафіксував чесне обмеження про відсутність парної перевірки з одногрупником |
| Прийняті докази | `docs/lab4/README.md`, `docs/lab4/repro.md`, `docs/lab4/autonomy-log.md` (9 сесій), зелений CI (`184/184`) |
