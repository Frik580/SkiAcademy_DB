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
| `newFunctionsRollback` | для CREATE: автоматического отката нет, подтверждается фразой `CREATE <n> FUNCTIONS <id>`; там же результат проверки выключателя публикации |

Approval: TTL 60 мин с момента подтверждения, привязка к SHA, проекту, baseline (включая digest плана), операциям, фазам и подтверждению. Bundle лежит в `~/.carve-release/ski-school-8f3ca/releases/<id>/`, вне репозитория. Guard перечитывает его перед каждой фазой и сравнивает с исходным.

Подтверждение: `confirmOwner` требует интерактивный TTY и отклоняет окружения `CI`, `GITHUB_ACTIONS`, `CLAUDECODE`, `CODEX_SANDBOX`, `CURSOR_AGENT`. Агент не может подтвердить выпуск сам.

**Изменение контракта для владельца:** метод IAM `automated-iam-check` добавлен к `troubleshooter` и `owner-approved-alternative`. Он проверяет те же обязательные grants, что и initial baseline 07H, но не вычисляет inherited allow полностью; deny проверяется на уровне проекта и косвенно через `testIamPermissions` вызывающего. Это осознанная замена ручного Troubleshooter для штатных выпусков, видимая в плане перед `DEPLOY`.

## 7. Уровни риска

| Уровень | Примеры | Подтверждение |
| --- | --- | --- |
| STANDARD | Hosting DEPLOY/SYNC, PATCH существующих Functions | `DEPLOY` |
| ELEVATED | Rules, новые индексы, общие входы сборки, утверждённый переход парка | `DEPLOY`; для перехода дополнительно `CREATE <n> FUNCTIONS <id>` |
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
- Любой CREATE в обычном выпуске заблокирован. Единственный путь — переход из раздела 13. До CA-PERF-02 planner пропускал CREATE eventarc-Function, но такой выпуск останавливался бы уже после создания, на проверке `run.invoker`; теперь он отклоняется до записи.
- История uniqueId service agents не переносится между выпусками: используется прежнее допустимое состояние `serviceIdentityWithoutHistoricalUniqueId` для обоих агентов.
- Как и раньше (07H-01 §«границы доверия»), прямой Firebase CLI, gcloud или Console при достаточном IAM обходят runner.
- Rollback не проверялся на реальном Production: в рамках задачи запись запрещена. Сценарии покрыты автоматическими тестами против эмулированного API.

## 11. Проверки

- Автоматические тесты: `tests/unit/productionDeployPlanner.test.ts`, `tests/unit/productionDeployRunner.test.ts` (сценарии: нет изменений, Hosting-only, одна Function, общий модуль, смешанные SHA, Rules, новый индекс, full, частичный сбой, продолжение, rollback с readback и без, истёкший approval, drift baseline, расширение scope, удаление без разрешения, TEST-only индексы, legacy-режим, отказ подтверждения агентом). Runner-тесты прогоняют сгенерированный bundle через реальные `readApproval` и `validatePlan`. Legacy-тесты guard'а не изменены по смыслу.
- Реальный read-only `deploy:prod:plan` против Production 19.12: 67/67 Functions на `18d3bb88` признаны эквивалентными кандидату (SKIP), Rules и 70 индексов совпадают, Hosting на `2e787bea` → `DEPLOY` из-за `protectedImageClient.ts`. Это совпадает с ожидаемым остатком CA-LAUNCH-03A/03B.

## 12. Влияние на инфраструктуру

Functions — NO. Hosting — NO. Rules — NO. Indexes — NO. Migration — NO. Settings — NO. Schedulers — NO. Меняется только release tooling в репозитории.

## 13. Переход парка 67 → 69 (CA-PERF-02)

Статус: **DONE**. Переход выполнен 22.12.2026 на `57789455` со второй попытки. Раздел описывает выполненный переход; сейчас `pending = null`, команда `--transition ca-perf-02` отклоняется (`UNKNOWN_TRANSITION`). Итоги выпуска — [CA-PERF-02, раздел 12](../performance/ca-perf-02-implementation-and-acceptance.md#12-выпуск-production).

### Инвентарь Production после перехода

| Ресурс | Значение (чтение 22.12.2026) |
| --- | --- |
| Functions и сервисы Cloud Run | 69 и 69: 46 HTTP, 15 Eventarc, 8 Scheduler; все `ACTIVE`, `57789455`, runtime `carve-functions-runtime` |
| Eventarc `eur3` | 15, все от runtime |
| Scheduler | 8 `ENABLED`, OIDC от runtime, адреса `run.app` |
| `run.invoker` | 23 приватных сервиса — только runtime; 46 HTTP — `allUsers`, как до перехода |
| Метрики и политики | 2 и 4, только CA-PERF-02; каналов уведомлений 0 |

### Почему обычный выпуск останавливается

В [`productionIdentity.json`](../../scripts/productionIdentity.json) 69 Functions, в Production 67. Было три независимых отказа:

1. Planner запрещает создавать Function по расписанию (`GUARD_CREATE_INVOKER`).
2. Guard требовал полный состав парка даже для выпуска только Hosting или Rules.
3. После создания guard проверяет, что runtime может вызывать новый приватный сервис. Firebase CLI не выдаёт это право триггеру Firestore, а дочерний процесс запрещает любую запись IAM.

### Что разрешено

[`productionTransition.cjs`](../../scripts/productionTransition.cjs) во время выпуска содержал один закреплённый переход `ca-perf-02`; сейчас `pending = null`. Имена берутся только из этого файла, параметром их задать нельзя.

| Ресурс | Точное значение |
| --- | --- |
| Function `scheduledReconcilePublicHome` | Gen 2, `us-central1`, profile 6 |
| Function `syncPublicHomeInstructorRating` | Gen 2, `us-central1`, profile 4 |
| Cloud Run | два приватных сервиса с теми же именами в нижнем регистре |
| Scheduler | `firebase-schedule-scheduledReconcilePublicHome-us-central1`, каждые 30 минут, UTC, OIDC от runtime; адрес и audience — URL `run.app` из manifest, как у остальных задач |
| Eventarc | один триггер в `eur3`, `google.cloud.firestore.document.v1.written`, `instructor_rating_summaries/{id}`, с повтором доставки; создаётся вместе с Function |
| IAM | runtime → `roles/run.invoker`, только на двух новых сервисах |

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

| Состояние Production | Hosting, Rules, индексы | Functions, `deploy:prod`, `full` |
| --- | --- | --- |
| Обе Functions отсутствуют (сразу после слияния) | работают отдельными командами | `BLOCKED`, в сообщении команда перехода |
| Создана одна | остановлены: `interrupted transition` | `BLOCKED` |
| Созданы обе, право вызова не выдано | остановлены проверкой `run.invoker` | остановлены ею же |
| Переход завершён | работают | работают |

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

| Что произошло | Действие |
| --- | --- |
| Сбой до создания | устранить причину, `npm run deploy:prod:complete` |
| Сбой после создания из-за кода guard | `deploy:prod:complete` не поможет: он повторит тот же коммит. Исправить guard отдельным PR, слить, затем удалить созданные Functions и повторить шаги 2–4 с нового коммита `main` |
| Создана одна или обе, но переход не завершён | публикация выключена, гости ничего не замечают. Удалить созданные Functions отдельной утверждённой командой ниже, затем повторить шаги 2–4 |
| Переход завершён, нужен отказ от проекции | оставить Functions, публикация `disable --apply`. Удалять их при коде, где они есть в manifest, нельзя: остановятся выпуски |

```powershell
npx firebase functions:delete scheduledReconcilePublicHome syncPublicHomeInstructorRating --region us-central1 --project ski-school-8f3ca
```

Команда необратима для этих двух Functions и обходит runner, поэтому нужна отдельная явная санкция владельца. Она удаляет их сервисы, задачу и триггер. Данных в них нет. Перед ней проверить в режиме чтения: прежние 67 Functions не изменены, публикация выключена, документов проекции нет. После неё проверить, что задача и триггер исчезли, а Functions, сервисов Cloud Run, триггеров и задач снова 67 / 67 / 14 / 7.

Фразы подтверждения запрашиваются через интерактивный TTY. Встроенный терминал агента ввод в такой запрос не передаёт: команды с фразами запускать в обычном окне PowerShell.

### Первая попытка в Production

22.12.2026, `1c4826ae`, журнал `~/.carve-release/ski-school-8f3ca/releases/20261221T235718Z-1c4826ae`.

| Шаг | Результат |
| --- | --- |
| 1. `disable --apply` | `enabled: false` |
| 2. План | `READY`, 2 `CREATE`, 0 `PATCH`, 67 `SKIP` |
| 3. Переход | `PARTIAL_DEPLOYMENT`: `Production guard: Scheduler drift scheduledReconcilePublicHome` |

Состояние после остановки: 69 Functions `ACTIVE`, 69 сервисов, 15 триггеров (новый от runtime), 7 задач — новая не создана, `run.invoker` на двух новых сервисах не выдан, прежние 67 Functions не изменены, Rules и Hosting не выпускались. Причина: адрес задачи от Firebase CLI (`cloudfunctions.net`) не совпал с manifest (`run.app`), guard отклонил запись до отправки. Staging этого не показал: его выпуск не сверяет задачи с manifest, задача Staging создана с адресом `cloudfunctions.net`.


### Вторая попытка в Production

22.12.2026, `57789455`, журнал `20261222T004430Z-57789455`. Функции первой попытки удалены по отдельной санкции владельца, инвентарь 67 / 67 / 14 / 7 проверен. Переход прошёл: 69 / 69 / 15 / 8, задача создана с адресом и audience `run.app`, `run.invoker` выдан только runtime, прежние 67 Functions и IAM проекта не изменены. Плановые сверки до включения публикации — `disabled`.

Строки `result` в журнале нет: см. ограничение раннера в [CA-PERF-02, раздел 12](../performance/ca-perf-02-implementation-and-acceptance.md#результат-выпуска).

### Проверка на Staging

21–22.12.2026, коммит `e66b9500`, выпуск Staging (не этот переход): 67 → 69, триггеров 14 → 15, задач 7 → 8. Подтвердились две особенности Firebase CLI, которые переход закрывает сам:

- Новый триггер с повтором доставки CLI создаёт только после подтверждения. Переход подтверждает его, лишь если это ровно триггер из `productionTransition.cjs`; общий `--force` не используется.
- Сервису задачи по расписанию CLI выдаёт `run.invoker` для runtime, сервису Eventarc — нет. На Staging право выдано вручную по разрешению владельца, в Production его выдаёт шаг 3.

Фактические учётные записи: задача — OIDC от runtime, триггер — от runtime; на обоих сервисах `run.invoker` только у runtime. Ошибок и ответов 403 после выдачи права нет.

### Чего тесты не доказывают

Создание проверено с подменённым API: [`productionTransition.test.ts`](../../tests/unit/productionTransition.test.ts), `productionDeployRunner.test.ts`, `deploymentProduction.test.ts`. Запрос задачи в тесте строит сама функция Firebase CLI `jobFromEndpoint` с адресом, который CLI фактически отправил в Production; без исправления тест падает той же ошибкой. URL нового сервиса совпадает с manifest: проверено на Production после первой попытки (`scheduledreconcilepublichome-sl4d74zvka-uc.a.run.app`). Создание задачи и выдача права подтверждены в Production второй попыткой.
