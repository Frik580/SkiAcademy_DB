# CA-SEC-07H-05 · Production release candidate acceptance

| Gate | Результат |
| --- | --- |
| Release candidate acceptance | **BLOCKED** |
| Infrastructure configuration | **COMPLETE** по адресной сверке 04B |
| Effective IAM | **RESIDUAL_RISK_ACCEPTANCE_REQUIRED** · адресный путь реализован локально, решения владельца по IAM нет |
| Recovery evidence | `LOCAL_REHEARSAL: PASS` · `CLOUD_REHEARSAL: WAIVED_BY_OWNER` · `LIVE_ROLLBACK: NOT VERIFIED` |
| Production rollout | **NOT AUTHORIZED** |

## Git и CI

Кандидат `6eb7282e90a0d7ce1188df06b599b1c753674f16`. Ветка `release/ca-sec-07h-05-production-acceptance` существовала, исходный checkout был чист. HEAD, локальная `origin/main` и удалённая `refs/heads/main` совпали. GitHub REST подтвердил merge 04B в `main` с этим SHA. Проверены `AGENTS.md`, релевантные источники домена в `CONTEXT.md` и GitHub Rules для `main`. Обязательные проверки ветки — `quality` и `Playwright E2E`. [PR #248](https://github.com/Frik580/SkiAcademy_DB/pull/248) · [Rules](https://github.com/Frik580/SkiAcademy_DB/rules).

Сравнение с принятым Staging SHA `b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22` через `git diff --name-status b55ed27f HEAD`: runtime приложения и Functions, shared-domain, Firestore/Storage Rules, индексы в исходниках и Hosting application без изменений. Дельта включает `scripts/`, deployment scripts в `package.json`, только Functions predeploy hook в `firebase.json`, четыре deployment test files, test inventory и документацию. Повторный функциональный Staging acceptance не требуется. [Staging acceptance](ca-sec-07g-functional-release-acceptance.md).

| Проверка кандидата | Evidence |
| --- | --- |
| Production build, App unit coverage, Functions unit tests | PASS |
| Firestore Rules, Emulator integration and Storage rules | PASS |
| Playwright E2E | PASS · профиль `pr` по настройке workflow для push в `main`. Dispatch-only `Full release additions` — SKIPPED. |
| Deployment guard и initial transition | PASS · synthetic scenarios входят в группу `app-unit` кандидата. [локальная репетиция 04A](ca-sec-07h-04-production-preparation.md#локальная-репетиция-и-recovery) |
| Functions emulator suite и итоговый `quality` | PASS |
| Repository preflight | PASS · `scripts/finish-feature-preflight.ps1 -Check` |

[CI run 49139261119, push на exact SHA](https://github.com/Frik580/SkiAcademy_DB/actions/runs/49139261119).

## Infrastructure и данные

Read-only сверка 13 декабря 2026, около 17:26 UTC. Production `ski-school-8f3ca`, номер `782358732601`, ACTIVE. Baseline [04B](ca-sec-07h-04b-cloud-preparation.md) и [manifest](../../scripts/productionIdentity.json).

| Поверхность | Наблюдение |
| --- | --- |
| Dedicated SA | Runtime и Build enabled, по 0 user-managed keys. UID `105713333373122532768` / `117125223731967589392`. Прямые SA policies пустые, etag обеих `ACAB`. |
| Role и grants | `CarveRuntimeAuth` GA, ровно `firebaseauth.users.get` и `firebaseauth.users.update`. Runtime 5/5, Build 3/3, Runtime Run invoker 15/15. Project IAM etag `BwZihBqMcxE=`, scoped policy etags и все 15 Run policy etags совпали с ledger 04B. |
| Existing invoker effective permissions | `EFFECTIVE_IAM_VERIFIED` по 04B: 15/15 `run.routes.invoke = CAN_ACCESS`. В 05 подтверждены неизменные policies, недавние positive tuples повторно не запрашивались. |
| Индексы | 70 READY. Сохранены 69 прежних (имя, state, scope, density и поля). Единственная дельта к прежнему снимку — LIVE `projects/ski-school-8f3ca/databases/(default)/collectionGroups/verified_chat_messages/indexes/CICAgJil_p8K`, `COLLECTION`, `isHomework ASC, timestamp DESC, __name__ DESC`. TEST delta 0. |
| Fleet и managed resources | 55 прежних Functions совпали по update time, Build, обеим identities и revision. 8 Eventarc совпали по имени, UID, update time, identity и transport. 7 Scheduler совпали по schedule, timezone, URI и legacy identity. Активные Rules и Hosting versions совпали с 04B. |
| Firestore recovery | `(default)` в `eur3`, PITR и delete protection enabled. Прочитан READY backup `97f44e44-6c90-4b54-9e82-78b895a2e65a`, snapshot `2026-12-12T23:09:33.957141Z`, expiry `2026-12-26T23:09:33.957141Z`. |

Firestore `count` с пределом 100 на запрос, без polling и выгрузки истории. `bookings`, `course_enrollments`, `payments`, обе коллекции outcome work — 0. Всего MonetaryEvents 1, из них `dataScope=test` и `reasonCode=test_wallet_seed` — 1, поэтому LIVE — 0. Outbox 2, обе `delivery.status=pending`, `operational/in_app`. Pending `transactional` — 0. Recovery/claim обрабатывает transactional. Оставляем обе записи на месте по заключению 02/03. Маскированное чтение `settings/starter_credit.amountKzt` вернуло 0. Новых канонических коммерческих обязательств по проверенным поверхностям не обнаружено. Миграция не требуется. [Data compatibility](ca-sec-07h-02-data-compatibility.md).

## Открытое Effective IAM

D — `user:gerasimchuk.arseniy@gmail.com`. R и B — dedicated Runtime и Build из manifest. Service-agent email вычисляется как `service-782358732601@<суффикс>` в матрице. Google OAuth UserInfo, активный gcloud и Firebase CLI подтвердили D. Настройки impersonation и credential overrides не заданы. Прямой IAM API вернул `iam.serviceAccounts.actAs` на обеих точных SA от D — `DIRECT_PERMISSION_CHECK_PASS`. Тот же direct check прошёл на `ski-school-8f3ca@appspot.gserviceaccount.com`, которую Firebase CLI проверяет перед запуском Functions deploy. Troubleshooter для R и B снова вернул `UNKNOWN_INFO` с Allow granted и Deny not denied. Дополнительный `roles/iam.serviceAccountUser` не нужен по прямой проверке.

Свежий project-parent `testIamPermissions` от D вернул все 17 запрошенных permissions для Functions, Run, Scheduler, Rules и Hosting, приведённых в матрице. Это `DIRECT_PERMISSION_CHECK_PASS` на project parent для D. Ресурсные проверки и доступ service agents требуют собственного evidence.

Project ancestry — только Production project. IAM v3 вернул 0 прямых bindings на его principal set, без второй страницы. Видимость применимых org-owned PAB для D и service agents остаётся ограниченной. Это `DIAGNOSTIC_LIMITATION`, effective tuples ниже остаются `UNKNOWN`. HTTP 400/403/429 диагностического вызова не является `CONFIRMED_ACCESS_DENIED` для проверяемого principal. Подтверждённых отказов обязательных permissions не получено. Ограниченная страница Cloud Audit Logs по именованным service agents и permissions с 17 ноября вернула 0 строк и continuation token. Из неё нельзя вывести отсутствие событий. Историческое evidence из 04B применимо только к фактическим principal/resource/permission и времени операции. [PAB diagnostics](https://docs.cloud.google.com/iam/docs/principal-access-boundary-policies-view) · [Troubleshooter API](https://docs.cloud.google.com/policy-intelligence/docs/reference/policytroubleshooter/rest/v3beta/iam/troubleshoot).

Firestore принимает `projects/ski-school-8f3ca/databases/(default)` в Database API. `//firestore.googleapis.com/` + этот путь, включая кодированный вариант, отклонён Troubleshooter с HTTP 400. Permissions `datastore.entities.*` применимы к операциям на БД. Публичный Firestore Database REST API не предоставляет database `testIamPermissions`. Project-parent `CAN_ACCESS` для R и aggregates от D не проверяют R на точной БД. Для Hosting product API подтверждены `projects/{project}/sites/{site}` для сайта и `sites/{site}/versions/{version}` / `sites/{site}/releases/{release}` для версий и релизов. Troubleshooter отверг project-qualified варианты 04B и `//firebasehosting.googleapis.com/sites/{site}` для обоих сайтов в 05. Site-specific `testIamPermissions` в публичном Hosting REST API отсутствует. Direct project results 04B и свежие GET через Firebase подтверждают разрешения своего уровня и фактическое чтение. [Firestore IAM](https://firebase.google.com/docs/firestore/security/iam) · [Firestore Database API](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases) · [Hosting API](https://firebase.google.com/docs/reference/hosting/rest) · [Hosting IAM permissions](https://firebase.google.com/docs/projects/iam/permissions/).

### Residual-risk matrix для владельца

Перечислены открытые группы из [точной матрицы 04B](ca-sec-07h-04b-cloud-preparation.md#direct-actas-и-pab). Таблица сохраняет evidence предыдущей сверки. Текущие рекомендации собраны в [финальной оценке](#final-iam-and-rollback-assessment). Ошибка, обнаруженная guard, прерывает дальнейшие фазы. Для отказов фактической доставки guard подтверждает лишь конфигурацию. Между успешным Functions gate и Rules у runner нет ручной паузы для health verdict. Поэтому открытые delivery permissions требуют достаточного evidence до запуска. Если ошибка доставки видна только после записи, остановить выпуск при первой доступной точке и перейти к согласованному recovery.

| Principal · permission · resource | Evidence и остаточное ограничение | Возможный partial deployment, обнаружение и решение |
| --- | --- | --- |
| D · `iam.serviceAccounts.actAs` · exact R и B | `DIRECT_PERMISSION_CHECK_PASS` ×2 сейчас. PAB `UNKNOWN_INFO`. | Если право изменится, Function API отвергнет запрос. Другая цель могла уже записаться. Перед запуском повторить direct check. Владелец может принять этот альтернативный способ проверки отдельно для rollout. |
| D · `cloudfunctions.functions.list/create/sourceCodeSet/setIamPolicy` · project/region, `get/update` · 55 Functions | Fresh direct parent PASS, 04B direct `get/update` ×55 и свежий inventory. Parent Troubleshooter `create` снова `UNKNOWN_INFO` при подстановке project ID. Firebase CLI проверяет `setIamPolicy` при добавлении HTTP endpoints. | Да, upload или Function API/LRO. Владелец может принять direct evidence для точных проверенных scopes до окна. |
| D · `run.services.create` (parent), `run.services.get/getIamPolicy/setIamPolicy` · 12 будущих Run services | Fresh direct parent PASS. Родительский probe Troubleshooter не дал PASS. Точные service policies появятся при CREATE. | Да, ошибки CREATE или post-CREATE read/etag/ADD останавливают до Rules. Принять достаточное parent evidence заранее. Exact service check допустим сразу по появлении сервиса, с согласованной изоляцией и recovery. |
| D · `cloudscheduler.jobs.get/update` · 7 jobs | 04B: project direct PASS и семь точных GET. 05 GET ×7, контрольная exact `update` снова `UNKNOWN_INFO`. | Да, на OIDC PATCH, после записи Functions, до invoker ADD и Rules. Подтвердить доступным authoritative или отдельно принятым альтернативным evidence до окна. |
| D · `firebaserules.rulesets.get/create`, `firebaserules.releases.get/create/update` · project и два releases | 04B: direct project PASS, exact release `get/update` `UNKNOWN_INFO`. GET release и исходного ruleset ×2 сейчас. | Да, Rules deploy после Functions, Storage после Firestore. Подтвердить обе записи до окна. При ошибке runner не начинает следующую фазу. |
| D · `firebasehosting.sites.get/update` · `ski-school-8f3ca`, `carveacademy` | 04B: project direct PASS. Exact Troubleshooter HTTP 400. 05 Firebase CLI identity прочитала обе версии. | Да, primary после Rules, clone после проверки primary. Проверить пригодность альтернативного evidence на обе цели до окна. Право записи из успешного GET не следует. |
| R · `datastore.entities.get/list/create/update/delete` · `(default)` | `CONFIGURATION_VERIFIED` для `roles/datastore.user`. 04B project `CAN_ACCESS`, exact HTTP 400. | Да, revisions могут стать READY, а workers и read paths завершаться ошибкой. Guard это автоматически не проверяет. До окна нужны authoritative evidence или одобренный альтернативный способ проверки. Штатные пути входят в smoke после deployment. |
| `gcf-admin-robot.iam.gserviceaccount.com` · `cloudbuild.builds.create` на project, `iam.serviceAccounts.actAs` на B. `gcp-sa-cloudbuild.iam.gserviceaccount.com` · `iam.serviceAccounts.getAccessToken` на B | Service-agent grants сохранены. Exact проверки на B и parent `builds.create` снова `UNKNOWN_INFO`. | Да, Build/LRO или проверка Build SUCCESS и serving revision, до Scheduler/Rules. Устранить неопределённость до окна. |
| `gcp-sa-eventarc.iam.gserviceaccount.com` · `pubsub.topics.create` и `pubsub.subscriptions.create` на project, `pubsub.topics.get` и `pubsub.subscriptions.get` на 8 existing transports | Grants сохранены. Exact контрольные `get` на одном transport и parent `topics.create` — `UNKNOWN_INFO`. Parent `subscriptions.create` в 05 — HTTP 403 диагностики. 04B охватывает все 8. | Да, Function LRO / Eventarc inventory gate. Подтвердить parent и existing targets до окна. Новые transport names проверять после CREATE. |
| `gcp-sa-pubsub.iam.gserviceaccount.com`, `gcp-sa-cloudscheduler.iam.gserviceaccount.com` · `iam.serviceAccounts.getOpenIdToken` на R | Grants сохранены. Обе exact пары снова `UNKNOWN_INFO`. | Да, ошибки возможны только при доставке. Guard видит конфигурацию. Штатные тики, естественные события и Cloud Logs нужны для health. Подтвердить альтернативное evidence до окна. |
| `serverless-robot-prod.iam.gserviceaccount.com` · `artifactregistry.repositories.downloadArtifacts` · `us-central1/gcf-artifacts` | Grant сохранён. Повтор после HTTP 429 завершился `UNKNOWN_INFO`. | Да, image pull / revision READY gate перед Scheduler и Rules. Разрешить вопрос до окна. |

Точные пары из 04B, resource names, коды и UTC 05 составляют исходное диагностическое evidence. Для наблюдаемых отказов и допуска остаточных рисков использовать [действующий контракт initial approval](#approval-contract). Подтверждённый отказ по обязательному permission блокирует rollout.

## Initial transition и фактический порядок

Статически сверены [runner](../../scripts/deploymentRelease.mjs), [approval/live guard](../../scripts/productionRelease.mjs), [Functions policy](../../scripts/productionFunctions.cjs), [initial invokers](../../scripts/productionInitial.cjs) и [SDK hook](../../scripts/stagingFunctionsDeploy.cjs). Production baseline — `14695f71ef93c95d7131493d5c002c9fc323a16d`. План Firebase CLI 15.34.1 — **55 PATCH, 12 CREATE, 0 DELETE, 0 RECREATE**. Exact inventory берётся из `productionIdentity.json` с `initialCreates`. Проверка executed plan в Production относится к отдельно разрешённому invocation.

1. Внешний approval + evidence, exact project/number/SHA, чистое дерево, environment, targets, manifest и Rules hashes, expected operations, identities, recovery snapshots и live baseline.
2. Локальные build Functions и Production Hosting и сверка provenance, затем повтор live baseline. SDK Functions prepare проверяет exact plan до облачных записей. Source upload и PATCH/CREATE охраняются проверкой payload.
3. Один Functions deployment. SDK hook после завершения операций первым проверяет все 67 Functions, release SHA, Build SUCCESS, Runtime/Build identities, image digest и serving revisions.
4. Затем фактически идут **семь Scheduler OIDC PATCH**, **шесть private Runtime invoker ADD**, **шесть public invoker ADD**. Guard блокирует штатные IAM/managed записи SDK сверх точного плана. Scheduler копирует HTTP target и обновляет лишь OIDC SA, проверяет `userUpdateTime` до PATCH и перечитывает job. POST, URI, audience, schedule, timezone, deadline `180s` и отсутствие retry overrides подтверждены на исходных jobs и сохраняются действующим guard.
5. Внешний live/Functions gate повторно сверяет 67 Functions и проверяет 14 Eventarc и 7 Scheduler jobs, включая identities, invokers и сохранность восьми старых Eventarc UID/transport. Затем Firestore Rules → Storage Rules → primary Hosting → проверка primary → clone `ski-school-8f3ca:live` → `carveacademy:live` → финальная проверка.

Public Run invoker `allUsers` разрешён только для `chatMessagesStream`, `mutateChatMessage`, `protectedImages`, `queryChatMessages`, `queryScopedClientDocuments`, `revokeOwnAdministratorSessions`. Прикладные Auth/ACL остаются в handlers. Private Run invoker — только новый grant R для `syncClientActivitySignal`, `syncClientCourseContentSignal`, `syncClientCourseSignal`, `syncClientInstructorSignal`, `syncClientNotificationSignal`, `syncClientUserSignal`. Сервис для каждого ID — `projects/ski-school-8f3ca/locations/us-central1/services/<lowercase ID>`. Guard читает policy v3 и проверяет Invoker IAM, посылает только scoped `roles/run.invoker` ADD с исходным etag и маской `bindings,etag`, сохраняет прочие bindings/conditions и сравнивает policy при повторном чтении. Произвольный `setIamPolicy` не проходит. Второго deployment Functions в `full` нет. При partial failure зафиксировать изменённые ресурсы и остановиться: прежний initial approval повторно не использовать.

## Rollback readiness

`LOCAL_REHEARSAL_PASS` для synthetic отказов до мутаций и на PATCH/CREATE, invoker/etag, IAM delta, managed verification, Rules и clone. Staging acceptance даёт отдельное evidence serving provenance и сохранённых прежних versions. В 05 прочитаны metadata всех 55 уникальных точных source object generations и исходные legacy identities, конфигурация Eventarc/Scheduler, оба ruleset и обе FINALIZED Hosting versions. [Runbook](ca-sec-07h-04-cloud-operations.md) · [Rollback plan](ca-sec-07h-production-readiness.md#17-rollback-plan).

| Поверхность | Исполнимый шаг и граница доказательства |
| --- | --- |
| 55 старых Firebase-managed Functions | Снять полные snapshots и назначить recovery principal. Scoped Functions v2 in-place PATCH предыдущего source generation, labels, полного изменившегося профиля и прежних Runtime/Build identities, Eventarc identity для восьми event targets. Дождаться LRO и проверить revisions, provenance и trigger UID/transport. Cloud Run traffic rollback возвращает routing старой revision. Для managed config всё равно нужен PATCH. Применимость восстановления к Firebase-managed Eventarc без replacement пока открыта. |
| Scheduler / Eventarc | Вернуть прежний Scheduler HTTP target с legacy OIDC, сохранив schedule, timezone, deadline и retry. Проверить штатные тики. Для Eventarc сохранить filters, destination, UID/transport и очереди, сверить natural delivery и отсутствие циклических retries после возврата legacy identity. |
| Rules | Вернуть ссылки releases `cloud.firestore` → `621b219b-01bd-4a23-abfa-e19d9e8718e1`, `firebase.storage/ski-school-8f3ca.firebasestorage.app` → `cef9700f-a71a-4994-bfe9-67219d6fae00`, после отдельной оценки безопасности прежних Rules. Оба rulesets доступны на чтение. |
| Hosting | Вернуть каждый изменённый site к собственной версии `ski-school-8f3ca:11beb5df338530da` и `carveacademy:c192bf56498d0e4a`. Обе версии прочитаны и FINALIZED. Проверить build-info и маршруты двух сайтов. |
| 12 новых Functions | Для шести HTTP/callable вернуть предыдущий UI и по отдельному разрешению снять только выпущенный `allUsers` binding с актуальным etag и повторной проверкой. Для шести signals старый UI/Rules не читают `client_read_runtime`. Записи — только `{ revision: eventId }`, без рекурсивной подписки. Проверить управляемую изоляцию, pending delivery и отсутствие retry storm. Удаление Runtime invoker с активного Eventarc trigger вызывает отказы и retries. Автоматического удаления Functions, triggers и данных нет. |

Владелец принял локальную репетицию и отказался от предварительной облачной. См. [финальное решение по восстановлению](#решение-владельца-по-восстановлению).

## Smoke после разрешённого выпуска

1. По обоим Hosting sites проверить главную, маршруты и `build-info.json` с точным deploy SHA.
2. В существующих административных или демонстрационных аккаунтах проверить Admin authentication, Student/Participant cabinet, Course listing, Instructor authorization (разрешённый scope и ожидаемый deny), Wallet read, chat read/stream и protected media (разрешённый доступ и ожидаемый deny без записи). Если подходящих данных или уже разрешённого auth-сеанса нет, отметить конкретную непроверенную ветку.
3. Подтвердить Runtime и Build identities на всех 67 Functions, 14 Eventarc и семь Scheduler jobs, штатные тики и доступные естественные события. Проверить logs по revision/SHA на неожиданные `PERMISSION_DENIED` и ошибки доставки. Отсутствие событий само по себе не подтверждает delivery.
4. Повторить ограниченные денежные агрегаты и сравнить с preflight. Не создавать TEST Sessions, Payment, финансовые операции, занятия и тестовые уведомления. Отдельно согласовать любые smoke writes, если без них остаётся недоказанная ветка. В 05 `AUTHENTICATED WORKFLOW: NOT VERIFIED`.

## Шаблон owner approval для CA-SEC-07H-06

Владелец разрешает один guarded initial invocation в `ski-school-8f3ca` (`782358732601`) на **фактическом deploy SHA**. Граница: 55 PATCH, 12 CREATE, ровно 12 описанных invoker ADD и семь Scheduler OIDC PATCH, `firestore.rules` и `storage.rules`, primary `ski-school-8f3ca`, secondary `carveacademy`. Index delta пустая. LIVE-индекс обязателен READY. Editor removal, другие IAM grants, удаления и миграция вне scope. Окно начинается в `issuedAt`, истекает в `expiresAt`, длительность ≤ 1 часа. Документационный коммит создаст другой SHA: повторить сверку diff, получить CI для точного deploy SHA и привязать approval и все evidence к нему.

| JSON field | Значение для будущего файла владельца |
| --- | --- |
| `project`, `environment`, `mode`, `scope`, `sha` | `ski-school-8f3ca`, `production`, `initial`, `full`, exact deploy SHA. Project number также фиксируется в решении владельца и проверяется guard через manifest/live project. |
| `sites`, `phases`, `indexDelta` | `["ski-school-8f3ca","carveacademy"]`, `["functions","firestore","storage","hosting"]`, `[]`. |
| `operations`, `managed`, `identityMigration`, `invokers` | Map каждого ID из manifest → `PATCH` или `CREATE`. `managed` для всех Eventarc/Scheduler IDs с `eventarc:PATCH`, `eventarc:CREATE`, `scheduler:PATCH`. Identity object `{oldRuntime,oldBuilder,runtime,builder}` и exact invoker map из `productionInitial.cjs`. |
| `baseline` | `hosting` по site, `rules` полные ruleset names по `firestore`/ `storage`, `indexes` отсортированные 70 resource names, `projectIamEtag`, `functions` по 55 IDs с `{revision,sha,updateTime}`, `events` по восьми IDs с `{name,uid,transport}`, `jobs` по семи IDs с `{userUpdateTime,audience}`. Использовать свежий read-only snapshot и заранее сохранить более полные recovery assets. |
| `manifestHash`, `ruleHashes` | SHA-256 от `JSON.stringify` parsed manifest и от bytes обоих Rules файлов в deploy checkout. Текущий candidate manifest `c586151a44a5ca7fbc0e310fa0d83e46088d3a18ceec406db12483dd41b6cafb`. Для текущего checkout ключ `firestore` — `9e4dc9372b6253b67a0c4fbcefaaa2abb294cbf26b7e1a0ff043651cdc286489`, `storage` — `fcbc908735711aae713a12baf65366f59b69754e0822ae7cb84c51c3347e7c98`. Эти значения относятся к Windows checkout с CRLF. Hashes пересчитать на фактическом deploy checkout. |
| `evidence`, `issuedAt`, `expiresAt` | SHA-256 точных bytes каждого sidecar и статус `PASS` только после закрытия соответствующего gate. UTC ISO 8601, TTL ≤ 1 час. |

Sidecars рядом с approval JSON, вне репозитория: `compatibility.json`, `rollback.json`, `candidateReview.json`, `transitionOrder.json`, `iam.json`, `newFunctionsRollback.json`, `initialInfrastructure.json`. Для каждого зафиксировать references (CI exact SHA, 04B/05, индекс, snapshots и результаты репетиции) и обязательные `{kind,project,sha,scope,status,phases,baselineHash}`. `baselineHash` — SHA-256 от `JSON.stringify(approval.baseline)`. В `iam.json` дополнительно `manifestHash`, `principal` (в формате email из Firebase CLI), `method`, `bindings`, `effective`. Approval IAM entry повторяет `principal`, `method`, `bindings`, `effective`. `initialInfrastructure.json` повторяет `manifestHash`, `identityMigration`, `managed`, `invokers`. `newFunctionsRollback` требует готового плана по всем 12 CREATE. В recovery sidecars явно фиксируется согласованная граница между локальной репетицией, отказом от облачной и отсутствием live verification. Точный контракт — [readApproval/validatePlan](../../scripts/productionRelease.mjs).

Команды для будущего окна. Владелец фиксирует готовый JSON и вычисляет digest для независимой передачи исполнителю. Файл и digest не формируются в CA-SEC-07H-05.

```powershell
# Владелец, после закрытия gates и проверки exact deploy SHA.
(Get-FileHash -LiteralPath 'D:\release-evidence\approval.json' -Algorithm SHA256).Hash.ToLowerInvariant()

# Исполнитель, после получения файла и owner digest по отдельному каналу.
$env:CARVE_PRODUCTION_APPROVAL = 'D:\release-evidence\approval.json'
$env:CARVE_APPROVAL_SHA256 = '<owner-provided SHA-256>'
if ((Get-FileHash -LiteralPath $env:CARVE_PRODUCTION_APPROVAL -Algorithm SHA256).Hash.ToLowerInvariant() -cne $env:CARVE_APPROVAL_SHA256) { throw 'Approval digest mismatch' }
node --input-type=module -e "import {readApproval,validateCheckout,validatePlan} from './scripts/productionRelease.mjs'; const a=readApproval(process.env); validateCheckout(a,'full',process.env); validatePlan(a)"
if ($LASTEXITCODE -ne 0) { throw 'Production approval preflight failed' }
npm run deploy:prod:full
```

## Итог и оставшиеся условия

Получить достаточное evidence для открытых обязательных IAM permissions. После закрытия IAM сверить CI и live baseline с фактическим deploy SHA и получить отдельный approval. Текущий результат включает локальный guard, synthetic tests и документацию. Read-only Production evidence собрано в предыдущих проходах. Deployment, IAM/data/cloud writes, dry-run, commit, push и merge не выполнялись.

Следующий этап после допуска — **CA-SEC-07H-06 · Controlled Production Full Deployment**.

**Обновление 15.12.2026.** Выпуск выполнен двумя запусками: Functions на `9264bf5b` с принятым отклонением D-1, затем completion Rules и Hosting на `f1270750`. Smoke выполнен владельцем, коммерческие операции и изоляция данных NOT VERIFIED. См. [закрытие CA-SEC-07H](ca-sec-07h-closure.md).

## Final IAM and rollback assessment

Этот проход переиспользует подтверждённые проверки 04B/05. Кандидат и CI run 49139261119 совпадают с исходной приёмкой. Локально прошли 46 synthetic tests по initial, partial failure и IAM из `deploymentProduction.test.ts`. Узкий запрос Cloud Audit Logs вернул шесть записей `cloudbuild.builds.create` от `service-782358732601@gcf-admin-robot.iam.gserviceaccount.com` на `projects/ski-school-8f3ca` за 17 ноября 2026 UTC. Последняя — **21:22:10.857946Z**, `granted=true`, build в `us-central1`. Это историческое подтверждение той же parent-пары. Оно не подтверждает выдачу токена для нового B или текущую применимость PAB. В ограниченную выборку другие permission/principal не попали.

### Решение владельца по восстановлению

Владелец снял требование предварительной облачной репетиции и принял риск временной недоступности при первом выпуске. Непрерывность обслуживания в этом окне не является критерием приёмки. Предыдущий проект репетиции и его scope отменены. Снимки, backup, 55 прежних source generations, Rules rulesets и обе Hosting versions остаются средствами восстановления по [существующему runbook](ca-sec-07h-04-cloud-operations.md#6-deployment-и-возврат-после-отдельного-допуска).

- `LOCAL_REHEARSAL: PASS`.
- `CLOUD_REHEARSAL: WAIVED_BY_OWNER`.
- `LIVE_ROLLBACK: NOT VERIFIED`.

При частичном deployment остановить дальнейшие фазы, снять фактическое состояние и определить причину. Предпочтительный вариант после её устранения — адресное завершение по свежему согласованному плану. Если продолжение невозможно, использовать адресное восстановление или безопасную изоляцию затронутых ресурсов. Для новых private signals сверять фактическую доставку, backlog и retries. Удаление invoker само по себе может остановить доставку и накопить очередь. Автоматического rollback, удаления triggers и повторного использования initial approval нет.

`rollback.json` описывает принятый план восстановления и локальную репетицию. `newFunctionsRollback.json` фиксирует порядок разбора partial CREATE для всех 12 новых Functions, включая отмену конкретных public ADD по etag и проверку безопасного сосуществования либо адресного восстановления private routes. В обоих файлах сохранить три разных результата выше. Guard проверяет статус принятия recovery evidence, SHA, phases и baseline hash. Отдельного требования `LIVE_ROLLBACK_VERIFIED` в коде нет. Статус `PASS` sidecar допустим только для проверенного и принятого recovery плана с указанными ограничениями. Он не меняет статус живого восстановления.

### Единственный оставшийся технический gate — Effective IAM

Подтверждённого отказа по обязательному permission нет. Текущий технический блокер — отсутствие достаточного current evidence для части обязательных permissions, из-за чего ещё нельзя собрать готовый `iam.json` для фактического deploy SHA. Отказ от rollback rehearsal касается доступности и не закрывает IAM.

Direct evidence D по `actAs`, 17 parent permissions, 55 existing Function `get/update`, exact GET Scheduler, Rules и Hosting повторно не запрашивается. HTTP 400 для Firestore/Hosting, ограничения видимости PAB и диагностические HTTP 403 остаются ограничениями API. Публичный список PAB подтверждает, что применимость зависит от конкретного permission и версии, включая Firestore entity permissions и Firebase Rules. Наличие grant само по себе не решает вопрос о применимых ограничениях. [PAB enforcement versions](https://docs.cloud.google.com/iam/docs/pab-blocked-permissions) · [IAM testIamPermissions](https://docs.cloud.google.com/iam/docs/testing-permissions).

В финальном проходе IAM v2 вернул **0 project-level Deny policies** на `782358732601` и пустой continuation token. Ранее Resource Manager подтвердил, что у проекта нет folder/org ancestor. Ограничения PAB требуют отдельной оценки для применимых principals. Повтор ранее отклонённой проверки Eventarc agent `pubsub.subscriptions.create` с project ID вместо номера вернул Allow granted, Deny not denied и итоговый `UNKNOWN_INFO`. [IAM Deny attachment points](https://docs.cloud.google.com/iam/docs/deny-overview#attachment-point).

| Оставшийся вопрос | Минимальное действие |
| --- | --- |
| D · exact `update` 7 Scheduler jobs и двух Rules releases, запись в оба Hosting sites | Использовать уже полученные direct project permissions и успешные exact GET. Проверить только scope авторизации записи по документации сервиса либо через уполномоченного диагностика. При эквивалентности привязать alternative evidence к обоим Rules releases, семи jobs и обоим сайтам. Для Hosting отсутствие site-specific диагностического метода само по себе не блокирует выпуск. |
| Runtime · `datastore.entities.get/list/create/update/delete` на `(default)` | Использовать имеющиеся project grant и parent `CAN_ACCESS` вместе с точной оценкой применимых политик на БД. Предпочтительно одно подтверждение от уже уполномоченного диагностика или Google Cloud Support. Read-only запрос с уже существующей и разрешённой Runtime identity может дополнить evidence чтения. Проверять write permissions через анализ политик без записей в Firestore. |
| Functions/Cloud Build agents · `cloudbuild.builds.create` на project, `iam.serviceAccounts.actAs` и `iam.serviceAccounts.getAccessToken` на новом B | Использовать исторический exact audit для build create как дополнительное evidence. Запросить у того же диагностика текущую оценку этих трёх пар. `actAs` оператора D не подтверждает права агента на B. |
| Eventarc/Pub/Sub/Scheduler agents · точные Pub/Sub create/get permissions из 04B и `iam.serviceAccounts.getOpenIdToken` на R | Закрыть тем же запросом parent create, existing transport get и обе exact token пары. Имена новых transports известны только после CREATE. Фактические delivery и ошибки OIDC сверить по штатным событиям и тикам после разрешённого выпуска. |
| Cloud Run agent · `artifactregistry.repositories.downloadArtifacts` на `us-central1/gcf-artifacts` | Тот же адресный запрос к существующему диагностику. Использовать уже имеющийся grant и известный repository. READY/image pull остаётся дополнительной проверкой при выпуске. |
| D · IAM operations на 12 будущих Run services | Имеется direct PASS на parent. До выпуска закрыть применимость parent scope и возможных ограничений к именам из manifest. Exact policies появляются после CREATE, поэтому их GET, узкий CAS ADD и проверка результата выполняются существующим guard. Любой отказ останавливает следующие фазы. |

Один запрос для открытых exact tuples предпочтительнее повторного полного Troubleshooter. Использовать уже разрешённую видимость. Обращение в Google Cloud Support рассматривать после исчерпания подходящего существующего evidence. Запрос support от имени владельца в текущем проходе не отправлялся. Для каждого ответа сохранить principal, permission, ресурс, время и версию policy baseline. `CANNOT_ACCESS` для обязательного permission останавливает выпуск до устранения. `UNKNOWN` остаётся открытым до достаточного альтернативного evidence.

### Approval contract

В `initial/full` владельцу доступны два IAM исхода. Обычный подтверждённый исход остаётся `PASS`. Для узкой диагностической неопределённости подписанный approval может выбрать `RESIDUAL_RISK_ACCEPTED` с `bindings: "PASS"`, `effective: "RESIDUAL_RISK_ACCEPTED"`, `method: "owner-approved-alternative"`, точным Firebase email, digest `iam.json` и отличным от пустого `acceptedRisks`. `acceptedRisks` содержит только точные `{principal,resource,permission}` всех строк `UNKNOWN` в порядке из `iam.json.checks`. Digest sidecar подписывает и подробности каждой строки. TTL остаётся ≤ 1 часа. Full approval и исходные keys приведены [выше](#шаблон-owner-approval-для-ca-sec-07h-06).

В `iam.json` указывают общие evidence fields, тот же principal, method, bindings, effective, точный manifest hash и `directActAs` с ключами `//iam.googleapis.com/projects/ski-school-8f3ca/serviceAccounts/carve-functions-runtime@ski-school-8f3ca.iam.gserviceaccount.com` и `//iam.googleapis.com/projects/ski-school-8f3ca/serviceAccounts/carve-functions-build@ski-school-8f3ca.iam.gserviceaccount.com`. Значение каждого ключа — `DIRECT_PERMISSION_CHECK_PASS` после проверки. Для `baseline.iamPolicyEtags` ключи `media`, `source`, `repository`, `secret` принимают актуальные policy etags. В `existingInvokers` записать etags Run policies по 15 существующим Eventarc/Scheduler Function IDs. Эти поля входят в общий `baselineHash`. Перед облачными записями guard подтверждает project etag и grants Runtime, Build, шести service agents и четыре scoped policy etags и grants. Дополнительно читает привязанные к Production Deny policies и повторяет прямой `actAs` на обеих SA тем же Firebase caller. Live preflight также сверяет etags существующих Run invokers без дополнительных Run запросов. Прежние проверки самих grants, identities, Eventarc, Scheduler и READY индекса сохраняются.

Заполнить все строки `checks` из [фиксированного набора guard](../../scripts/productionInitialIam.mjs). `VERIFIED` указывает фактическое обоснование в `evidence`. `UNKNOWN` разрешён только для строки, помеченной guard как допустимая к отложенной проверке. Ниже пример структуры с незаполненными evidence полями — он не является approval:

```json
{
  "principal": "<approved Firebase caller email>",
  "resource": "//firebasehosting.googleapis.com/sites/carveacademy",
  "permission": "firebasehosting.sites.update",
  "result": "UNKNOWN",
  "evidence": "<exact verified direct checks and diagnostic response references>",
  "limitation": "<reason the supported diagnostic cannot give a definitive result>",
  "impact": "AVAILABILITY_ONLY",
  "consequence": "Secondary Hosting clone can fail after the primary site has verified",
  "detection": "Guarded clone returns an error or final Hosting verification fails",
  "recovery": "Stop and reconcile both live versions before an approved scoped recovery"
}
```

| IAM вопрос для владельца | Допустимость в первом выпуске |
| --- | --- |
| D · Functions, twelve future Run services, Scheduler OIDC update, Rules и Hosting | По отдельным exact tuples допустим только диагностический `UNKNOWN` с подтверждённым grant/config и контролируемым отказом в соответствующей фазе. Exact list подписывает владелец. |
| Functions/Build, Eventarc и Run agents · build, managed transport create/get и Artifact Registry pull | Exact tuples могут быть приняты на том же основании. Ошибки setup, LRO, build, serving revision и managed verification прерывают следующие фазы. |
| R · `datastore.entities.get/list/create/update/delete` на `(default)` | Нужен `VERIFIED` на exact scope. Конфигурационные gates не обнаруживают отказ при реальном Firestore доступе достаточно рано. |
| Pub/Sub и Scheduler agents · `iam.serviceAccounts.getOpenIdToken` на R | Нужен `VERIFIED` для обеих пар. Ошибка OIDC может проявиться после configuration gate на событиях или тиках. |
| Любой подтверждённый denial, пропуск/дубликат/лишний tuple, отсутствующий grant, identity или drift | Guard останавливает выпуск. Подписанный accepted list эти нарушения не перекрывает. |

В normal mode для IAM действует прежний контракт `PASS`. Recovery evidence использует прежние sidecar gates с явными `LOCAL_REHEARSAL: PASS`, `CLOUD_REHEARSAL: WAIVED_BY_OWNER`, `LIVE_ROLLBACK: NOT VERIFIED`. Для новых routes recovery plan описывает остановку и контролируемое завершение либо адресную изоляцию. В поле evidence нельзя заявлять доказанную облачную изоляцию.

Фактический deploy SHA ещё предстоит зафиксировать после локального изменения guard. CI run 49139261119 относится к прежнему кандидату. Требуются CI для нового SHA, положительное evidence для обязательных non-waivable строк и отдельное подтверждение владельцем точного списка остальных `UNKNOWN` и выпуска. **Production rollout NOT AUTHORIZED.**

Локальные проверки изменения guard прошли. Deployment suites — 204 теста в пяти файлах. Canonical App coverage — 3 963 теста в 405 файлах, shared-domain — 454 теста в 54 файлах. Firestore egress ledger — 0 попыток. Repository preflight, test manifest, `git diff --check` и Graphify update прошли.
