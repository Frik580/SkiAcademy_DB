# CA-SEC-08B — обновление Vite и React Router, loopback для dev-сервера

**Дата** 30.12.2026. **База** `932102db89096686007e0399eab5ccd85f6f3f66`. **Ветка** `fix/ca-sec-08b-frontend-dev-server`.

**WINDOWS_VERIFIED · macOS пройдена.** Блокирующих расхождений между платформами нет. Изменение закрывает два P1 из [CA-SEC-08A](CA-SEC-08A-SECURITY_ASSESSMENT.md) в исходном коде. Публичный сайт получит исправление React Router только после отдельного выпуска Hosting.

## Что изменено

| Advisory                                                                                | Изменение                                                                                                                                                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Vite — GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)         | `vite` 6.4.5 → 6.4.6. `npm run dev` слушает только localhost. Доступ из локальной сети включает отдельная команда `npm run dev:lan`.                               |
| [React Router — GHSA-x8j4-g9rr-8j87](https://github.com/advisories/GHSA-x8j4-g9rr-8j87) | `react-router-dom` и `react-router` 7.18.2 → 7.18.5. В `e2e/auth-smoke.spec.ts` добавлены проверки refresh, fallback, query/hash, истории и перенаправлений гостя. |

В корневом lock-файле изменились только эти три пакета. Lock-файл Functions не менялся.

## Приёмка на macOS

macOS 26.6 arm64, Node.js 22.24.0, npm 10.9.9.

| Проверка                                          | Результат                                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| TypeScript и ESLint                               | PASS, 0 ошибок                                                                               |
| Сборки Production и Staging, `check:initial-load` | PASS, 241.2 и 244.7 KiB gzip при лимите 250 KiB                                              |
| Vitest                                            | PASS, 4 442 теста приложения, 463 shared-domain, 1 802 Functions                             |
| Firebase integration на demo-эмуляторах           | PASS, 31 тест                                                                                |
| Playwright smoke                                  | PASS, 23 из 23                                                                               |
| Обёртки и манифесты тестов                        | PASS, 43 из 43. Первый прогон с ограниченными правами на управление процессами дал 41 из 43. |
| `dev` и `dev:lan`                                 | PASS, loopback по умолчанию, wildcard по явной команде, HMR работает                         |

`npm audit` по корню: 38 → 35 записей, critical 3 → 2, high 5 → 4. С `--omit=dev`: 8 → 6, critical 1 → 1, high 1 → 0. Functions без изменений. Новых advisory нет.

## Приёмка на Windows

Владелец проекта сообщил итог 30.12.2026: **WINDOWS_VERIFIED**, блокирующих расхождений нет. Проверялся тот же кандидат из шести файлов. Журналы Windows-прогона в репозиторий не переданы, поэтому числа по отдельным проверкам здесь не приводятся.

Приёмка выявила ошибку в `RESTORE-ON-WINDOWS.md` из пакета переноса: перед `npm run test:unit` не хватало сборки Functions. Тесты `dataResetAdapters` и `dataResetLiveFixtures` загружают скомпилированный код из `functions/lib`, а в чистом checkout этого каталога нет. На macOS без него падают 11 тестов Functions из 1 802, после сборки проходят все. Правильный порядок для чистого checkout:

```powershell
npm ci --no-audit
npm --prefix functions ci --no-audit
npx playwright install chromium
npm run lint
npm run build:prod
npm run check:initial-load
npm run build:staging
npm run check:initial-load
npm run build:functions
npm run test:unit
npm run test:manifest:unit
npm run test:integration
npm run test:e2e:smoke
```

## Неблокирующие замечания

В рамках CA-SEC-08B эти пункты не исправляются.

| Замечание                                                                                      | Оценка                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/publicHomeCache.test.ts` нестабилен                                                | Тест и проверяемый модуль в CA-SEC-08B не менялись. Причина не установлена.                                                                                       |
| `functions/src/observability/callableTrace.test.ts` превышает таймаут при высокой нагрузке CPU | Тест и код Functions в CA-SEC-08B не менялись.                                                                                                                    |
| Предупреждения Git о CRLF на Windows                                                           | Касаются окончаний строк в рабочей копии.                                                                                                                         |
| Размеры сборки и итоги `npm audit` отличаются между платформами                                | Допустимо. Для размера действует лимит `check:initial-load`, для аудита — отсутствие двух закрытых P1. Итоги аудита зависят и от даты обновления базы advisories. |

## Влияние на выпуск

| Область                                              | Требуется                          |
| ---------------------------------------------------- | ---------------------------------- |
| Hosting                                              | Да, отдельным разрешённым выпуском |
| Functions, Rules, индексы, IAM, миграции, расписания | Нет                                |

Staging и Production в рамках CA-SEC-08B не менялись. Остальные находки CA-SEC-08A с приоритетами P2 и P3 остаются открытыми.
