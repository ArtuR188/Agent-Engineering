# Відновлений контекст: node-cron

- Дата: 2026-11-29
- Оригінал: https://github.com/node-cron/node-cron · мій форк: https://github.com/ArtuR188/node-cron
- Ліцензія: ISC, файл: https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/LICENSE.md
- Нульова точка (SHA базового коміту форка): `da425dd8a314c82ebf32d77f3d64a1a9b97a50ad`
- Node у мене: `v24.22.0` · Node, якого просить проєкт (`engines`): `>=20`
- Режим читання агента: `opencode` із явними `deny`-правилами (`edit: "*": "deny"`, лише читальні `git` та `npm test`), конфігурація: `docs/lab4/opencode-readonly.json`

## 1. Що проєкт робить
`node-cron` — це TypeScript/Node.js-бібліотека планувальника задач за cron-виразами (5- та 6-польні вирази, часові пояси, Quartz-подібні модифікатори `L`, `W`, `?`, `#` і псевдоніми `@daily`, `@hourly` тощо). Вона призначена для бекенд-розробників на Node.js, яким потрібне періодичне виконання задач у процесі (`InlineScheduledTask`) або в ізольованому форк-процесі (`BackgroundScheduledTask`) без зовнішніх брокерів. На виході API надає функції `schedule`, `validate`, `validateDetailed`, `parse`, `shutdown` та обʼєкти керування життєвим циклом задачі.

## 2. Як його запустити й протестувати
| крок | команда дослівно | код виходу | що побачив |
|---|---|---|---|
| встановлення | `npm ci` | 0 | `added 175 packages in 7s`; попереджень про peer-залежності не було |
| запуск / збірка | `npm run typecheck` (`tsc --noEmit`) / `npm run build` (`rollup -c`) | 0 | точки входу: `main: ./dist/node-cron.cjs`, `exports` ESM+CJS+types |
| тести | `npm test` (`vitest run --coverage`) | 0 | `40 passed (40)`, `764 passed (764)` за 43.53s; V8 coverage: 99.91% Stmts, 99.64% Branch, 100% Funcs, 100% Lines |
| що перевіряє CI | `.github/workflows/nodejs.yml`: `npm ci`, `node --run lint`, `npm run build`, `npm run typecheck`, `npm test` | — | окремі джоби для lint, build/typecheck і test |

## 3. Пʼять файлів, що мають значення
| файл (permalink) | чому саме він | звідки знаю |
|---|---|---|
| [src/node-cron.ts](https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/node-cron.ts) | публічна точка входу API (`schedule`, `validate`, `validateDetailed`, `shutdown`) | 39 комітів у `git log` (топ-4 у репозиторії), `package.json` |
| [src/scheduler/runner.ts](https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/scheduler/runner.ts) | ядро циклу виконання задач, overlap-захисту й обробки помилок | 30 комітів у `git log`, дублювання за `jscpd` |
| [src/pattern/conversion/index.ts](https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/pattern/conversion/index.ts) | конвеєр нормалізації cron-виразів (псевдоніми, імена місяців/днів, діапазони) | граф `dependency-cruiser`, 19 комітів у `git log --follow`, прочитав |
| [src/pattern/conversion/nicknames.ts](https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/pattern/conversion/nicknames.ts) | цільовий модуль зміни кроку 02: мапа `@yearly`..`@hourly` і `resolveNickname` | граф залежностей, `git blame -w -C` (`6a6e14e`), прочитав цілком |
| [src/pattern/validation/pattern-validation.ts](https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/pattern/validation/pattern-validation.ts) | другий споживач `resolveNickname`, відповідає за `validate` і `validateDetailed` | рекурсивний пошук імпортів і `dependency-cruiser` |

## 4. Карта залежностей модуля зміни
Модуль: `src/pattern/conversion/nicknames.ts` (у складі `src/pattern/conversion/`)
Команда дослівно: `npx -y dependency-cruiser@18.7.0 --no-config --output-type text src/pattern/conversion/index.ts src/time/time-matcher.ts src/pattern/validation/pattern-validation.ts`
Звіт (у ФОРКУ, гілка `lab4/reports`, не тут): https://github.com/ArtuR188/node-cron/blob/9cf310f503656d0982a04417084068e5bc34ad46/analysis/depcruise-conversion.txt
- імпортує: нічого (0 внутрішніх і зовнішніх імпортів)
- імпортується з: `src/pattern/conversion/index.ts` (рядок 5) та `src/pattern/validation/pattern-validation.ts` (рядок 3)
- цикли: немає

## 5. Як воно працює — три перевірені твердження
1. `resolveNickname` шукає ключ у звичайному обʼєкті `NICKNAMES: Record<string, string>` через `NICKNAMES[key] ?? expression` без `Object.hasOwn`, тому для ключів із `Object.prototype` (наприклад, `'constructor'`) функція повертає `[Function: Object]` замість рядка — https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/pattern/conversion/nicknames.ts#L11-L14 — перевірив: прочитав рядки 1–14 і виконав `resolveNickname('constructor')` через `npx tsx -e` (повернуло `function [Function: Object]`).
2. `interpret()` у `src/pattern/conversion/index.ts` передає вихід `resolveNickname` напряму в `removeSpaces()`, який викликає `str.replace(...)`; через прототипний lookup виклик `interpret('constructor')` падає з `TypeError: str.replace is not a function` — https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/pattern/conversion/index.ts#L103-L104 — перевірив: прочитав рядки 16–18 і 103–104, відтворив `TypeError` у рантаймі.
3. `pattern-validation.ts` викликає `resolveNickname(pattern)` у двох функціях валідації (рядки 239 та 302), але для `'constructor'` `validate('constructor')` повертає `false`, а `validateDetailed('constructor')` — `pattern includes illegal characters` — https://github.com/ArtuR188/node-cron/blob/da425dd8a314c82ebf32d77f3d64a1a9b97a50ad/src/pattern/validation/pattern-validation.ts#L239 — перевірив: пошук імпортів і запуск `cron.validate('constructor')` / `cron.validateDetailed('constructor')`.

## 6. Зони ризику
| зона | чим підтверджено | чому це ризик для зміни кроку 02 |
|---|---|---|
| `src/pattern/conversion/nicknames.ts` (`NICKNAMES[key]`) | `git blame` (`6a6e14e`, 2026-06-23), ESLint `complexity`/`max-lines-per-function` = 0 попереджень, відсутність перевірки власної властивості | прямий ризик `TypeError` у `interpret()` на ключах `Object.prototype` (`constructor`, `toString`, `__proto__`) |
| `src/tasks/background-scheduled-task/background-scheduled-task.ts` і `inline-scheduled-task.ts` | `jscpd@5.4.2`: 5 клонів, 79 дубльованих рядків (2.17% по `src/`, звіт: https://github.com/ArtuR188/node-cron/blob/9cf310f503656d0982a04417084068e5bc34ad46/analysis/jscpd-summary.txt), 29 комітів у `background-scheduled-task.ts` | висока звʼязність і дублювання — свідомо НЕ чіпаємо ці модулі на кроці 02 |
| `src/scheduler/runner.ts` і `src/time/localized-time.ts` | 30 комітів у `runner.ts`, відкриті issues #637, #625, #611, непокрита гілка в `localized-time.ts:211` | чутлива до таймерів і DST зона; тести тривають 41 с — не беремо як ціль малої зміни |

## 7. Три питання, на які я відповіді не знайшов
1. Чи планує мейнтейнер підтримувати псевдонім `@reboot`, відсутній у `NICKNAMES`? — де шукав: `src/pattern/conversion/nicknames.ts`, `git log --follow`, відкриті issues `node-cron/node-cron` — що блокує: не додаємо нові псевдоніми самовільно на кроці 02.
2. Чому `pattern-validation.ts` повертає `false` на `'constructor'` попри те, що `resolveNickname('constructor')` повертає функцію (де саме перехоплюється або відкидається тип)? — де шукав: рядки 239 і 302 у `pattern-validation.ts` — що блокує: потрібно зафіксувати поведінку `validate('constructor')` у характеризації до зміни, щоб не зламати формат помилки.
3. Чи розраховують зовнішні користувачі, що `resolveNickname('  @daily  ')` зберігає або обрізає пробіли для невідомих рядків? — де шукав: `src/pattern/conversion/nicknames.test.ts` (10 тестів) — що блокує: зафіксуємо поточну поведінку пробілів характеризаційним тестом на кроці 01.

## 8. Перевірка одногрупником
Хто: буде заповнено на кроці 08 · дата: очікує взаємної перевірки
На чому спіткнувся: —
Що я після цього дописав: —
