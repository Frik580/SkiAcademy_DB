# CA-OPS-01 — Production Deployment Simplification

Дата: 2026-12-19. Production `ski-school-8f3ca`. Issue [#262](https://github.com/Frik580/SkiAcademy_DB/issues/262). Ветка `feat/ca-ops-01-production-release-simplification`. В рамках задачи Production не изменялся: выполнялись только чтения (`deploy:prod:plan`). Связано: [Deploy Guard 07H-01](ca-sec-07h-01-production-deploy-guard.md), [CA-LAUNCH-03A](ca-launch-03a-production-release-readiness.md), [provenance](../deployment-provenance.md).

## 1. Итог

Стандартный выпуск — одна команда `npm run deploy:prod` и одно подтверждение владельца вводом `DEPLOY` в его терминале. Runner сам читает Production, вычисляет минимальный объём выпуска, собирает evidence, пишет approval bundle, передаёт digest guard'у и ведёт журнал. Deploy Guard (07H-01) остаётся единственным исполнителем записи и проверяет тот же формат bundle, что и раньше. Ни одна существующая проверка не удалена.

## 2. Аудит: что было необходимой защитой, а что следствием архитектуры

| Ограничение до CA-OPS-01 | Класс | Решение |
| --- | --- | --- |
| Approval привязан к SHA, project, scope, фазам, baseline, TTL ≤ 1 ч, digest каждого evidence | необходимая защита | сохранено без изменений; bundle теперь пишет runner |
| Digest передаётся «отдельным каналом» (`CARVE_APPROVAL_SHA256`) | способ доказать решение владельца | заменено: подтверждение только в интерактивном TTY, в CI и средах агентов отклоняется; digest передаётся in-process |
| Ручные evidence `compatibility`, `rollback`, `candidateReview`, `transitionOrder`, `iam` | ручная организация процесса | автоматизированы из реальных чтений (§6) |
| Каждая Function в каждом выпуске (`approved.size === ids.length`, `SKIP` только при live SHA = SHA выпуска) | следствие архитектуры | selective deploy при доказанной изоляции (§4) |
| Один SHA на весь fleet в проверках | следствие архитектуры | каждая Function проверяется по своему ожидаемому SHA |
| `indexDelta` всегда `[]` | следствие архитектуры | управляемая фаза `indexes` (§5) |
| Запрет DELETE/recreation Functions, IAM-записей, Scheduler DELETE, посторонних ресурсов | необходимая защита | сохранено; planner блокирует такие планы до сборки |
| Live gate до и после каждой фазы, проверка revision/image/SA/labels/Eventarc/Scheduler/invoker | необходимая защита | сохранено, расширено на смешанные SHA |
| Rollback вне runner'а, вручную по runbook | ручная организация | `deploy:prod:rollback` с readback (§8) |
| Partial release требовал ручной сверки и нового bundle | ручная организация | журнал и `deploy:prod:complete` (§8) |

## 3. Команды

| Команда | Что делает | Изменение семантики |
| --- | --- | --- |
| `deploy:prod` | планирует и выпускает всё, что отличается от Production | **было** только Hosting (`hosting:prod`) |
| `deploy:prod:plan` | read-only план, сохраняется в `~/.carve-release/ski-school-8f3ca/plans/` | новая |
| `deploy:prod:full` | все управляемые компоненты: все Functions PATCH, оба набора Rules, Hosting, недостающие LIVE-индексы | теперь через planner и автоматический bundle |
| `deploy:prod:complete` | продолжает прерванный выпуск по журналу | **было** completion scope внешнего approval |
| `deploy:prod:rollback` | откат журналированного выпуска; `-- --release-pins` снимает закрепление трафика | новая |
| `deploy:hosting:prod` | только Hosting (DEPLOY или SYNC clone) | новая |
| `deploy:functions:prod` | только Functions, выборочно; `-- --function a,b` сужает объём | **было** весь fleet |
| `deploy:rules:prod` | Firestore и Storage Rules, только изменившиеся | **было** только Firestore Rules |
| `deploy:indexes:prod` | Production-индексы; `-- --allow-index-deletion <name>` для удаления | новая |

Обратная совместимость: если задан `CARVE_PRODUCTION_APPROVAL` (или `CARVE_APPROVAL_SHA256`), команды выполняют прежний внешний approval-выпуск без изменений: `deploy:prod`/`deploy:hosting:prod` → `hosting:prod`, `deploy:functions:prod` → `functions:prod`, `deploy:rules:prod` → `rules:prod`, `deploy:prod:full` → `full:prod`, `deploy:prod:complete` → `completion:prod`. Ключи `node scripts/runReleaseCommand.mjs <key>` и `functions/package.json deploy:prod` не менялись. Активный CA-LAUNCH-03B с внешним bundle продолжает работать.

## 4. Анализ изменений и выборочный Functions deploy

Planner сравнивает **фактическое** состояние Production с кандидатом, а не последний коммит:

- **Functions.** Для каждой Function берётся её live `commit_sha`. Fingerprint (`scripts/release/functionsFingerprint.mjs`) вычисляется из Git-дерева этого коммита и кандидата: export-оператор в `functions/src/index.ts`, все используемые им top-level объявления, все top-level побочные эффекты, транзитивное замыкание импортов по blob id, общие входы сборки (`functions/package*.json`, tsconfig, `packages/shared-domain`, секция `functions` в `firebase.json`, корневой `package.json` без `scripts`, генератор provenance), запись манифеста, профиль и глобальные ключи манифеста. Равные fingerprint → `SKIP` с сохранением своего SHA. Неразрешимый импорт, недоступный коммит, dirty или неизвестная provenance → `PATCH`.
- **Hosting.** Live `build-info.json` обоих сайтов. Изменение клиентских путей между live SHA и кандидатом → `DEPLOY`; совпадает primary, но не `carveacademy` → `SYNC` (только clone).
- **Rules.** Содержимое live ruleset против файла (с нормализацией окончаний строк).
- **Indexes.** Live composite против LIVE-набора репозитория (§5), с нормализацией неявного `__name__` как в firebase-tools.
- **Удаления и переименования** (live Function вне манифеста), IAM/identity-ключи манифеста, смена типа триггера, профиль/Node, определения Scheduler/Eventarc → `BLOCKED` с причиной.
- **Миграции** (пути `migration`/`backfill`) → CRITICAL и отдельная фраза `MIGRATION`; runner миграции не запускает.

`--function` только сужает объём. Выбор, разделяющий общее изменение (общий изменённый модуль или общий вход сборки), блокируется (`SPLIT_SHARED_CHANGE`). Отложенные Functions фиксируются в approval (`deferredFunctions`).

Guard: новый scope `release`. Firebase CLI получает `--only functions:<targets>`; `plan()` требует ровно утверждённые цели; `endpoint()` отклоняет любую операцию, не совпадающую с approval; после выпуска каждая Function проверяется против своего ожидаемого SHA (`SKIP` — baseline SHA и неизменная revision, цели — SHA выпуска). `SKIP` чужого SHA допустим только в scope `release` и только с evidence `isolation`, где fingerprint live-коммита равен fingerprint кандидата.

Проверено на реальном репозитории: разрыв `9264bf5b → 2d63882b` (Kaspi QR) даёт 4 Functions — `protectedImages` и три, импортирующие общий `mediaTypePolicy.ts`, — вместо 67.

## 5. Индексы

- `scripts/release/testOnlyIndexes.json` — явный реестр трёх TEST-only индексов (`notifications` ×2, `activity_logs`). Тест сверяет его с `firestore.indexes.json`.
- Delta = LIVE-набор − live. Фаза `indexes` идёт первой: создаёт индексы через Firestore Admin API, ждёт `READY` (по умолчанию до 30 мин), затем выпускается зависимый код.
- `validatePlan` пересчитывает LIVE-набор из файлов и отклоняет любой TEST-only или неканонический индекс. Gate каждой следующей фазы, включая дочерний процесс Functions, принимает только новые индексы, совпадающие с утверждённой delta.
- Live-индексы вне репозитория сохраняются и показываются в плане. Удаление — только `--allow-index-deletion <name>` + фраза `DELETE <n> INDEXES` (CRITICAL).
- Single-field `fieldOverrides` автоматически не управляются: их изменение блокирует план.

## 6. Approval и evidence

| Evidence | Как получено |
| --- | --- |
| `candidateReview` | чистый checkout на кандидате, коммит в `origin/main` (`git fetch`), все GitHub check runs коммита успешны |
| `compatibility` | итог planner'а: риск, причины, отсутствие удаления/IAM/managed-изменений, изоляция SKIP |
| `transitionOrder` | канонический порядок `indexes → functions → firestore → storage → hosting` с обоснованием |
| `rollback` | цели отката из baseline; baseline revisions целевых Functions `Ready`, rulesets сохранены |
| `iam` | метод `automated-iam-check`: обязательные project- и scoped-bindings runtime/builder/service agents, отсутствие deny policy, `actAs` deploy-принципала через `testIamPermissions`; etag сверяется со snapshot |
| `isolation` | fingerprint каждой `SKIP`-Function с чужим SHA |
| `newFunctionsRollback` | для CREATE: автоматического отката нет, подтверждается фразой `CREATE` |

Approval: TTL 60 мин с момента подтверждения, привязка к SHA, проекту, baseline (включая digest плана), операциям, фазам и подтверждению. Bundle лежит в `~/.carve-release/ski-school-8f3ca/releases/<id>/`, вне репозитория. Guard перечитывает его перед каждой фазой и сравнивает с исходным.

Подтверждение: `confirmOwner` требует интерактивный TTY и отклоняет окружения `CI`, `GITHUB_ACTIONS`, `CLAUDECODE`, `CODEX_SANDBOX`, `CURSOR_AGENT`. Агент не может подтвердить выпуск сам.

**Изменение контракта для владельца:** метод IAM `automated-iam-check` добавлен к `troubleshooter` и `owner-approved-alternative`. Он проверяет те же обязательные grants, что и initial baseline 07H, но не вычисляет inherited allow полностью; deny проверяется на уровне проекта и косвенно через `testIamPermissions` вызывающего. Это осознанная замена ручного Troubleshooter для штатных выпусков, видимая в плане перед `DEPLOY`.

## 7. Уровни риска

| Уровень | Примеры | Подтверждение |
| --- | --- | --- |
| STANDARD | Hosting DEPLOY/SYNC, PATCH существующих Functions | `DEPLOY` |
| ELEVATED | Rules, новые индексы, общие входы сборки, новая eventarc-Function | `DEPLOY`; для CREATE дополнительно `CREATE` |
| CRITICAL | удаление индексов, миграции | `DEPLOY` + `DELETE <n> INDEXES` / `MIGRATION` |
| CRITICAL, блокируется | IAM, удаление/переименование Functions, смена типа триггера | runner не выполняет; отдельная процедура CA-SEC |

Наблюдение после выпуска: STANDARD 5 мин, ELEVATED 15, CRITICAL 30 (`--observe <мин>` переопределяет).

## 8. Журнал, продолжение и rollback

Журнал `journal.jsonl`: план, approval (путь и digest), начало и проверка каждой фазы, итог.

Каждый запуск пишет журнал в свой каталог `~/.carve-release/ski-school-8f3ca/releases/<id>`. Указатель `latest` перемещается только после подтверждения владельцем; выпуск без подтверждения и снятие закреплений (`pins/<id>`) его не трогают. Параллельный запуск блокирует `release.lock`; lock процесса, которого уже нет (Ctrl+C, закрытый терминал), заменяется автоматически.

`deploy:prod:complete`: тот же SHA кандидата; drift-проверка (каждый live-ресурс равен baseline или результату этого выпуска, иначе `DRIFT` и остановка); повторное планирование от live-состояния, поэтому выполняются только незавершённые операции. Подтверждение переиспользуется, только если остаток — подмножество подтверждённого плана и исходный approval действует ещё ≥ 5 мин; срок не продлевается. Иначе — новое подтверждение.

`deploy:prod:rollback`: порядок Hosting → Functions → Rules. Hosting — `firebase hosting:clone <site>:@<baseline version> <site>:live`, Functions — 100% трафика на baseline revision (Cloud Run API), Rules — release на baseline ruleset. Для выпуска, завершённого через `complete`, откат охватывает всю цепочку `continuationOf` и возвращает к baseline первого выпуска. Functions — PATCH полного ресурса Cloud Run Service с его `etag`, меняется только `traffic`. Подтверждение `ROLLBACK`. Статус `ROLLBACK_VERIFIED` только после чтения Production обратно, иначе `ROLLBACK_INCOMPLETE`. Атомарного отката нет; данные не восстанавливаются; созданные индексы и новые Functions остаются. Закреплённый трафик блокирует следующий выпуск этих Functions (`PINNED_TRAFFIC`) до `deploy:prod:rollback -- --release-pins`.

## 9. Post-deploy verification

Gate'ы guard'а после каждой фазы, затем: live-состояние равно approval (SHA и revision каждой Function, build-info обоих сайтов, Rules), повторный план `NO_CHANGES` для `deploy:prod`/`full`, smoke `/` на `ski-school-8f3ca.web.app`, `carveacademy.web.app`, `carve.academy`, окно наблюдения Cloud Logging: новые сигнатуры `ERROR+`/5xx затронутых сервисов против такого же окна до выпуска. Итог печатается одним блоком и пишется в журнал.

## 10. Известные ограничения

- Изменения определений Scheduler/Eventarc, профилей runtime, Node и IAM по-прежнему требуют отдельного перехода guard'а: live gate сверяет live-ресурсы с манифестом кандидата до выпуска. Planner блокирует такие планы явно.
- HTTP/callable/scheduled CREATE в normal mode заблокирован (07H-01).
- История uniqueId service agents не переносится между выпусками: используется прежнее допустимое состояние `serviceIdentityWithoutHistoricalUniqueId` для обоих агентов.
- Как и раньше (07H-01 §«границы доверия»), прямой Firebase CLI, gcloud или Console при достаточном IAM обходят runner.
- Rollback не проверялся на реальном Production: в рамках задачи запись запрещена. Сценарии покрыты автоматическими тестами против эмулированного API.

## 11. Проверки

- Автоматические тесты: `tests/unit/productionDeployPlanner.test.ts`, `tests/unit/productionDeployRunner.test.ts` (сценарии: нет изменений, Hosting-only, одна Function, общий модуль, смешанные SHA, Rules, новый индекс, full, частичный сбой, продолжение, rollback с readback и без, истёкший approval, drift baseline, расширение scope, удаление без разрешения, TEST-only индексы, legacy-режим, отказ подтверждения агентом). Runner-тесты прогоняют сгенерированный bundle через реальные `readApproval` и `validatePlan`. Legacy-тесты guard'а не изменены по смыслу.
- Реальный read-only `deploy:prod:plan` против Production 19.12: 67/67 Functions на `18d3bb88` признаны эквивалентными кандидату (SKIP), Rules и 70 индексов совпадают, Hosting на `2e787bea` → `DEPLOY` из-за `protectedImageClient.ts`. Это совпадает с ожидаемым остатком CA-LAUNCH-03A/03B.

## 12. Влияние на инфраструктуру

Functions — NO. Hosting — NO. Rules — NO. Indexes — NO. Migration — NO. Settings — NO. Schedulers — NO. Меняется только release tooling в репозитории.
