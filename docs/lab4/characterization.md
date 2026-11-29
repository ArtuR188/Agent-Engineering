# Характеризаційні тести: node-cron

- Дата: 2026-11-29 · форк: https://github.com/ArtuR188/node-cron · нульова точка: `da425dd8a314c82ebf32d77f3d64a1a9b97a50ad`
- Область: `src/pattern/conversion/nicknames.ts` (`resolveNickname`) — приймає рядок cron-виразу, розгортає відомий `@`-псевдонім у 5-польний cron-рядок або повертає вхід без змін.
- Коміт із тестами: https://github.com/ArtuR188/node-cron/commit/244d65a8b32aba2d19c3a79d9d2a55c1abf646d1

## 1. Що було з тестами до мене
- Запускач проєкту: `vitest` (`v4.1.11`, вбудоване покриття `v8`)
- Команда запуску дослівно: `npm test` (`vitest run --coverage`); точковий прогін області: `npx vitest run --coverage src/pattern/conversion/nicknames.test.ts src/pattern/conversion/nicknames.characterization.test.ts`
- Було тестів: `764` у `40` файлах (зокрема `10` тестів у `src/pattern/conversion/nicknames.test.ts`) · код виходу на нульовій точці: `0`
- Тестову теку останнього разу чіпали: `2026-06-25` (`d29d07a refactor: replace chai and sinon with native vitest assertions (#590)`)
- Що я приніс свого: нічого в `package.json` / `package-lock.json` (запускач проєкту вже був; Stryker ставився тимчасово з `--no-save`, звіт винесено у гілку форка `lab4/reports`)

## 2. Зафіксована поведінка
| тест | яка поведінка зафіксована | звідки значення | баг? |
|---|---|---|---|
| `trims whitespace and ignores case for known nicknames` | пробіли й переноси навколо відомого псевдоніма обрізаються, регістр ігнорується (`'  @daily  '` -> `'0 0 * * *'`, `'\t@HoUrLy\n'` -> `'0 * * * *'`) | `src/pattern/conversion/nicknames.ts#L12` + прогін 2026-11-29 | ні |
| `preserves surrounding whitespace for non-nickname expressions` | для не-псевдоніма повертається вихідний `expression` зі збереженими пробілами | `src/pattern/conversion/nicknames.ts#L13` + прогін 2026-11-29 | ні |
| `returns empty and whitespace-only strings unchanged without throwing` | `''` і `'   '` повертаються як є без винятку | прогін 2026-11-29 | ні |
| `passes through unsupported @reboot nickname unchanged` | непідтримуваний `@reboot` повертається без змін | `src/pattern/conversion/nicknames.ts#L1-L9` + прогін 2026-11-29 | ні |
| `does not expand nickname with trailing tokens` | `'@daily extra'` не розгортається (пошук по всьому рядку) | прогін 2026-11-29 | ні |
| `cron.validate rejects "constructor" with false` | публічний `cron.validate('constructor')` повертає `false` | прогін 2026-11-29 | ні |
| `returns Object.prototype.constructor for "constructor" (recorded bug)` | `resolveNickname('constructor')` повертає функцію `Object` замість рядка `'constructor'` через lookup у прототипі | прогін 2026-11-29 + `src/pattern/conversion/nicknames.ts#L13` | так, фіксую навмисне |

Зелено на незміненому коді (`git diff --stat da425dd` містить лише `nicknames.characterization.test.ts`): `npx vitest run --coverage src/pattern/conversion/nicknames.test.ts src/pattern/conversion/nicknames.characterization.test.ts` -> код виходу `0`, `17` тестів (`2` файли).

## 3. Що свідомо НЕ покрито
| що | чому не покрито | чим це загрожує на кроці 02 |
|---|---|---|
| Не-рядковий вхід у рантаймі (`null`, `undefined`, числа) | TypeScript-сигнатура приймає `string`, виклик `expression.trim()` кине `TypeError` до пошуку в мапі | Не змінюємо контракт типів на кроці 02, ризик мінімальний |
| Інші властивості `Object.prototype` (`toString`, `valueOf`, `__proto__`) у характеризації | Достатньо зафіксувати один прояв бага на `'constructor'`; решту ключів перевіримо в новому тесті кроку 02 | Після переходу на `Object.hasOwn` / `Object.create(null)` усі прототипні ключі закриються однаково |
| Решта конвеєра `src/pattern/conversion/index.ts` (місяці, діапазони, Quartz `L`/`W`) | Поза областю зміни кроку 02, вже покрита існуючими тестами проєкту | Перевіряється повним прогоном `npm test` після зміни |

## 4. Покриття області
Інструмент: вбудований `@vitest/coverage-v8` проєкту (`vitest run --coverage`)
Команда дослівно: `npx vitest run --coverage src/pattern/conversion/nicknames.test.ts src/pattern/conversion/nicknames.characterization.test.ts`
До моїх тестів: `100%` Stmts / `100%` Branch / `100%` Funcs / `100%` Lines (`src/pattern/conversion/nicknames.ts`) · після: `100%` / `100%` / `100%` / `100%`
Непокриті гілки, які зачіпає крок 02: формально `0` непокритих гілок V8 — баг прототипного пошуку (`NICKNAMES[key]`) проявляється без окремого `if`, саме тому знадобилася характеризація на `'constructor'`.

## 5. Мутаційний прогін
Інструмент: `@stryker-mutator/core` `10.0.0` (+ `@stryker-mutator/vitest-runner` `10.0.0`, встановлено з `--no-save`)
`mutate`: `['src/pattern/conversion/nicknames.ts']` · `concurrency`: `2` · `incremental`: `так` (`stryker.config.mjs`)
Команда запуску дослівно: `npx stryker run`
Тривалість МОГО прогону: `6 хв 59.5 с (419.5 с)` (dry-run 644 тестів зайняв 2 хв 18 с; у середньому 181.75 тестів на мутанта) · мутантів: `12` · убито: `12` · вижило: `0` · без покриття: `0` · mutation score: `100.00%`
Звіт (у ФОРКУ, гілка `lab4/reports`): https://github.com/ArtuR188/node-cron/blob/e8f7e333e28b192ea1bad5f89bef2fe29662e0e9/analysis/stryker-mutation.json (конфіг: https://github.com/ArtuR188/node-cron/blob/e8f7e333e28b192ea1bad5f89bef2fe29662e0e9/analysis/stryker.config.mjs)

| вижилий мутант (файл#рядок, що змінено) | що зробив |
|---|---|
| Немає (`0` вижилих і `0` без покриття з `12` мутантів) | Додаткові твердження не знадобилися; характеризаційний тест `trims whitespace and ignores case for known nicknames` самостійно вбив 1 мутанта, решту 11 вбив обʼєднаний набір |

## 6. Тести, згенеровані агентом
Інструмент і модель: Gemini + локальна перевірка у PowerShell · режим дозволів: ручний перегляд кожного рядка до коміту · заборона на правку реалізації: перевірено `git diff --stat da425dd8a314c82ebf32d77f3d64a1a9b97a50ad` (у дифі лише `src/pattern/conversion/nicknames.characterization.test.ts`)
Скільки тестів згенеровано: `7` · скільки лишилося після перегляду: `7`
Що виправив руками: 1) перевірив, що на Windows `npm run lint` падає через `./node_modules/.bin/eslint`, тому прогнав `npx eslint ./src` (код 0); 2) підтвердив прогоном на нульовій точці, що всі 7 тестів зелені на незміненому коді, а баг `'constructor'` зафіксований рівно одним твердженням.
