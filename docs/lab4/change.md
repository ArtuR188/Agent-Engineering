# Обмежена зміна: захист `resolveNickname` від пошуку у `Object.prototype`

- Дата: 2026-11-29 · форк: https://github.com/ArtuR188/node-cron · нульова точка: `da425dd8a314c82ebf32d77f3d64a1a9b97a50ad`
- Коміт нового тесту (ПЕРЕД зміною): https://github.com/ArtuR188/node-cron/commit/fdb6efecdde683d8030860b3270b1c96fa1d2d22
- Коміт зміни: https://github.com/ArtuR188/node-cron/commit/2ff5e0ba5b16750b8ce20049274ac7e8e3e64846 · гілка: `lab4/change`
- Чому проєктові це потрібно: баг, зафіксований характеризаційним тестом кроку 01 (`src/pattern/conversion/nicknames.ts#L13`) — на вході `'constructor'` і `'__proto__'` функція `resolveNickname(expression: string): string` повертала `[Function: Object]` / `Object.prototype` замість рядка, через що `interpret('constructor')` падав із `TypeError: str.replace is not a function`.

## 1. Приймання (КОМАНДИ, не побажання)
| команда | очікуваний код виходу | фактичний |
|---|---|---|
| `npx vitest run src/pattern/conversion/nicknames.test.ts src/pattern/conversion/nicknames.characterization.test.ts src/pattern/conversion/nicknames.prototype-safety.test.ts` | 0 | 0 |
| `npm run typecheck` | 0 | 0 |
| `npx eslint ./src` | 0 | 0 |
| `npm test` | 0 | 0 (`42` файли, `777` тестів) |

## 2. Що змінено
| файл | рядків + / − | яке твердження цей файл підтверджує |
|---|---|---|
| `src/pattern/conversion/nicknames.ts` | +1 / −1 | перевіряє `Object.prototype.hasOwnProperty.call(NICKNAMES, key)` перед поверненням значення, щоб прототипні ключі поверталися як вхідний рядок |
| `src/pattern/conversion/nicknames.prototype-safety.test.ts` (окремий коміт `fdb6efe` ПЕРЕД зміною) | +16 / −0 | новий тест на нову поведінку для ключів `Object.prototype` |
| `src/pattern/conversion/nicknames.characterization.test.ts` | +5 / −5 | оновлено рівно одне характеризаційне твердження (колишній `recorded bug` на `'constructor'`), решта 6 тестів недоторкані |

Оновлене характеризаційне твердження (рівно одне, у коміті зміни `2ff5e0b`):
- було: `resolveNickname('constructor')` повертає функцію `Object` (`typeof result === 'function'`, `result === Object`) · стало: повертає рядок `'constructor'` (`typeof result === 'string'`, `result === 'constructor'`) · бо: це єдиний баг, зафіксований на кроці 01 як `recorded bug`, який виправляється цією зміною; усі інші 6 характеризаційних тестів лишилися без змін.

## 3. Три докази
1. Характеризація після зміни: `npm test` -> код виходу `0`, `777` тестів (`42` файли, `42.38 s`), покриття `src/pattern/conversion/nicknames.ts` = `100%` Stmts / Branch / Funcs / Lines.
2. Новий тест (`src/pattern/conversion/nicknames.prototype-safety.test.ts`):
   - на коміті `fdb6efe` (до зміни) **ЧЕРВОНИЙ** (код виходу `1`, `3 failed | 3 passed (6)`): впали `'constructor'` (`Received: "function"`), `'__proto__'` (`Received: "object"`) і `'  Constructor  '` (`Received: [Function Object]`).
   - після зміни `2ff5e0b` **ЗЕЛЕНИЙ** (код виходу `0`, `6/6` у складі `777/777` тестів).
3. До / після на тому самому вході (`'constructor'` та `'  Constructor  '`, вхід для `resolveNickname` з `src/pattern/conversion/nicknames.ts`):
   - до (`da425dd`): `resolveNickname('constructor')` -> `function [Function: Object]`; `interpret('constructor')` -> `TypeError: str.replace is not a function`.
   - після (`2ff5e0b`): `resolveNickname('constructor')` -> `'constructor'` (`typeof === 'string'`); `resolveNickname('  Constructor  ')` -> `'  Constructor  '`; `cron.validate('constructor')` -> `false`.

## 4. Межі агента в цьому прогоні
- Інструмент і модель із версією: Gemini + локальний запуск у PowerShell (Node `v24.22.0`, Vitest `4.1.11`)
- Режим: явні `deny`-правила (`docs/lab4/opencode-change.json`, `"*": "deny"` першим правилом), без обходу дозволів
- Дозволені інструменти дослівно: `edit: { "*": "deny", "src/pattern/conversion/nicknames.ts": "allow" }`, `shell`: `npm test*`, `npx vitest*`, `npm run typecheck*`, `npx eslint*`, `git diff*`, `git status*`
- Заборона на тестову теку дослівно: `"*": "deny"` у `edit` забороняє правки в усіх тестових файлах; оновлення єдиного `recorded bug` твердження переглянуто й виконано вручну у дифі перед комітом
- Ізоляція: `git worktree add -b lab4/change "C:\Users\Artur\OneDrive\Робочий стіл\Agent Engineering\lab4-change-tree" 244d65a8b32aba2d19c3a79d9d2a55c1abf646d1` · `git status` основного checkout після прогону: чистий (`MAIN_CHECKOUT_STATUS=[]`, `HEAD=244d65a`)

## 5. Перегляд дифа
Хто і чим: ручний перегляд `git diff` рядок за рядком до запуску тестів + статичний контроль `tsc --noEmit` і `npx eslint ./src`
Що виправлено за зауваженнями: збережено мінімальний диф (`+1 / -1` у реалізації) без зміни сигнатури `resolveNickname`, без додавання залежностей і без редагування `package.json`/`package-lock.json`.
Що відкинуто і чому: відкинуто варіант переписати `NICKNAMES` на `Map<string, string>` або `Object.create(null)`, бо `Object.prototype.hasOwnProperty.call(NICKNAMES, key)` дає менший диф в один рядок, не змінює ініціалізацію константи та гарантує тривіальний безконфліктний `git revert`.

## 6. Кінцевий стан форка
Зміна лишається на гілці `lab4/change` (`2ff5e0b`), виконаний відкот — доказом на окремій гілці `lab4/rollback-drill` (`d60e924`), а гілка `main` форка лишається на коміті характеризаційних тестів (`244d65a`).
