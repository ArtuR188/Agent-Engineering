# Мультиагентність і спільний бюджет (Крок 03)

- Дата: 2026-11-30 · цільовий код: 3 файли з форка `ArtuR188/node-cron` (`244d65a`): `src/pattern/conversion/nicknames.ts`, `src/pattern/conversion/range-conversion.ts`, `src/pattern/conversion/asterisk-to-range-conversion.ts`
- Реалізація: `src/multi/budget.ts`, `src/multi/orchestrator.ts`, юніт-тести `src/multi/multi.test.ts` (5/5 зелені без мережі), скрипт бенчмарку `scripts/lab4/run-multi-bench.ts`
- Архітектура: **fan-out** (3 паралельні read-only воркери `gemini-3.5-flash-lite`, по 1 файлу на агента) → **fan-in** (незалежний верифікатор з іншої родини моделей: локальна Ollama `qwen3:4b` із граматичним JSON Schema `format`, який перевіряє цитати проти витягів ±2 рядки) + єдиний `BudgetTracker` із синхронним резервуванням слотів `reserveCall()`.
- Траси прогонів: `docs/lab4/traces/step03-single.json`, `docs/lab4/traces/step03-multi.json`, `docs/lab4/traces/step03-multi-stopped.json`.

## 1. Порівняння на тій самій задачі (1 агент vs мультиагент vs зупинка бюджетом)

| Прогін | Моделі | Статус / причина зупинки | Виклики | Токени (in / out / total) | Вартість, USD | Час (wallMs) | Знахідки (сирі → підтверджені) |
|---|---|---|---:|---|---:|---:|---|
| `single-baseline` | 1× `gemini-3.5-flash-lite` | `completed` (`null`) | 1 | `1667 / 4 / 1671` | `$0.000510` | `1000 ms` | `0 → 0` |
| `multi-fanout-fanin` | 3× `gemini-3.5-flash-lite` + 1× `qwen3:4b` | `completed` (`null`) | 4 | `2102 / 185 / 2287` | `$0.000916` | `9004 ms` | `1 → 0` (`rejected 1`) |
| `multi-tight-budget` | 3× `gemini-3.5-flash-lite` + 1× `qwen3:4b` (`maxCalls=2`) | `stopped_budget` (`budget_calls`) | 2 | `1376 / 18 / 1394` | `$0.000458` | `695 ms` | `0 → 0` (2 спани пропущено) |

Деталізація спанів `multi-fanout-fanin`:
- `worker-1` (`nicknames.ts`, `gemini-3.5-flash-lite`): `ok`, `292 in / 9 out`, `670 ms`, `0` знахідок.
- `worker-2` (`range-conversion.ts`, `gemini-3.5-flash-lite`): `ok`, `1084 in / 4 out`, `768 ms`, `0` знахідок.
- `worker-3` (`asterisk-to-range-conversion.ts`, `gemini-3.5-flash-lite`): `ok`, `462 in / 133 out`, `1065 ms`, `1` знахідка.
- `verifier-fanin` (`qwen3:4b`, Ollama stream + JSON Schema): `ok`, `264 in / 39 out`, `7936 ms`, `Supported 0/1 (rejected 1)`.

## 2. Зупинений прогін (доказ роботи спільного бюджету)

У `step03-multi-stopped.json` задано жорсткий ліміт `maxCalls: 2` при 4 запланованих викликах (3 воркери + 1 верифікатор):
- `worker-1` і `worker-2` отримали слоти через синхронний `budget.reserveCall()` і завершилися (`ok`).
- `worker-3` отримав відмову `budget_calls` ще до мережевого запиту (`status: stopped_budget`, `0` токенів).
- `verifier-fanin` пропустив fan-in (`status: stopped_budget`, `0` токенів).
- Повний прогін зупинився за `695 ms` із фактичною витратою `2` виклики / `$0.000458` — без витоку токенів після перевищення ліміту.

## 3. Проблеми під час впровадження і що виправлено

1. **Порядок імпорту ESM та `.env.local`:** статичний імпорт `src/models.ts` читав `OLLAMA_MODEL` до завантаження `.env.local` і підставляв `qwen3.5:4b` (`404 Not Found`). Виправлено читанням `OLLAMA_MODEL` / `OLLAMA_BASE_URL` після `loadEnvLocal()`.
2. **`HeadersTimeoutError` на локальній Ollama:** не-потоковий запит (`stream: false`) + `maxRetries: 2` спричинили 20-хвилинне зависання (`3 × 5 хв` таймауту `undici`). Виправлено потоковим `/api/chat` (`stream: true`, `num_ctx: 2048`, `AbortSignal.timeout(120_000)` без повторів) і стисканням контексту верифікатора до вікон ±2 рядки.
3. **Вільний текст замість JSON у `qwen3:4b`:** попри `think: false`, модель вичерпувала `num_predict` на міркуваннях до `{`. Виправлено передачею граматичної JSON Schema (`format: VERIFIER_FORMAT`) у `/api/chat` — час верифікатора впав з `47.4 с` (помилка парсингу) до `7.9 с` (валідний вердикт `Supported 0/1`).

## 4. Висновок (чи виправдана мультиагентність тут)

**Ні — для 3 коротких модулів мультиагентність гірша за 1 агента.** Вона коштувала на `+36.9%` більше токенів, на `+79.6%` дорожче в USD і працювала у `9×` повільніше (головне вузьке місце — локальний CPU-інференс верифікатора `7.9 с`). При цьому жоден агент не зловив реальний баг прототипного lookup у `nicknames.ts`, а верифікатор лише відсіяв 1 слабку знахідку `worker-3`. Схема fan-out/fan-in має сенс лише тоді, коли файли не влазять в один контекстний прохід або коли потрібна жорстка незалежна фільтрація false positives іншою родиною моделей.
