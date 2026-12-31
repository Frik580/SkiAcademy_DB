# CA-OPS-01 — Production Deployment Simplification

Дата: 2026-12-19. Production `ski-school-8f3ca`. Issue [#262](https://github.com/Frik580/SkiAcademy_DB/issues/262). Ветка `feat/ca-ops-01-production-release-simplification`. В рамках задачи Production не изменялся: выполнялись только чтения (`deploy:prod:plan`). Связано: [Deploy Guard 07H-01](ca-sec-07h-01-production-deploy-guard.md), [CA-LAUNCH-03A](ca-launch-03a-production-release-readiness.md), [provenance](../deployment-provenance.md).

## 1. Итог

Стандартный выпуск — одна команда `npm run deploy:prod` и одно подтверждение владельца вводом `DEPLOY` в его терминале. Runner сам читает Production, вычисляет минимальный объём выпуска, собирает evidence, пишет approval bundle, передаёт digest guard'у и ведёт журнал. Deploy Guard (07H-01) остаётся единственным исполнителем записи и проверяет тот же формат bundle, что и раньше. Ни одна существующая проверка не удалена.

## 2. Аудит: что было необходимой защитой, а что следствием архитектуры

| Ограничение до CA-OPS-01                                                                                    | Класс                             | Решение                                                                                                             |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Approval привязан к SHA, project, scope, фазам, baseline, TTL ≤ 1 ч, digest каждого evidence                | необходимая защита                | сохранено без изменений; bundle теперь пишет runner                                                                 |
| Digest передаётся «отдельным каналом» (`CARVE_APPROVAL_SHA256`)                                             | способ доказать решение владельца | заменено: подтверждение только в интерактивном TTY, в CI и средах агентов отклоняется; digest передаётся in-process |
| Ручные evidence `compatibility`, `rollback`, `candidateReview`, `transitionOrder`, `iam`                    | ручная организация процесса       | автоматизированы из реальных чтений (§6)                                                                            |
| Каждая Function в каждом выпуске (`approved.size === ids.length`, `SKIP` только при live SHA = SHA выпуска) | следствие архитектуры             | selective deploy при доказанной изоляции (§4)                                                                       |
| Один SHA на весь fleet в проверках                                                                          | следствие архитектуры             | каждая Function проверяется по своему ожидаемому SHA                                                                |
| `indexDelta` всегда `[]`                                                                                    | следствие архитектуры             | управляемая фаза `indexes` (§5)                                                                                     |
| Запрет DELETE/recreation Functions, IAM-записей, Scheduler DELETE, посторонних ресурсов                     | необходимая защита                | сохранено; planner блокирует такие планы до сборки                                                                  |
| Live gate до и после каждой фазы, проверка revision/image/SA/labels/Eventarc/Scheduler/invoker              | необходимая защита                | сохранено, расширено на смешанные SHA                                                                               |
| Rollback вне runner'а, вручную по runbook                                                                   | ручная организация                | `deploy:prod:rollback` с readback (§8)                                                                              |
| Partial release требовал ручной сверки и нового bundle                                                      | ручная организация                | журнал и `deploy:prod:complete` (§8)                                                                                |

## 3. Команды

| Команда                 | Что делает                                                                                           | Изменение семантики                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `deploy:prod`           | планирует и выпускает всё, что отличается от Production                                              | **было** только Hosting (`hosting:prod`)     |
| `deploy:prod:plan`      | read-only план, сохраняется в `~/.carve-release/ski-school-8f3ca/plans/`                             | новая                                        |
| `deploy:prod:full`      | все управляемые компоненты: все Functions PATCH, оба набора Rules, Hosting, недостающие LIVE-индексы | теперь через planner и автоматический bundle |
| `deploy:prod:complete`  | продолжает прерванный выпуск по журналу; если выпущено всё, только проверяет и наблюдает (§14)       | **было** completion scope внешнего approval  |
| `deploy:prod:rollback`  | откат журналированного выпуска; `-- --release-pins` снимает закрепление трафика                      | новая                                        |
| `deploy:hosting:prod`   | только Hosting (DEPLOY или SYNC clone)                                                               | новая                                        |
| `deploy:functions:prod` | только Functions, выборочно; `-- --function a,b` сужает объём                                        | **было** весь fleet                          |
| `deploy:rules:prod`     | Firestore и Storage Rules, только изменившиеся                                                       | **было** только Firestore Rules              |
| `deploy:indexes:prod`   | Production-индексы; `-- --allow-index-deletion <name>` для удаления                                  | новая                                        |

Обратная совместимость: если задан `CARVE_PRODUCTION_APPROVAL` (или `CARVE_APPROVAL_SHA256`), команды выполняют прежний внешний approval-выпуск без изменений: `deploy:prod`/`deploy:hosting:prod` → `hosting:prod`, `deploy:functions:prod` → `functions:prod`, `deploy:rules:prod` → `rules:prod`, `deploy:prod:full` → `full:prod`, `deploy:prod:complete` → `completion:prod`. Ключи `node scripts/runReleaseCommand.mjs <key>` и `functions/package.json deploy:prod` не менялись. Активный CA-LAUNCH-03B с внешним bundle продолжает работать.

## 4. Анализ изменений и выборочный Functions deploy

Planner сравнивает **фактическое** состояние Production с кандидатом, а не последний коммит:

- **Functions.** Для каждой Function берётся `commit_sha` её ревизии Cloud Run, а не метка самой Function: метка меняется, даже если Cloud Run ревизию не принял. Расхождение видно в плане строкой `labelled … but runs …`. Fingerprint (`scripts/release/functionsFingerprint.mjs`) вычисляется из Git-дерева этого коммита и кандидата: export-оператор в `functions/src/index.ts`, все используемые им top-level объявления, все top-level побочные эффекты, транзитивное замыкание импортов по blob id, общие входы сборки (`functions/package*.json`, tsconfig, `packages/shared-domain`, секция `functions` в `firebase.json`, корневой `package.json` без `scripts`, генератор provenance), запись манифеста, профиль и глобальные ключи манифеста. Равные fingerprint → `SKIP` с сохранением своего SHA. Неразрешимый импорт, недоступный коммит, dirty или неизвестная provenance → `PATCH`.
- **Hosting.** Live `build-info.json` обоих сайтов. Изменение клиентских путей между live SHA и кандидатом → `DEPLOY`; совпадает primary, но не `carveacademy` → `SYNC` (только clone).
- **Rules.** Содержимое live ruleset против файла (с нормализацией окончаний строк).
- **Indexes.** Live composite против LIVE-набора репозитория (§5), с нормализацией неявного `__name__` как в firebase-tools.
- **Удаления и переименования** (live Function вне манифеста), IAM/identity-ключи манифеста, смена типа триггера, профиль/Node, определения Scheduler/Eventarc → `BLOCKED` с причиной.
- **Миграции** (пути `migration`/`backfill`) → CRITICAL и отдельная фраза `MIGRATION`; runner миграции не запускает.

`--function` только сужает объём. Выбор, разделяющий общее изменение (общий изменённый модуль или общий вход сборки), блокируется (`SPLIT_SHARED_CHANGE`). Отложенные Functions фиксируются в approval (`deferredFunctions`).

Guard: новый scope `release`. Firebase CLI получает `--only functions:<targets>`; `plan()` требует ровно утверждённые цели; `endpoint()` отклоняет любую операцию, не совпадающую с approval; после выпуска каждая Function проверяется против своего ожидаемого SHA (`SKIP` — baseline SHA и неизменная revision, цели — SHA выпуска). `SKIP` чужого SHA допустим только в scope `release` и только с evidence `isolation`, где fingerprint live-коммита равен fingerprint кандидата.

Проверено на реальном репозитории: разрыв `9264bf5b → 2d63882b` (Kaspi QR) даёт 4 Functions — `protectedImages` и три, импортирующие общий `mediaTypePolicy.ts`, — вместо 67.

**Выпуск частями.** Cloud Run принимает 60 записей в минуту на регион, а Firebase CLI запускает все обновления сразу. 26.12.2026 из-за этого 10 функций из 67 не обновились ([итоги](ca-arch-01-a5-release.md#итоги-production-26122026)). Guard обновляет по 25 Functions; следующая часть начинается через 60 секунд после завершения предыдущей ([`productionBatches.cjs`](../../scripts/productionBatches.cjs)). До 25 Functions выпускаются без пауз. Повторная запись одной Function в том же выпуске по-прежнему запрещена: после отказа нужен `deploy:prod:complete`.

## 5. Индексы

- `scripts/release/testOnlyIndexes.json` — явный реестр TEST-only индексов. С [CA-ARCH-01 A6](ca-arch-01-a6-release.md) он пуст: все индексы репозитория общие для Staging и Production. Защита осталась и проверяется тестом.
- Delta = LIVE-набор − live. Фаза `indexes` идёт первой: создаёт индексы через Firestore Admin API, ждёт `READY` (по умолчанию до 30 мин), затем выпускается зависимый код.
- `validatePlan` пересчитывает LIVE-набор из файлов и отклоняет любой TEST-only или неканонический индекс. Gate каждой следующей фазы, включая дочерний процесс Functions, принимает только новые индексы, совпадающие с утверждённой delta.
- Live-индексы вне репозитория сохраняются и показываются в плане. Удаление — только `--allow-index-deletion <name>` + фраза `DELETE <n> INDEXES` (CRITICAL).
- Single-field `fieldOverrides` автоматически не управляются: их изменение блокирует план.

## 6. Approval и evidence

| Evidence               | Как получено                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `candidateReview`      | чистый checkout на кандидате, коммит в `origin/main` (`git fetch`), все GitHub check runs коммита успешны                                                                                                     |
| `compatibility`        | итог planner'а: риск, причины, отсутствие удаления/IAM/managed-изменений, изоляция SKIP                                                                                                                       |
| `transitionOrder`      | канонический порядок `indexes → functions → firestore → storage → hosting` с обоснованием                                                                                                                     |
| `rollback`             | цели отката из baseline; baseline revisions целевых Functions `Ready`, rulesets сохранены                                                                                                                     |
| `iam`                  | метод `automated-iam-check`: обязательные project- и scoped-bindings runtime/builder/service agents, отсутствие deny policy, `actAs` deploy-принципала через `testIamPermissions`; etag сверяется со snapshot |
| `isolation`            | fingerprint каждой `SKIP`-Function с чужим SHA                                                                                                                                                                |
| `newFunctionsRollback` | для CREATE: автоматического отката нет, подтверждается фразой `CREATE <n> FUNCTIONS <id>`; там же результат проверки выключателя публикации                                                                   |

Approval: TTL 60 мин с момента подтверждения, привязка к SHA, проекту, baseline (включая digest плана), операциям, фазам и подтверждению. Bundle лежит в `~/.carve-release/ski-school-8f3ca/releases/<id>/`, вне репозитория. Guard перечитывает его перед каждой фазой и сравнивает с исходным.

Подтверждение: `confirmOwner` требует интерактивный TTY и отклоняет окружения `CI`, `GITHUB_ACTIONS`, `CLAUDECODE`, `CODEX_SANDBOX`, `CURSOR_AGENT`. Агент не может подтвердить выпуск сам.

**Изменение контракта для владельца:** метод IAM `automated-iam-check` добавлен к `troubleshooter` и `owner-approved-alternative`. Он проверяет те же обязательные grants, что и initial baseline 07H, но не вычисляет inherited allow полностью; deny проверяется на уровне проекта и косвенно через `testIamPermissions` вызывающего. Это осознанная замена ручного Troubleshooter для штатных выпусков, видимая в плане перед `DEPLOY`.

## 7. Уровни риска

| Уровень               | Примеры                                                              | Подтверждение                                                    |
| --------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------- |
| STANDARD              | Hosting DEPLOY/SYNC, PATCH существующих Functions                    | `DEPLOY`                                                         |
| ELEVATED              | Rules, новые индексы, общие входы сборки, утверждённый переход парка | `DEPLOY`; для перехода дополнительно `CREATE <n> FUNCTIONS <id>` |
| CRITICAL              | удаление индексов, миграции                                          | `DEPLOY` + `DELETE <n> INDEXES` / `MIGRATION`                    |
| CRITICAL, блокируется | IAM, удаление/переименование Functions, смена типа триггера          | runner не выполняет; отдельная процедура CA-SEC                  |

Наблюдение после выпуска: STANDARD 5 мин, ELEVATED 15, CRITICAL 30 (`--observe <мин>` переопределяет). С `--observe 0` выпуск не считается проверенным и получает `OBSERVATION_INCOMPLETE`.

## 8. Журнал, продолжение и rollback

Журнал `journal.jsonl`: план, approval (путь и digest), начало и проверка каждой фазы, итог.

Каждый запуск пишет журнал в свой каталог `~/.carve-release/ski-school-8f3ca/releases/<id>`. Указатель `latest` перемещается только после подтверждения владельцем; выпуск без подтверждения и снятие закреплений (`pins/<id>`) его не трогают. Параллельный запуск блокирует `release.lock`; lock процесса, которого уже нет (Ctrl+C, закрытый терминал), заменяется автоматически.

`deploy:prod:complete`: тот же SHA кандидата; drift-проверка (каждый live-ресурс равен baseline или результату этого выпуска, иначе `DRIFT` и остановка); повторное планирование от live-состояния, поэтому выполняются только незавершённые операции. Если все фазы уже выпущены, команда ничего не выпускает и подтверждения не запрашивает (§14). Подтверждение переиспользуется, только если остаток — подмножество подтверждённого плана и исходный approval действует ещё ≥ 5 мин; срок не продлевается. Иначе — новое подтверждение.

`deploy:prod:rollback`: порядок Hosting → Functions → Rules. Hosting — `firebase hosting:clone <site>:@<baseline version> <site>:live`, Functions — 100% трафика на baseline revision (Cloud Run API), Rules — release на baseline ruleset. Для выпуска, завершённого через `complete`, откат охватывает всю цепочку `continuationOf` и возвращает к baseline первого выпуска. Functions — PATCH полного ресурса Cloud Run Service с его `etag`, меняется только `traffic`. Подтверждение `ROLLBACK`. Статус `ROLLBACK_VERIFIED` только после чтения Production обратно, иначе `ROLLBACK_INCOMPLETE`. Атомарного отката нет; данные не восстанавливаются; созданные индексы и новые Functions остаются. Закреплённый трафик блокирует следующий выпуск этих Functions (`PINNED_TRAFFIC`) до `deploy:prod:rollback -- --release-pins`.

## 9. Post-deploy verification

Gate'ы guard'а после каждой фазы, затем: live-состояние равно approval (SHA и revision каждой Function, build-info обоих сайтов, Rules), повторный план `NO_CHANGES` для `deploy:prod`/`full`, smoke `/` на `ski-school-8f3ca.web.app`, `carveacademy.web.app`, `carve.academy`, окно наблюдения Cloud Logging: новые сигнатуры `ERROR+`/5xx затронутых сервисов против такого же окна до выпуска. Итог печатается одним блоком и пишется в журнал. Повторы, итоговые статусы и восстановление — §14.

## 10. Известные ограничения

- Изменения определений Scheduler/Eventarc, профилей runtime, Node и IAM по-прежнему требуют отдельного перехода guard'а: live gate сверяет live-ресурсы с манифестом кандидата до выпуска. Planner блокирует такие планы явно. Для профиля runtime переход описан в [разделе 15](#15-переход-памяти-chatmessagesstream-256--512-миб).
- Любой CREATE в обычном выпуске заблокирован. Единственный путь — переход из раздела 13. До CA-PERF-02 planner пропускал CREATE eventarc-Function, но такой выпуск останавливался бы уже после создания, на проверке `run.invoker`; теперь он отклоняется до записи.
- История uniqueId service agents не переносится между выпусками: используется прежнее допустимое состояние `serviceIdentityWithoutHistoricalUniqueId` для обоих агентов.
- Как и раньше (07H-01 §«границы доверия»), прямой Firebase CLI, gcloud или Console при достаточном IAM обходят runner.
- Rollback не проверялся на реальном Production: в рамках задачи запись запрещена. Сценарии покрыты автоматическими тестами против эмулированного API.
- Изменение клиентской зависимости в корневом `package.json` (React Router, Vite) даёт `PATCH` всех Functions, хотя их код не меняется. Fingerprint включает этот файл целиком, кроме `scripts`: Functions объявляют зависимость `alpine-glide-bookings: file:..`. Проверено на `6c98949e → 51cba653`: из общих входов изменился только корневой `package.json`, а собранные `functions/lib` и `functions/shared-domain` совпали байт в байт, кроме файла provenance. Лишний выпуск безопасен, поэтому правило не менялось; сузить его можно только отдельным решением владельца.

## 11. Проверки

- Автоматические тесты: `tests/unit/productionDeployPlanner.test.ts`, `tests/unit/productionDeployRunner.test.ts` (сценарии: нет изменений, Hosting-only, одна Function, общий модуль, смешанные SHA, Rules, новый индекс, full, частичный сбой, продолжение, rollback с readback и без, истёкший approval, drift baseline, расширение scope, удаление без разрешения, TEST-only индексы, legacy-режим, отказ подтверждения агентом). Runner-тесты прогоняют сгенерированный bundle через реальные `readApproval` и `validatePlan`. Legacy-тесты guard'а не изменены по смыслу.
- Реальный read-only `deploy:prod:plan` против Production 19.12: 67/67 Functions на `18d3bb88` признаны эквивалентными кандидату (SKIP), Rules и 70 индексов совпадают, Hosting на `2e787bea` → `DEPLOY` из-за `protectedImageClient.ts`. Это совпадает с ожидаемым остатком CA-LAUNCH-03A/03B.

## 12. Влияние на инфраструктуру

Functions — NO. Hosting — NO. Rules — NO. Indexes — NO. Migration — NO. Settings — NO. Schedulers — NO. Меняется только release tooling в репозитории.

## 13. Переход парка 67 → 69 (CA-PERF-02)

Статус: **DONE**. Переход выполнен 22.12.2026 на `57789455` со второй попытки. Раздел описывает выполненный переход; сейчас `pending = null`, команда `--transition ca-perf-02` отклоняется (`UNKNOWN_TRANSITION`). Итоги выпуска — [CA-PERF-02, раздел 12](../performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production).

### Инвентарь Production после перехода

| Ресурс                        | Значение (чтение 22.12.2026)                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| Functions и сервисы Cloud Run | 69 и 69: 46 HTTP, 15 Eventarc, 8 Scheduler; все `ACTIVE`, `57789455`, runtime `carve-functions-runtime` |
| Eventarc `eur3`               | 15, все от runtime                                                                                      |
| Scheduler                     | 8 `ENABLED`, OIDC от runtime, адреса `run.app`                                                          |
| `run.invoker`                 | 23 приватных сервиса — только runtime; 46 HTTP — `allUsers`, как до перехода                            |
| Метрики и политики            | 2 и 4, только CA-PERF-02; каналов уведомлений 0                                                         |

### Почему обычный выпуск останавливается

В [`productionIdentity.json`](../../scripts/productionIdentity.json) 69 Functions, в Production 67. Было три независимых отказа:

1. Planner запрещает создавать Function по расписанию (`GUARD_CREATE_INVOKER`).
2. Guard требовал полный состав парка даже для выпуска только Hosting или Rules.
3. После создания guard проверяет, что runtime может вызывать новый приватный сервис. Firebase CLI не выдаёт это право триггеру Firestore, а дочерний процесс запрещает любую запись IAM.

### Что разрешено

[`productionTransition.cjs`](../../scripts/productionTransition.cjs) во время выпуска содержал один закреплённый переход `ca-perf-02`; сейчас `pending = null`. Имена берутся только из этого файла, параметром их задать нельзя.

| Ресурс                                    | Точное значение                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Function `scheduledReconcilePublicHome`   | Gen 2, `us-central1`, profile 6                                                                                                                                          |
| Function `syncPublicHomeInstructorRating` | Gen 2, `us-central1`, profile 4                                                                                                                                          |
| Cloud Run                                 | два приватных сервиса с теми же именами в нижнем регистре                                                                                                                |
| Scheduler                                 | `firebase-schedule-scheduledReconcilePublicHome-us-central1`, каждые 30 минут, UTC, OIDC от runtime; адрес и audience — URL `run.app` из manifest, как у остальных задач |
| Eventarc                                  | один триггер в `eur3`, `google.cloud.firestore.document.v1.written`, `instructor_rating_summaries/{id}`, с повтором доставки; создаётся вместе с Function                |
| IAM                                       | runtime → `roles/run.invoker`, только на двух новых сервисах                                                                                                             |

Проектные роли, `allUsers`, новые учётные записи, изменение существующих Functions, Rules, Hosting и индексов в переход не входят. Проверки CI, IAM, инвентаря, identity и секретов выполняются как в обычном выпуске.

Переход отклоняется до записи, если:

- запрошен другой идентификатор, другая область или вместе с ним указана `--function`;
- любая из двух Functions уже существует;
- нужно создать ещё что-либо;
- публикация проекции не выключена явно;
- approval отличается от закреплённого описания хотя бы одним полем.

Адрес задачи Firebase CLI берёт у только что созданной Function: `https://us-central1-ski-school-8f3ca.cloudfunctions.net/scheduledReconcilePublicHome`, без audience. Все задачи Production вызывают URL `run.app` из manifest. Guard переносит адрес и audience на значение manifest только при всех условиях:

- задача названа в `schedulerTargets` перехода (только `scheduledReconcilePublicHome`), список входит в approval;
- операция над этой Function — `CREATE` этого перехода;
- имя задачи — точное имя из manifest;
- исходный адрес — ровно URL `cloudfunctions.net` этой Function в этом проекте и регионе (или уже URL manifest), audience отсутствует или равен ему.

Иначе запись отклоняется (`unexpected Scheduler target`). После переноса задача проходит обычную проверку целиком: расписание, часовой пояс, срок попытки, отсутствие повторов, метод, OIDC-идентичность. Другие задачи, `PATCH` и обычные выпуски не затрагиваются.

### Поведение выпусков

| Состояние Production                            | Hosting, Rules, индексы               | Functions, `deploy:prod`, `full`        |
| ----------------------------------------------- | ------------------------------------- | --------------------------------------- |
| Обе Functions отсутствуют (сразу после слияния) | работают отдельными командами         | `BLOCKED`, в сообщении команда перехода |
| Создана одна                                    | остановлены: `interrupted transition` | `BLOCKED`                               |
| Созданы обе, право вызова не выдано             | остановлены проверкой `run.invoker`   | остановлены ею же                       |
| Переход завершён                                | работают                              | работают                                |

Слияние в `main` поэтому не блокирует срочный выпуск Hosting или Rules, но до перехода нельзя выпустить исправление Functions. Если нужна возможность такого исправления, слияние и переход планируются на один день.

### Порядок

Все команды запускает владелец в своём терминале, на чистом checkout коммита из `main` с успешным CI.

1. Выключить публикацию. Команда создаёт `public_read_model_state/home` с `enabled: false`; без этого документа первое же событие опубликовало бы каталог.

   ```powershell
   npm run public-home -- disable --project ski-school-8f3ca --apply
   ```

2. Посмотреть план. В нём должны быть ровно два `CREATE`, ноль `PATCH`.

   ```powershell
   npm run deploy:prod:plan -- --transition ca-perf-02
   ```

3. Выполнить переход. Фразы: `DEPLOY`, `CREATE 2 FUNCTIONS ca-perf-02` и `MIGRATION`: в кандидате есть код переноса номеров, сам перенос раннер не запускает.

   ```powershell
   npm run deploy:functions:prod -- --transition ca-perf-02
   ```

   Внутри: baseline → создание двух Functions, задачи и триггера → проверка сборки, revision и identity → выдача двух `run.invoker` с прежним `etag` и чтением обратно → проверка всего парка.

4. Проверить: 69 Functions `ACTIVE`; задача `ENABLED`; в журнале `scheduledReconcilePublicHome` есть запуск с результатом `disabled`; документа `public_read_models/home` нет.
5. Обычный выпуск Functions: `npm run deploy:functions:prod`. Общий код `shared-domain` изменён, поэтому план обновит все 67 прежних Functions (`PATCH`), включая три прежних сигнала. Публикация всё ещё выключена. Rules и Hosting выпускаются только после этого шага: новый клиент без новых Functions не сможет опубликовать номер тренера.
6. Дальше по плану Production из [CA-PERF-02](../performance/ca-perf-02-implementation-and-acceptance.md).
7. Выполнено следующим изменением: `pending = null`. Создавать Functions снова нечем, а их отсутствие снова считается нарушением состава.

### Частично выполненный переход

Автоматического удаления нет: guard запрещает DELETE.

| Что произошло                                | Действие                                                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Сбой до создания                             | устранить причину, `npm run deploy:prod:complete`                                                                                                                                 |
| Сбой после создания из-за кода guard         | `deploy:prod:complete` не поможет: он повторит тот же коммит. Исправить guard отдельным PR, слить, затем удалить созданные Functions и повторить шаги 2–4 с нового коммита `main` |
| Создана одна или обе, но переход не завершён | публикация выключена, гости ничего не замечают. Удалить созданные Functions отдельной утверждённой командой ниже, затем повторить шаги 2–4                                        |
| Переход завершён, нужен отказ от проекции    | оставить Functions, публикация `disable --apply`. Удалять их при коде, где они есть в manifest, нельзя: остановятся выпуски                                                       |

```powershell
npx firebase functions:delete scheduledReconcilePublicHome syncPublicHomeInstructorRating --region us-central1 --project ski-school-8f3ca
```

Команда необратима для этих двух Functions и обходит runner, поэтому нужна отдельная явная санкция владельца. Она удаляет их сервисы, задачу и триггер. Данных в них нет. Перед ней проверить в режиме чтения: прежние 67 Functions не изменены, публикация выключена, документов проекции нет. После неё проверить, что задача и триггер исчезли, а Functions, сервисов Cloud Run, триггеров и задач снова 67 / 67 / 14 / 7.

Фразы подтверждения запрашиваются через интерактивный TTY. Встроенный терминал агента ввод в такой запрос не передаёт: команды с фразами запускать в обычном окне PowerShell.

### Первая попытка в Production

22.12.2026, `1c4826ae`, журнал `~/.carve-release/ski-school-8f3ca/releases/20261221T235718Z-1c4826ae`.

| Шаг                  | Результат                                                                              |
| -------------------- | -------------------------------------------------------------------------------------- |
| 1. `disable --apply` | `enabled: false`                                                                       |
| 2. План              | `READY`, 2 `CREATE`, 0 `PATCH`, 67 `SKIP`                                              |
| 3. Переход           | `PARTIAL_DEPLOYMENT`: `Production guard: Scheduler drift scheduledReconcilePublicHome` |

Состояние после остановки: 69 Functions `ACTIVE`, 69 сервисов, 15 триггеров (новый от runtime), 7 задач — новая не создана, `run.invoker` на двух новых сервисах не выдан, прежние 67 Functions не изменены, Rules и Hosting не выпускались. Причина: адрес задачи от Firebase CLI (`cloudfunctions.net`) не совпал с manifest (`run.app`), guard отклонил запись до отправки. Staging этого не показал: его выпуск не сверяет задачи с manifest, задача Staging создана с адресом `cloudfunctions.net`.

### Вторая попытка в Production

22.12.2026, `57789455`, журнал `20261222T004430Z-57789455`. Функции первой попытки удалены по отдельной санкции владельца, инвентарь 67 / 67 / 14 / 7 проверен. Переход прошёл: 69 / 69 / 15 / 8, задача создана с адресом и audience `run.app`, `run.invoker` выдан только runtime, прежние 67 Functions и IAM проекта не изменены. Плановые сверки до включения публикации — `disabled`.

Строки `result` в журнале нет: причина и процедура — в разделе 14.

### Проверка на Staging

21–22.12.2026, коммит `e66b9500`, выпуск Staging (не этот переход): 67 → 69, триггеров 14 → 15, задач 7 → 8. Подтвердились две особенности Firebase CLI, которые переход закрывает сам:

- Новый триггер с повтором доставки CLI создаёт только после подтверждения. Переход подтверждает его, лишь если это ровно триггер из `productionTransition.cjs`; общий `--force` не используется.
- Сервису задачи по расписанию CLI выдаёт `run.invoker` для runtime, сервису Eventarc — нет. На Staging право выдано вручную по разрешению владельца, в Production его выдаёт шаг 3.

Фактические учётные записи: задача — OIDC от runtime, триггер — от runtime; на обоих сервисах `run.invoker` только у runtime. Ошибок и ответов 403 после выдачи права нет.

### Чего тесты не доказывают

Создание проверено с подменённым API: [`productionTransition.test.ts`](../../tests/unit/productionTransition.test.ts), `productionDeployRunner.test.ts`, `deploymentProduction.test.ts`. Запрос задачи в тесте строит сама функция Firebase CLI `jobFromEndpoint` с адресом, который CLI фактически отправил в Production; без исправления тест падает той же ошибкой. URL нового сервиса совпадает с manifest: проверено на Production после первой попытки (`scheduledreconcilepublichome-sl4d74zvka-uc.a.run.app`). Создание задачи и выдача права подтверждены в Production второй попыткой.

## 13a. Удаление закреплённых Functions (CA-ARCH-01)

`deploy:functions:prod:retire -- --transition <id>` — единственная команда, которая удаляет Functions Production: только закреплённые в `retiring` файла `productionTransition.cjs`. После `ca-arch-01` (69 → 67, 26.12.2026) ничего не закреплено, и команда ничего не удаляет. Проверки, порядок и поведение выпусков — [CA-ARCH-01 A4](ca-arch-01-a4-release.md).

## 14. Наблюдение и итог выпуска

### Причина сбоя 19–22.12.2026

Раннер выпускал ресурсы, проверял фазы и завершался на шаге наблюдения с текстом `An Internal error has occurred. Please try again in a few minutes`. Строки `result` в журнале не было.

| Звено        | Что происходило                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Квота        | `entries:list` без quota project списывается с проекта Firebase CLI `563584335869`: 60 чтений в минуту на всех пользователей CLI. Ответ — `429 RATE_LIMIT_EXCEEDED` |
| Текст ошибки | firebase-tools заменяет любую ошибку с номером своего проекта общим текстом и статусом 500. Настоящий ответ остаётся в `error.original`                             |
| Раннер       | одна ошибка чтения журналов прерывала процесс до записи `result`                                                                                                    |

Проверено 22.12.2026 чтением: без quota project 429 получили 2 запроса из 3, с квотой `ski-school-8f3ca` прошли 3 из 3. Журнал не хранит текст исключения, поэтому для самих выпусков причина установлена по месту обрыва, тексту ошибки и воспроизведению.

К ошибке деплоя это не относится: во всех пяти журналах без итога каждая фаза имеет `phase-verified`.

### Повторы

- Чтение журналов идёт через квоту `ski-school-8f3ca` (`x-goog-user-project`). Новых прав не нужно. Если права на квоту нет, ответ 403 даёт неполный итог, обхода нет.
- Повторяются 429, 5xx, сетевые ошибки, таймаут и ответ не в JSON. Остальные ответы, например 403, не повторяются.
- Задержка растёт от 2 до 60 с со случайным разбросом и не бывает меньше `Retry-After`.
- Бюджет один на весь этап проверки: не больше 20 повторов и 10 минут ожидания. Каждый повтор печатается.
- Ошибки приложения из журналов не повторяются: первая новая сигнатура сразу даёт `OBSERVATION_FAILED`. HTTP-ответ сайта в smoke тоже не повторяется.
- `PASS` возможен, только если последний запрос покрыл всё окно.

### Итоговые статусы

| Статус                                                                      | Что известно                                                         | Что делать                           |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------ |
| `DEPLOYED_AND_VERIFIED`                                                     | выпущено, состояние совпадает, наблюдение пройдено                   | ничего                               |
| `OBSERVATION_INCOMPLETE`                                                    | выпущено и совпадает, наблюдение не завершено или пропущено          | `deploy:prod:complete`               |
| `POST_VERIFICATION_INCOMPLETE`                                              | выпущено, но состояние или smoke прочитать не удалось                | `deploy:prod:complete`               |
| `OBSERVATION_FAILED`                                                        | в журналах Production новые ошибки                                   | разобраться; при необходимости откат |
| `POST_VERIFICATION_FAILED`                                                  | Production отличается от утверждённого или сайт отвечает ошибкой     | разобраться; при необходимости откат |
| `PARTIAL_DEPLOYMENT`, `VERIFICATION_FAILED`, `HOSTING_SYNC_FAILED`          | выпуск остановился в фазе                                            | план, затем `complete` или откат     |
| `PLAN_REJECTED`, `PRECONDITION_FAILED`, `BUILD_FAILED`, `DEPLOYMENT_FAILED` | guard остановил выпуск; фаза и причина в журнале                     | устранить причину                    |
| `FAILED`                                                                    | раннер остановился до первой фазы, ничего не выпущено                | устранить причину, запустить заново  |
| нет `result`                                                                | процесс убит или выключен компьютер; раннер показывает `INTERRUPTED` | `deploy:prod:complete`               |

`*_INCOMPLETE` не означает неудачный деплой: повторный выпуск и откат из-за него не нужны. Код выхода 0 только у `DEPLOYED_AND_VERIFIED` и `NO_CHANGES`.

Запись `result` содержит SHA, утверждённые и проверенные фазы, результат сверки состояния, окно и длительность наблюдения, число успешных запросов, временные ошибки, повторы, причину и следующее действие. Почта, номера и токены из текстов ошибок вырезаются.

Ctrl+C и закрытие терминала во время проверки или наблюдения записывают неполный итог. Ctrl+C во время самой фазы и принудительное завершение итог записать не могут. Оборванная последняя строка журнала чтению не мешает.

### Восстановление

`npm run deploy:prod:complete` запускается на том же коммите с чистым checkout.

1. Drift-проверка. При отличии — `DRIFT`, остановка.
2. Если все фазы проверены guard'ом, выпуск не выполняется, что бы ни показал план. Запросов подтверждения нет.
3. Если единственная незавершённая фаза уже в Production, но её проверка не записана, повторяется та же проверка guard'а, только чтение.
4. Сверка состояния, smoke, наблюдение. Окно начинается с начала выпуска, период сравнения до выпуска не удлиняется. Прошедшая часть читается из журналов, ждать нужно только остаток.
5. В тот же журнал добавляется новый `result`, прежние записи остаются.

`NO_CHANGES` сам по себе итог не подтверждает. Если фазы действительно не выпущены, `complete` работает как раньше (§8).

### Logging недоступен

1. Не выпускать повторно и не откатывать.
2. Прочитать `Reason` и `Logging` в итоге раннера. `HTTP 429` и `HTTP 5xx` — подождать и запустить `complete`. `HTTP 403` — проверить учётную запись Firebase CLI и её права на проект.
3. Проверить чтение журналов отдельно:

   ```powershell
   gcloud logging read "resource.type=cloud_run_revision AND severity>=ERROR" --project ski-school-8f3ca --billing-project ski-school-8f3ca --freshness 1h --limit 5
   ```

4. Журнал выпуска: `~/.carve-release/ski-school-8f3ca/releases/<id>/journal.jsonl`, последняя строка `result`.

### Ручная приёмка

Для выпуска, который проверен вне раннера и не может быть завершён `complete`. Команда не обращается к облаку и журнал не меняет. Рядом с ним создаётся `manual-acceptance-<время>.json`: digest журнала, источники с коммитом и blob, подтверждение владельца и явное `runnerObservation: NOT RECORDED`. Статус `MANUALLY_ACCEPTED`, не `DEPLOYED_AND_VERIFIED`.

Приёмка действует, пока журнал не изменился: более поздний итог или откат важнее. Команда откажет, если выпуск откачен, если фаза не проверена guard'ом, если итог уже есть и он не `*_INCOMPLETE`, или если источник не закоммичен. Подтверждение `ACCEPT <id>` вводит владелец в своём терминале, агенту оно недоступно.

### Выпуски без итога

| Журнал                      | Выпуск          | Фазы               |
| --------------------------- | --------------- | ------------------ |
| `20261219T182457Z-b70cd7ac` | до CA-PERF-02   | Functions, Hosting |
| `20261222T004430Z-57789455` | переход 67 → 69 | Functions          |
| `20261222T070956Z-57789455` | Functions       | Functions          |
| `20261222T075018Z-57789455` | Rules           | Firestore Rules    |
| `20261222T085607Z-57789455` | Hosting         | Hosting            |

`deploy:prod:complete` на этих коммитах **не запускать**: там прежний раннер, он записал бы `DEPLOYED_AND_VERIFIED` по одному `NO_CHANGES`.

Четыре выпуска CA-PERF-02 приняты вручную, источник — [CA-PERF-02, раздел 12](../performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production). Записать приёмку можно после слияния этого изменения, по одной команде на журнал:

```powershell
node scripts/productionDeploy.mjs accept --release 20261222T004430Z-57789455 --source "docs/performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production"
```

```powershell
node scripts/productionDeploy.mjs accept --release 20261222T070956Z-57789455 --source "docs/performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production"
```

```powershell
node scripts/productionDeploy.mjs accept --release 20261222T075018Z-57789455 --source "docs/performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production"
```

```powershell
node scripts/productionDeploy.mjs accept --release 20261222T085607Z-57789455 --source "docs/performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production"
```

Для `20261219T182457Z-b70cd7ac` источник приёмки должен указать владелец.

### Ограничения

- `complete` требует коммит выпуска, поэтому новое поведение доступно только выпускам, сделанным с этим изменением.
- Окно старше 29 дней не проверяется: журналы хранятся 30 дней. Итог остаётся неполным.
- Чтения внутри Deploy Guard не менялись: 429 из общей квоты в них по-прежнему виден как `HTTP 500` и останавливает выпуск. `complete` продолжит его.
- Повторы, неполный итог, `complete` и откат после этого изменения проверены только тестами с подменённым API. На реальном выпуске — `NOT VERIFIED`: сбоев не было.

### Первый выпуск исправленного раннера

Статус: **PASS**. Выпуск `20261222T200910Z-28cfb05c`, `npm run deploy:hosting:prod`, 22.12.2026 UTC, только Hosting ([CA-PERF-03](../performance/ca-perf-03-static-media-optimization.md#10-production)).

| Проверка             | В журнале                                                           |
| -------------------- | ------------------------------------------------------------------- |
| Запись `result`      | есть, `DEPLOYED_AND_VERIFIED`; прежние выпуски обрывались до неё    |
| Фазы                 | подтверждена и проверена `hosting`, клон на `carveacademy` проверен |
| Сверка состояния     | `PASS`, расхождений нет                                             |
| Smoke трёх адресов   | 200                                                                 |
| Наблюдение           | `PASS`, 5 минут, окно покрыто полностью                             |
| Чтение Cloud Logging | 7 успешных запросов, 0 повторов, 0 временных ошибок                 |
| Новые ошибки         | 0, до выпуска тоже 0                                                |

От начала выпуска до итога 8 мин 33 с. Независимая проверка `deploy:verify`: `Hosting MATCH`, `Production Hosting Sync: PASS`.

Промежуточная строка `phase-verified` содержит в `report` значения `VERIFICATION_FAILED` и `verify:clone`. Это рабочий снимок отчёта, снятый до записи итога фазы. На решение раннера он не влияет, в `result` поле `failedPhase` пустое.

## 15. Переход памяти `chatMessagesStream`, 256 → 512 МиБ

Статус: **завершён. На Staging с 29.12.2026, `6f2caa30`, в Production с 29.12.2026, `ce895658`; закрепление снято, `resizing = null`.** Причина — [замер под нагрузкой](ca-perf-05-remaining-staging-release.md#память-chatmessagesstream-под-нагрузкой): 84–95 % из 256 МиБ при 26 потоках, а экземпляр принимает 40.

| Параметр                                                     | Было    | Стало   |
| ------------------------------------------------------------ | ------- | ------- |
| Память                                                       | 256 МиБ | 512 МиБ |
| CPU, `concurrency` 40, `maxInstances` 20, срок 120 с, регион | —       | прежние |
| `minInstances`                                               | 0       | 0       |

До выпуска действовало закрепление. `resizing` в [`productionTransition.cjs`](../../scripts/productionTransition.cjs) называло функцию, параметр, прежнее и новое значение. Отдельной команды нет: память меняет обычный выпуск Functions, план показывает её строкой `FUNCTION_CONFIG` с риском `ELEVATED`.

| Проверка, пока закрепление есть                     | Поведение                                               |
| --------------------------------------------------- | ------------------------------------------------------- |
| Baseline до выпуска, `chatMessagesStream`           | принимает 256 и 512 МиБ                                 |
| Запись и сверка после неё                           | только 512 МиБ                                          |
| Функция не вошла в выпуск                           | остаётся как есть, другие функции выпускаются           |
| Другая функция, другой параметр или другое значение | `GUARD_PROFILE_CHANGE` в плане, отказ до записи в guard |
| Закрепления нет                                     | отказ, как раньше                                       |

Planner теперь сравнивает профиль каждой функции с манифестом коммита, на котором она работает, а не списки профилей целиком. Иначе после выпуска одной функции остальные, оставшиеся на прежнем коммите, блокировали бы план.

**После выпуска** закрепление снято отдельным изменением. Механизм остаётся для следующего перехода, как `pending` и `retiring`. Проверено: guard без закрепления принимает настройки всех 67 функций Production и отказывает той же функции с 256 МиБ; три новых теста падают, если закрепление вернуть.

**Отклонение памяти.** Guard сверяет память с манифестом по двум источникам:

| Что проверяется                                  | Когда                                                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Настройки функций в Cloud Functions              | каждый выпуск, который записывает Functions, до первой записи                                 |
| Память сервиса и обслуживающей ревизии Cloud Run | любой выпуск, для сервисов, которые читает guard: `chatMessagesStream`, расписания и триггеры |

Вторая проверка добавлена по итогам независимого ревью: память, изменённую прямо в Cloud Run, Cloud Functions не показывает. `deploy:prod:plan` настройки Production с манифестом не сравнивает: при отклонении он может ответить `NO_CHANGES`, это не подтверждение памяти.

Если guard нашёл у функции не 512 МиБ, выпуск останавливается до первой записи. Дальше один из двух путей, оба по отдельному разрешению владельца: вручную вернуть 512 МиБ и повторить выпуск или через ревью снова закрепить переход в `resizing`, выпустить функцию и снять закрепление. Ослаблять проверку нельзя.

**Откат:** `deploy:prod:rollback` направляет трафик на прежнюю ревизию, у неё 256 МиБ. Что дальше:

1. Следующий выпуск Functions получит `BLOCKED` с `PINNED_TRAFFIC`, рядом возможен `GUARD_PROFILE_CHANGE`: в Production работает коммит с другим профилем памяти.
2. `--release-pins` возвращает трафик на последнюю ревизию, то есть на выпуск, который только что откатили. Поэтому сначала готовят исправление.
3. Выпустить коммит до перехода памяти нельзя: его манифест ждёт 256 МиБ, и guard остановит выпуск.

**Проверено:** тесты planner'а и guard'а; профили на `b0619a7e`, `c6709fc4` и `fbc239ef` отличаются от нового манифеста только этой памятью. План против Production на `6f2caa30`, 29.12.2026: `READY`, 67 `PATCH`, память показана строкой `FUNCTION_CONFIG`. [Замер на Staging](ca-perf-05-remaining-staging-release.md#повтор-с-512-миб): 46 % из 512 МиБ при 27 потоках.

## 16. Локальное окружение для Hosting (CA-OPS-02)

**Что было.** После перехода на новый Mac не было файла `.env.production.local`. План показывал `READY`, владелец вводил `DEPLOY`, и только потом guard останавливал выпуск: `PRECONDITION_FAILED / preflight / Hosting environment`. План локальное окружение не читал. Кроме того, guard требовал web-конфигурацию от любого выпуска через runner, даже от Functions-only, Rules-only и Indexes-only.

**Как теперь.** Проверка одна, в [`releaseEnvironment.mjs`](../../scripts/release/releaseEnvironment.mjs). План вызывает её до запроса `DEPLOY`, guard повторяет её перед каждой фазой и перед clone.

| Код в плане           | Когда блокирует                            | Что проверяет                                                                                                                         |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `HOSTING_ENVIRONMENT` | в плане есть Hosting: и `DEPLOY`, и `SYNC` | project ID, sender ID, App ID, storage bucket, API key, auth domain, регион Functions, база Firestore, следы Staging, режим эмулятора |
| `RELEASE_ENVIRONMENT` | в плане есть любая фаза                    | переменные shell, которые меняют проект или ослабляют выпуск: `GCLOUD_PROJECT`, `FIREBASE_CONFIG` и другие                            |

- `NODE_TLS_REJECT_UNAUTHORIZED=0` останавливает любую команду выпуска, в том числе план, `complete`, `rollback` и `retire`, до первого запроса в сеть. Иначе токен владельца ушёл бы без проверки сертификата сервера. Сохранённого плана в этом случае нет.
- Сообщения называют переменную и причину, но не значение конфигурации. Значений нет и в сохранённом плане.
- Пометка `set in the shell` значит, что переменная задана в терминале: она сильнее любого `.env`-файла.
- Новые требования guard'а: API key и auth domain не пусты (без них клиент собирается с демо-значениями), App ID принадлежит именно «Ski School», база Firestore не указана или `(default)`. В Production два Web App с одним project ID и sender ID, прежняя проверка их не различала. App ID публичный: он есть в коде сайта.
- Guard требует web-конфигурацию, только если Hosting есть в утверждённых фазах выпуска. Внешний approval со scope `hosting`, `full` или `completion` требует её всегда, как и раньше, но уже с новыми требованиями.
- Проверка не подтверждает, что API key и auth domain верны: она видит только, что они заданы. Лишний ключ App Check она тоже не замечает.
- Сменить Web App для сайтов можно только вместе с `WEB_APP` в `releaseEnvironment.mjs`, через ревью.

**Как восстановить конфигурацию** (macOS и Windows одинаково):

1. Найти App ID приложения «Ski School»:

   ```bash
   npx firebase apps:list WEB --project prod
   ```

2. Получить его конфигурацию, подставив App ID:

   ```bash
   npx firebase apps:sdkconfig WEB <App ID> --project prod
   ```

3. Создать в корне репозитория `.env.production.local` (Git его игнорирует):

   | Переменная                          | Поле `sdkconfig`    |
   | ----------------------------------- | ------------------- |
   | `VITE_FIREBASE_API_KEY`             | `apiKey`            |
   | `VITE_FIREBASE_APP_ID`              | `appId`             |
   | `VITE_FIREBASE_AUTH_DOMAIN`         | `authDomain`        |
   | `VITE_FIREBASE_MESSAGING_SENDER_ID` | `messagingSenderId` |
   | `VITE_FIREBASE_PROJECT_ID`          | `projectId`         |
   | `VITE_FIREBASE_STORAGE_BUCKET`      | `storageBucket`     |

   Общий `.env` для этого не подходит: его читает и сборка Staging. Ключ App Check не добавлять: в Production его нет намеренно.

4. Проверить без выпуска. Блокировок `HOSTING_ENVIRONMENT` быть не должно:

   ```bash
   npm run deploy:prod:plan
   ```

**Проверено 31.12.2026** на macOS, read-only планами против Production. Без `.env.production.local`: общий и Hosting-only планы `BLOCKED`, Functions-only `READY`, Rules-only `NO_CHANGES`. С файлом: общий и Hosting-only `READY`. Тесты: `tests/unit/releaseEnvironment.test.ts` и раздел CA-OPS-02 в `productionDeployRunner.test.ts`. На Windows не запускалось.
