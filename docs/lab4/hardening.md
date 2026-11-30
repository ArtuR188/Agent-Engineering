# Зміцнення деплою

- Дата: `2026-11-30` · застосунок: `https://agent-engineering-kappa.vercel.app` · платформа: `Vercel Hobby`
- Комміт, на якому все перевірено: `f72af24cd2ffba4ecb7141df52b3fd315f0aec92` (PR #15)
- Shareable Link для викладача: `https://agent-engineering-kappa.vercel.app?_vercel_share=d76mOq4Gaszstk7LDkhjyYNYint4ASJH` (захист доступу: `Vercel Authentication — All Deployments`)

## 0. Чеклист: пункт → доказ

| № | Пункт | Стан | Доказ (файл, знімок, вивід) |
|---|---|---|---|
| 1 | Телеметрія увімкнена типово; спани доїжджають із ЗАДЕПЛОЄНОГО застосунку | OK | `src/telemetry.ts`, `src/telemetry/otel.ts`, `instrumentation.ts`, `docs/lab4/langfuse-prod-trace.jpg`, `docs/lab4/traces/step06-prod-trace.json` |
| 2 | `trace_id` кожного прогону стоїть у журналі; `functionId` містить id задачі | OK | `scripts/harness/with-task-span.ts`, `app/api/agent/route.ts` (`functionId: "task-${taskId}"`), `trace_id: 973c8b912e50d9c170e32c138e1e9b25` |
| 3 | `recordInputs` / `recordOutputs` вимкнені — вмісту запитів у трасах немає | OK | `app/api/agent/route.ts` (`recordInputs: false, recordOutputs: false`), у `docs/lab4/langfuse-prod-trace.jpg` поля `Input`/`Output` = `undefined` |
| 4 | `.env` у `.gitignore`; `.env.example` лише з іменами | OK | `.gitignore` (`.env`, `.env.local`, `.env.*.local`), `.env.example` (лише порожні змінні) |
| 5 | Ключі на платформі — тип `Secret`, значення розділені за середовищами | OK | `GOOGLE_GENERATIVE_AI_API_KEY` (`Production and Preview`, `Secret`), `OTEL_EXPORTER_OTLP_HEADERS` (`Production`, `Secret`), `LANGFUSE_SECRET_KEY`/`LANGFUSE_PUBLIC_KEY` (`Secret`) |
| 6 | Історія git перевірена на секрети (три команди, вивід збережено) | OK | Розділ 3 нижче: `0` не-example секретних файлів, `0` комітів і `0` ревізій із префіксом ключа |
| 7 | Вимикач гасить агента БЕЗ деплою; недосяжне сховище = вимкнено | OK | `src/flags.ts`, `tests/hardening.test.ts`, живий тест `docs/lab4/traces/step06-kill-switch.json` (`503 agent_disabled` без редеплою) |
| 8 | `/api/health` і `/api/ready` відповідають і НЕ викликають модель | OK | `app/api/health/route.ts`, `app/api/ready/route.ts`, `tests/health.test.ts`, `tests/hardening.test.ts`, `docs/lab4/traces/step06-prod-trace.json` |
| 9 | Правило обмеження частоти створене (WAF Rate Limit) | OK | `docs/lab4/waf-rate-limit.jpg` (`api-rate-limit`: `/api/`, `IP Address`, `Fixed Window 60s`, `15 req`, `429`) |
| 10 | Стеля витрат на рівні застосунку СПРАЦЮВАЛА — доказ збережено | OK | `src/budget.ts`, `tests/hardening.test.ts`, живий тест `docs/lab4/traces/step06-budget-cap.json` (`/api/ready` → `503`, `/api/agent` → `429 budget_exhausted`) |
| 11 | Доступ до демонстрації закритий, посилання для викладача видане | OK | `docs/lab4/deployment-protection.jpg`, голий URL дає `302` на вхід Vercel, Shareable Link вище відкриває `200` |
| 12 | Рішення щодо персональних даних записане (розділ 6) | OK | Розділ 6 нижче |

## 1. Межі платформи і наслідки для коду

| Межа | Значення (Vercel Hobby) | Що через це змінено в коді |
|---|---|---|
| тривалість функції | `300 с` (максимум, на межі `504 FUNCTION_INVOCATION_TIMEOUT`) | У `app/api/agent/route.ts` і `app/api/multimodal/route.ts` задано `export const maxDuration = 60` і жорстке `stopWhen: isStepCount(3)`, а виклики Global Config та Upstash Redis обмежені `AbortSignal.timeout(3000)`. |
| тіло запиту | `4,5 МБ` (на межі `413 FUNCTION_PAYLOAD_TOO_LARGE`) | У `src/multimodal/limits.ts` виставлено клієнтську й серверну межу `MAX_BYTES = 3 * 1024 * 1024` (з урахуванням `+33%` base64), а для `fixtures/scan-6mb.pdf` (`6 869 013 B`) на продакшні зафіксовано реальний `413 FUNCTION_PAYLOAD_TOO_LARGE`. |
| памʼять / vCPU | `2 ГБ / 1 vCPU` | Важкі прогони харнеса та мультимодальний батч не виконуються у веб-функціях; веб-маршрути обробляють по одному запиту без кешування великих буферів у памʼяті. |
| регіон | один (`iad1` у налаштуваннях проєкту; `arn1` edge) | Конкурентні лічильники все одно винесені в Upstash Redis, бо інстанси автомасштабуються; WAF Rate Limit у межах одного регіону працює консистентно. |
| журнали виконання | `1 година` (Log Drains недоступні на Hobby) | Власний OTLP/HTTP експорт телеметрії в Langfuse Cloud EU з обовʼязковим `after(() => flushTelemetry())` перед завершенням функції — єдине джерело діагностики після години. |

## 2. Телеметрія

- **Пакети й версії дослівно (з `node_modules/*/package.json`):**
  - `ai@7.0.173`
  - `@ai-sdk/otel@1.0.148`
  - `@opentelemetry/api@1.10.0`
  - `@opentelemetry/sdk-node@0.300.0`
  - `@opentelemetry/exporter-trace-otlp-http@0.300.0`
  - `@opentelemetry/resources@3.0.0`
- **Реєстрація та опції:** `instrumentation.ts` викликає `initTelemetry()` (`src/telemetry/otel.ts`), який створює `new NodeSDK({ traceExporter: new OTLPTraceExporter() })` (ендпойнт і заголовки читаються з `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_HEADERS` без хардкоду) і один раз викликає `registerTelemetry(new OpenTelemetry())`.
- **Бекенд:** `Langfuse Cloud EU`; ендпойнт: `https://cloud.langfuse.com/api/public/otel`; заголовок `x-langfuse-ingestion-version=4` передано в `OTEL_EXPORTER_OTLP_HEADERS`.
- **Виклик вивантаження спанів перед відповіддю (дослівно):** у `src/telemetry/otel.ts` функція `flushTelemetry()` викликає `target.forceFlush()` на `trace.getTracerProvider()` (через `getDelegate?.()` для proxy provider); у маршрутах Next.js викликається в `after(async () => { await flushTelemetry(); })`.
- **Батьківський спан (дослівно):** у `scripts/harness/with-task-span.ts` — `tracer.startActiveSpan('invoke_workflow lab4-task', async (span) => { ... span.spanContext().traceId ... span.end(); })`.
- **Траса із задеплоєного застосунку:** `trace_id = 973c8b912e50d9c170e32c138e1e9b25`, знімок `docs/lab4/langfuse-prod-trace.jpg`. Перевірено вручну: у трасі під `invoke_workflow lab4-task` вкладено `invoke_agent gemini-3.5-flash-lite`, `step 1`, `chat gemini-3.5-flash-lite`, інструмент `getTime` і `step 2`; поля `Input` і `Output` = `undefined`.
- **Як знайти прогін:** `gen_ai.agent.name = task-<id>` (`task-prod-hardening-01`) і `trace_id` у відповіді/журналі прогону.

## 3. Секрети

- **Змінні на платформі Vercel (`agent-engineering`):**
  - `GOOGLE_GENERATIVE_AI_API_KEY` — тип `Secret`, `Production and Preview` (ключ від `Default Gemini Project`).
  - `OTEL_EXPORTER_OTLP_HEADERS` — тип `Secret`, `Production` (`Authorization=Basic ...,x-langfuse-ingestion-version=4`).
  - `OTEL_EXPORTER_OTLP_ENDPOINT` — тип `Config`, `Production` (`https://cloud.langfuse.com/api/public/otel`).
  - `LANGFUSE_SECRET_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_BASE_URL` — тип `Secret`, `Production and Preview`.
  - `GLOBAL_CONFIG` — тип `Config`, `All Environments` (автоматично створено інтеграцією Vercel Global Config).
  - `KV_REST_API_URL`, `KV_REST_API_TOKEN`, `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL`, `REDIS_URL` — `All Environments` (автоматично створено інтеграцією Upstash for Redis; Vercel позначає токени інтеграції як `Config / Needs Attention`).
- **Вивід перевірки історії (три команди, 2026-11-30):**
  - Команда 1 (`git log --all --full-history --name-only -- ".env" ".env.*" "*.pem" "*.key"`): знайдено лише `.env.example`, не-example секретних файлів = `0`.
  - Команда 2 (`git log --all -p -S "<перші 8 символів ключа>"`): знайдено комітів = `0`.
  - Команда 3 (`git rev-list --all | ... git grep -l "<фрагмент>"`): знайдено ревізій = `0`.
- **Чи була втеча:** `ні`. Порядок дій на випадок втечі зафіксовано: відкликати ключ → видати новий → перевірити, що новий працює → лише потім чистити історію.
- **Що саме НЕ прикриває маскування логів у нашому випадку:** у Vercel маскування змінних типу `Secret` у логах збірки спрацьовує лише для значень довжиною від `32` символів (коротші значення потрапляють у лог як є), а змінні типу `Config` (зокрема інтеграційні `KV_REST_API_TOKEN` і `GLOBAL_CONFIG`) не маскуються як write-only.

## 4. Запобіжники

- **Вимикач:** сховище `Vercel Global Config` (`agent-flags`, змінна `GLOBAL_CONFIG`, фолбек `EDGE_CONFIG`), ключ `agentEnabled`. Читається через REST API (`GET .../item/agentEnabled`) на кожен запит із `cache: 'no-store'`. Поведінка при збої сховища або будь-якому значенні, крім булевого `true`: **вимкнено (`fail-closed`, HTTP `503 agent_disabled`)**.
- **Жива перевірка без деплою (`docs/lab4/traces/step06-kill-switch.json`):** після зміни `{"agentEnabled": false}` у Global Config без редеплою `GET /api/ready` повернув `200` (`flagStore: true` — сховище досяжне), а `POST /api/agent` повернув `503 {"error":"agent_disabled"}`.
- **Відкат:** на Vercel Hobby `Instant Rollback` працює лише на один попередній деплой; `Rolling Releases` (канарки) недоступні (лише Pro/Enterprise). Тому прапорець у Global Config — найшвидший запобіжник, який не витрачає квоту деплоїв (100/добу).
- **`/api/health` і `/api/ready`:** жодна з ручок не викликає модель. `/api/health` повертає `200`, `ok: true`, `commit` (`VERCEL_GIT_COMMIT_SHA`) і `timestamp`; `/api/ready` перевіряє наявність `GOOGLE_GENERATIVE_AI_API_KEY`, досяжність Global Config (`probeFlagStore()`) і добовий бюджет у Redis (`checkDailyBudget()`).

## 5. Ліміти

- **Шар 1 — правило платформи (`docs/lab4/waf-rate-limit.jpg`):** `api-rate-limit`, умова `Request Path Starts with /api/`, ключ `IP Address`, алгоритм `Fixed Window`, вікно `60s`, межа `15` запитів, дія `Too Many Requests (429)`.
- **Шар 2 — лічильник у коді (`src/budget.ts`):** рахує `requests`, `inputTokens`, `outputTokens` за UTC-добою (`lab4:budget:YYYY-MM-DD`). Зберігається у спільному сховищі **Upstash Redis** (`KV_REST_API_URL` / `KV_REST_API_TOKEN`, тариф Free: 500K команд/міс). Атомарний інкремент виконується командою **`HINCRBY`** через `/pipeline` (разом із `EXPIRE 172800`). Не зберігається в памʼяті інстанса (`Map`), бо на Vercel інстанси автомасштабуються, і не зберігається у Global Config, бо там ліміт 100 записів/міс.
- **Стеля витрат:** `200` запитів / `1 000 000` вхідних токенів / `200 000` вихідних токенів на добу (нижче за квоту Free Tier `gemini-3.5-flash-lite`: **`15 RPM / 250K TPM / 500 RPD`**, зчитано в Google AI Studio `2026-11-30`). Чесна властивість: перевірка стоїть до виклику моделі, тому при конкурентних запитах можливе перевищення на величину `запитів у польоті × токени одного запиту` — саме тому поріг стоїть із 2.5× запасом.
- **ДОКАЗ СПРАЦЮВАННЯ (`docs/lab4/traces/step06-budget-cap.json`):** через `dailyMaxRequests: 1` у Global Config при вже наявному лічильнику `requests: 1` у Redis:
  - `GET /api/ready` → `503` `{"ok":false,"checks":{"key":true,"flagStore":true,"budget":false},"budgetReason":"requests"}`
  - `POST /api/agent` → `429` `{"error":"budget_exhausted","reason":"requests","counters":{"date":"2026-11-30","requests":1,"inputTokens":151,"outputTokens":17},"limits":{"requests":1,"inputTokens":1000000,"outputTokens":200000}}`

## 6. Дані на безкоштовному рівні

- **Умова провайдера (Gemini API Free Tier):** «Do not submit sensitive, confidential, or personal information to the Unpaid Services» (вхід і вихід на безкоштовному рівні можуть переглядатися рецензентами).
- **Що через це заборонено в моєму застосунку:** завантаження реальних документів, персональних даних користувачів, закритого коду роботодавців, ключів чи токенів; також примусово вимкнено `recordInputs: false` і `recordOutputs: false` у телеметрії, щоб вміст запитів не потрапляв у Langfuse чи `docs/lab4/traces/`.
- **Що натомість використовується як тестові дані:** виключно власні синтетичні файли (`fixtures/*`, згенеровані локально скриптом `scripts/lab4/make-fixtures.ts`), публічний відкритий код (`node-cron` під ISC License) і короткі технічні запити на кшталт `Котра зараз година?`.
