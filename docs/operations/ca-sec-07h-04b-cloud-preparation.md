# CA-SEC-07H-04B · Подготовка инфраструктуры Production

**Infrastructure configuration COMPLETE · Effective IAM acceptance PARTIAL · Production readiness BLOCKED · rollout NOT AUTHORIZED.** Выполнены A–D, F и G. Владелец отдельно принял прямой `actAs` как достаточное предварительное evidence для F и G. SA-level grant на E не потребовался. Все 15 Runtime Run grants подтверждены, единственный LIVE-индекс READY.

## Git и условия запуска

Локальные `HEAD`, `main`, `origin/main` и удалённая `refs/heads/main` на `bd971e842329a3c4cfa820f22b1a9a8719364b17`. GitHub REST подтвердил для PR #247 `merged=true`, base `main` и тот же merge SHA. Из чистого дерева создана ветка `infra/ca-sec-07h-04b-cloud-preparation`. Использованы [04A](ca-sec-07h-04-production-preparation.md), [runbook](ca-sec-07h-04-cloud-operations.md) и `scripts/productionIdentity.json`. Состав A–G и список 15 managed Run services сверены с разрешением владельца. Deployment entrypoint и guard сохранены.

Google Cloud вернул `ski-school-8f3ca`, `782358732601`, `ACTIVE`. Назначенный владельцем deploy principal совпал с активными Firebase CLI и `gcloud` accounts. Impersonation и переопределения credentials отсутствовали. Первичная проверка выполнена в 13:26–13:30 UTC. При возобновлении в 13:41 UTC совпали 55 Functions, 69 индексов и project IAM etag `BwZbS4OkajI=`. Оператор подтвердил project `getIamPolicy`/`setIamPolicy`, `iam.serviceAccounts.create`, `iam.roles.create`, `datastore.indexes.create/list` и `getIamPolicy`/`setIamPolicy` на обоих buckets, secret, repository, 15 Run services и обеих новых SA. Результаты `testIamPermissions` для оператора записаны отдельно от effective IAM.

## Production baseline и сохранность

Сравнение с [Functions](ca-sec-07h-prod.json), [инфраструктурным снимком](ca-sec-07h-infra.json) и [повторной сверкой 04A](ca-sec-07h-04-production-preparation.md). После A–D baseline проверен в 13:45–13:46 UTC. После F и G повторена адресная сверка затронутых ресурсов, релизных поверхностей и ограниченных агрегатов в 16:50–16:56 UTC.

| Поверхность | Согласованный baseline | Наблюдение 04B |
| --- | --- | --- |
| Functions Gen 2 | 55 в `us-central1` | 55. Имена, update times, references Cloud Build и revisions совпали. Runtime и Build всех 55 используют `782358732601-compute@developer.gserviceaccount.com`. |
| Cloud Run | 55 services | 55. Latest ready revisions и traffic allocation совпали. |
| Eventarc | 8 в `eur3` | 8. Имена, UID, update times, identity, destination, transport и нормализованные фильтры совпали. |
| Scheduler | 7 ENABLED в `us-central1` | 7. Имена, state, schedule, timezone, URI и OIDC identity совпали. Все используют прежнюю Compute SA, POST и deadline `180s`. У всех audience равен URI, retry overrides отсутствуют. |
| Primary Hosting | `11beb5df338530da` | `11beb5df338530da` FINALIZED. |
| Secondary Hosting (`carveacademy`) | `c192bf56498d0e4a` | `c192bf56498d0e4a` FINALIZED. |
| Firestore Rules | `621b219b-01bd-4a23-abfa-e19d9e8718e1` | Совпало при чтении активного release. |
| Storage Rules | `cef9700f-a71a-4994-bfe9-67219d6fae00` | Совпало при чтении активного release. |
| Firestore indexes | 69 READY, LIVE-индекс отсутствует | 70 READY. Исходные 69 записей совпали по именам, scope, density и последовательности полей. Единственная дельта — `CICAgJil_p8K`, `verified_chat_messages`, `COLLECTION`. TEST index delta 0. |
| Firestore `(default)` | `eur3`, PITR и delete protection включены | Подтверждено. `earliestVersionTime` — `2026-12-06T13:27:00Z`. |
| Backups | Daily, retention 14 дней | Подтверждено. Последний READY snapshot `2026-12-12T23:09:33.957141Z`, expiry `2026-12-26T23:09:33.957141Z`. |
| Project IAM | 23 прямых bindings, etag `BwZbS4OkajI=` | 26, etag `BwZihBqMcxE=`. Четыре additions, включая member на существующем `roles/eventarc.eventReceiver`. Все прежние members, bindings и conditions сохранены по сравнению с policy до каждой записи. |

На `(default)` выполнены агрегаты `count` с пределом 100 и чтение единственного поля настройки. `bookings`, `course_enrollments`, `payments`, `booking_attendance_outcome_work`, `course_enrollment_outcome_work` — по 0. Все `monetary_events` — 1, тот же объём у `dataScope=test` и `reasonCode=test_wallet_seed`. LIVE — 0. В `domain_outbox` две pending `operational/in_app`, pending `transactional` — 0. `starter_credit.amountKzt` — 0. Повтор в 16:56 UTC совпал с baseline по всем этим агрегатам. Firestore, Storage и Auth application data в рамках этапа не изменялись.

### IAM policies затрагиваемых ресурсов

Policy reads запрашивали version 3. При записи передавались version 3 и актуальный etag. Каждая запись перечитана и сравнена с точной ожидаемой дельтой. Перед F подтверждены пять scoped policies, прежние etag 15 Run policies и пустые direct policies обеих SA. Для project policy подтверждены сохранность шести service-agent grants, трёх legacy Editor members и прежнего Owner.

| Ресурс | Состояние policy до и после |
| --- | --- |
| `ski-school-8f3ca.firebasestorage.app` | 2 → 3 bindings, `CAE=` → `CAI=`. Добавлен R. |
| `gcf-v2-sources-782358732601-us-central1` | 4 → 5 bindings, `CAE=` → `CAI=`. Добавлен B. |
| `us-central1/gcf-artifacts` | 0 → 1 binding, `ACAB` → `BwZihBxGqsI=`. Добавлен B. |
| `GUEST_ACTION_TOKEN_SECRET` | 1 binding до и после, `BwZaMiA2MdY=` → `BwZihBo/8OM=`. R добавлен в существующий binding. Версия `1` — `ENABLED` по metadata. |
| Обе dedicated SA | До A — HTTP 404. После A — обе `EXISTS`, `enabled`, user-managed keys `0`, прямых bindings `0`, etag `ACAB` у каждой. |
| 8 Eventarc Run services из матрицы | 0 → 1 binding на каждом. |
| 7 Scheduler Run services из матрицы | По 1 binding до и после. R добавлен к имеющимся members на каждом. |

Для проверенных bucket, repository, secret и Run policies число условий равно 0. На всех 15 Run services подтверждён единственный добавленный R grant. `allUsers` и `allAuthenticatedUsers` отсутствуют в затронутых policies.

## Mutation ledger

13 декабря 2026 года, UTC. Проект всех строк — `ski-school-8f3ca` (`782358732601`). **27 фактических записей**. Сохранены 11 записей A–D, добавлены 15 записей F и одна G. R и B означают указанные ниже dedicated service-account principals. Все 23 IAM grants unconditional. Для каждой строки `ADDED` прежний grant отсутствовал, policy после записи совпала с ожидаемой, остальные bindings и audit configs сохранены.

| UTC | Операция | Exact resource / principal | До → после и проверка | Компенсация |
| --- | --- | --- | --- | --- |
| 13:41:43.842 | A `CREATED` | `projects/ski-school-8f3ca/serviceAccounts/carve-functions-runtime@ski-school-8f3ca.iam.gserviceaccount.com` | HTTP 404 → enabled, keys 0, UID `105713333373122532768`, direct IAM `ACAB` | Удаление или отключение требует отдельного решения |
| 13:41:50.075 | A `CREATED` | `projects/ski-school-8f3ca/serviceAccounts/carve-functions-build@ski-school-8f3ca.iam.gserviceaccount.com` | HTTP 404 → enabled, keys 0, UID `117125223731967589392`, direct IAM `ACAB` | Удаление или отключение требует отдельного решения |
| 13:41:56.474 | B `CREATED` | `projects/ski-school-8f3ca/roles/CarveRuntimeAuth` | HTTP 404 → `GA`, ровно `firebaseauth.users.get`, `firebaseauth.users.update`, etag `BwZihBa1BBE=` | Удаление или отключение требует отдельного решения |
| 13:42:37.254 | C `ADDED` | `projects/ski-school-8f3ca`, R `roles/datastore.user` | `BwZbS4OkajI=` → `BwZihBkjMCU=` | Снять только R из этой роли на проекте |
| 13:42:42.570 | C `ADDED` | `projects/ski-school-8f3ca`, R `roles/eventarc.eventReceiver` | `BwZihBkjMCU=` → `BwZihBl0eqo=` | Снять только R, сохранив legacy members роли |
| 13:42:48.486 | C `ADDED` | `projects/ski-school-8f3ca`, R `projects/ski-school-8f3ca/roles/CarveRuntimeAuth` | `BwZihBl0eqo=` → `BwZihBnLED4=` | Снять только R из custom-role binding на проекте |
| 13:42:51.873 | C `ADDED` | `gs://ski-school-8f3ca.firebasestorage.app`, R `roles/storage.objectUser` | `CAE=` → `CAI=` | Снять только R из этой роли на bucket |
| 13:42:55.898 | C `ADDED` | `projects/ski-school-8f3ca/secrets/GUEST_ACTION_TOKEN_SECRET`, R `roles/secretmanager.secretAccessor` | `BwZaMiA2MdY=` → `BwZihBo/8OM=` | Снять только R, сохранив legacy members роли |
| 13:43:00.925 | D `ADDED` | `projects/ski-school-8f3ca`, B `roles/logging.logWriter` | `BwZihBnLED4=` → `BwZihBqMcxE=` | Снять только B из этой роли на проекте |
| 13:43:04.307 | D `ADDED` | `gs://gcf-v2-sources-782358732601-us-central1`, B `roles/storage.objectViewer` | `CAE=` → `CAI=` | Снять только B из этой роли на bucket |
| 13:43:29.894 | D `ADDED` | `projects/ski-school-8f3ca/locations/us-central1/repositories/gcf-artifacts`, B `roles/artifactregistry.writer` | `ACAB` → `BwZihBxGqsI=` | Снять только B из этой роли на repository |
| 13:59:55–14:00:03 | E `SKIPPED` | D на R и B SA | Обе прямые проверки PASS. Policy обеих SA `ACAB`, direct bindings 0. Troubleshooter сохраняет `UNKNOWN_INFO`. | Дельты нет |
| 14:04:26.311 | G `CREATED` | `projects/ski-school-8f3ca/databases/(default)/collectionGroups/verified_chat_messages/indexes/CICAgJil_p8K` | `ABSENT` → `READY`; `COLLECTION`, `isHomework ASC, timestamp DESC, __name__ DESC`. Сохранены 69 прежних индексов. TEST delta 0. | Сохранить при application rollback |

Первичная попытка D для пустой repository policy остановилась локально до отправки записи. После исправления обработки пустого списка bindings и повторной проверки `ACAB` применена единственная запись в 13:43:29.894 UTC.

### Операция F · Cloud Run

На каждом сервисе `projects/ski-school-8f3ca/locations/us-central1/services/<имя>` добавлен только R в `roles/run.invoker` без condition. Для каждой строки проверены policy version 3 с актуальным etag, точная дельта и сохранность прежних bindings. Effective результат относится к `run.routes.invoke` для R. Время записи сверено с Cloud Audit Logs. Компенсация каждой строки — снять только добавленного R на этом сервисе после отдельного разрешения.

| Cloud Run service | Запись UTC | Etag до → после | Mutation и effective |
| --- | --- | --- | --- |
| `deliverdomainoutboxoncreate` | 14:01:44.157 | `ACAB` → `BwZihF2DlqA=` | `ADDED` · `CAN_ACCESS` |
| `synccourseenrollmentoutcomework` | 14:01:51.660 | `ACAB` → `BwZihF31yBg=` | `ADDED` · `CAN_ACCESS` |
| `syncguestbookingconfirmationwork` | 14:01:59.203 | `ACAB` → `BwZihF5oGPI=` | `ADDED` · `CAN_ACCESS` |
| `syncguestenrollmentconfirmationwork` | 14:02:05.940 | `ACAB` → `BwZihF7QDbQ=` | `ADDED` · `CAN_ACCESS` |
| `syncguestpaymentconfirmationwork` | 14:02:12.887 | `ACAB` → `BwZihF85O0Y=` | `ADDED` · `CAN_ACCESS` |
| `syncinstructorlessonrevenuebooking` | 14:02:19.884 | `ACAB` → `BwZihF+kI1k=` | `ADDED` · `CAN_ACCESS` |
| `syncinstructorlessonrevenuepayment` | 14:02:26.120 | `ACAB` → `BwZihGACwUY=` | `ADDED` · `CAN_ACCESS` |
| `synclessonbookingattendanceoutcomework` | 14:02:33.606 | `ACAB` → `BwZihGB1FSo=` | `ADDED` · `CAN_ACCESS` |
| `scheduleddeliverdomainoutbox` | 14:02:39.943 | `BwZde6li8Dc=` → `BwZihGDW8Fo=` | `ADDED` · `CAN_ACCESS` |
| `scheduledexpireguestcoursereservations` | 14:02:46.684 | `BwZbTs5+yao=` → `BwZihGE9OdQ=` | `ADDED` · `CAN_ACCESS` |
| `scheduledexpireguestlessonreservations` | 14:02:53.585 | `BwZa6KktB7U=` → `BwZihGGmegc=` | `ADDED` · `CAN_ACCESS` |
| `scheduledpurgeexpirednotifications` | 14:03:01.151 | `BwZYsdJd95M=` → `BwZihGIaTFI=` | `ADDED` · `CAN_ACCESS` |
| `scheduledreconcileguestconfirmationmismatches` | 14:03:08.128 | `BwZabh+G8hQ=` → `BwZihGKFHpU=` | `ADDED` · `CAN_ACCESS` |
| `scheduledresolvecourseenrollmentoutcomes` | 14:03:15.448 | `BwZbcZz14wo=` → `BwZihGL0niw=` | `ADDED` · `CAN_ACCESS` |
| `scheduledresolvelessonbookingattendanceoutcomes` | 14:03:22.212 | `BwZbC5pEkO4=` → `BwZihGNa2ko=` | `ADDED` · `CAN_ACCESS` |

Cloud Audit Logs зафиксировал один запрос CreateIndex для G. Firestore operation завершилась в `14:10:17.465921Z` со статусом `SUCCESSFUL`. Она вернула индекс `CICAgJil_p8K`, подтверждённый как `READY` итоговым inventory. Исходные записи сопоставлены по полному имени и сигнатуре. [Firestore CreateIndex API](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.collectionGroups.indexes/create).

## Scoped и effective IAM

R — `carve-functions-runtime@ski-school-8f3ca.iam.gserviceaccount.com`. B — `carve-functions-build@ski-school-8f3ca.iam.gserviceaccount.com`. D — deployment principal, подтверждённый владельцем и сверенный с Firebase CLI и `gcloud`. В строках с несколькими permissions статус относится к каждой указанной паре. `UNKNOWN` означает отсутствие авторитетного решения.

### Direct actAs и PAB

- `ACTAS_DIRECT_PERMISSION_CHECK: PASS` на Runtime и Build. OAuth UserInfo подтвердил фактический caller. Impersonation и переопределения credentials отсутствовали. SA IAM API вернул `iam.serviceAccounts.actAs` на обоих точных Production resources. Проверки повторены непосредственно перед F и G. На обеих SA прямые bindings остались пустыми.
- `POLICY_TROUBLESHOOTER: UNKNOWN_INFO` на обеих SA. Allow granted, Deny not denied, `PAB_ACCESS_STATE_UNKNOWN_INFO`. Это результат `DIAGNOSTIC_LIMITATION`. Положительный прямой результат принят владельцем только для F и G.
- `PAB_VISIBILITY: LIMITED`. Resource Manager `getAncestry` вернул только Production project, без folder или organization ancestor. IAM v3 `searchTargetPolicyBindings` вернул HTTP 200 и 0 bindings непосредственно на проверенном project principal set. Org-owned policies и применимые D principal sets полностью не видны. Первичное обращение к v3 с фильтром вернуло `INVALID_FILTER`, снятие фильтра устранило ошибку. [Поиск PAB bindings](https://docs.cloud.google.com/iam/docs/principal-access-boundary-policies-view).

`CONFIGURATION_VERIFIED` относится к прямым настройкам ресурсов. `DIRECT_PERMISSION_CHECK_PASS` относится к проверенному authenticated caller. `EFFECTIVE_IAM_VERIFIED` требует авторитетного решения для указанной пары. `CONFIRMED_ACCESS_DENIED` означает `CANNOT_ACCESS`, в том числе ожидаемые отрицательные проверки. `DIAGNOSTIC_LIMITATION` фиксирует конкретное ограничение API или видимости, при котором effective результат остаётся `UNKNOWN`.

| Principal | Role | Resource | Mutation | Effective verification |
| --- | --- | --- | --- | --- |
| R | `roles/datastore.user` | Project grant, проверка на Firestore `(default)` | `ADDED` | На точной БД `datastore.entities.get/list/create/update/delete` — `UNKNOWN`. Troubleshooter вернул HTTP 400 `INVALID_ARGUMENT` с ошибкой full resource name для обоих вариантов проекта, по ID и number. На project parent все пять permissions — `CAN_ACCESS`, только дополнительное evidence. |
| R | `roles/eventarc.eventReceiver` | Production project | `ADDED` | `eventarc.events.receiveEvent` — `CAN_ACCESS`. |
| R | `projects/ski-school-8f3ca/roles/CarveRuntimeAuth` | Production Firebase Auth | `ADDED` | `firebaseauth.users.get/update` — `CAN_ACCESS`. `firebaseauth.users.create/delete` и `resourcemanager.projects.setIamPolicy` — `CANNOT_ACCESS`. |
| R | `roles/storage.objectUser` | `ski-school-8f3ca.firebasestorage.app` | `ADDED` | `storage.objects.get/list/create/update/delete` — `CAN_ACCESS`. Чтение Build source bucket — `CANNOT_ACCESS`. |
| R | `roles/secretmanager.secretAccessor` | `GUEST_ACTION_TOKEN_SECRET`, версия `1` | `ADDED` | `secretmanager.versions.access` — `CAN_ACCESS` на parent secret и на версии `1` по имени с project number. Версия `ENABLED` по metadata. |
| B | `roles/logging.logWriter` | Production project | `ADDED` | `logging.logEntries.create` — `CAN_ACCESS`. |
| B | `roles/storage.objectViewer` | `gcf-v2-sources-782358732601-us-central1` | `ADDED` | `storage.objects.get/list` — `CAN_ACCESS`. `storage.objects.get` на media и `secretmanager.versions.access` на версии `1` — `CANNOT_ACCESS`. Firestore на точной БД — `UNKNOWN`, project parent `datastore.entities.get` — ожидаемый `CANNOT_ACCESS`. |
| B | `roles/artifactregistry.writer` | `us-central1/gcf-artifacts` | `ADDED` | `artifactregistry.repositories.uploadArtifacts` — `CAN_ACCESS`. |
| D | `roles/iam.serviceAccountUser` при необходимости | R SA | `SKIPPED` | `iam.serviceAccounts.actAs` — `UNKNOWN_INFO` по email и UID. Allow granted, Deny not denied, `PAB_ACCESS_STATE_UNKNOWN_INFO`. `testIamPermissions` вернул permission. |
| D | `roles/iam.serviceAccountUser` при необходимости | B SA | `SKIPPED` | `iam.serviceAccounts.actAs` — `UNKNOWN_INFO` по email и UID. Allow granted, Deny not denied, `PAB_ACCESS_STATE_UNKNOWN_INFO`. `testIamPermissions` вернул permission. |
| D | Существующие права выпуска | Production Functions project/region и 55 действующих Functions | `SKIPPED` | Project `cloudfunctions.functions.list/create/sourceCodeSet/setIamPolicy` — `UNKNOWN_INFO`. На точных ресурсах все 110 пар `get/update` — `UNKNOWN_INFO` по PAB. Прямой Functions v2 `testIamPermissions` вернул обе permissions на всех 55. |
| D | Существующие права выпуска | 7 Production Scheduler jobs | `SKIPPED` | `cloudscheduler.jobs.get/update` — `UNKNOWN_INFO` по PAB для всех 14 пар с project number. Проба с project ID вернула HTTP 400. Семь точных GET успешны. Project `testIamPermissions` вернул `get/update`. |
| D | Существующие права выпуска | Production Rules и оба Hosting sites | `SKIPPED` | Project `firebaserules.rulesets.get/create`, `firebaserules.releases.get/create/update` и `firebasehosting.sites.get/update` — `UNKNOWN_INFO`, прямой project API вернул все. На обоих точных Rules releases `get/update` — `UNKNOWN_INFO`, для Storage разделитель в release ID передан как `%2F`. Для Hosting site Troubleshooter отверг имена с project ID и project number с HTTP 400. GET обеих Hosting versions и обоих Rules releases успешен. |
| D | Существующие права выпуска | Parent и 12 будущих Run services в `us-central1` | `SKIPPED` | `run.services.create` на project parent — `UNKNOWN_INFO`. Применимость условий и `run.services.get/getIamPolicy/setIamPolicy` на каждом будущем resource входят в rollout acceptance. |

Для R на 15 существующих Run services `run.routes.invoke` до F был `CANNOT_ACCESS` и после F стал `CAN_ACCESS` на каждом. Точные результаты и дельты приведены в [журнале операции F](#операция-f--cloud-run). Worker и Scheduler endpoints для проверки не вызывались.

Policy Troubleshooter REST `v3beta` вызывался с `x-goog-user-project: ski-school-staging` и Production resources. Контрольная legacy Compute SA на `scheduledexpireguestlessonreservations` для `run.routes.invoke` вернула `CAN_ACCESS` перед A. Первый проход после A–D охватил 186 пар, включая 142 ответа HTTP 429. После F и G оставшиеся пары обрабатывались последовательно с ограниченным exponential backoff после 429 и учётом `Retry-After`. Основной повтор зарегистрировал 23 попытки backoff. Две пары Functions с оставшимся 429 получили `UNKNOWN_INFO` в заключительном запросе. Для всех 110 пар `get/update` из [Production inventory](ca-sec-07h-prod.json) итог — `UNKNOWN_INFO` по PAB. Пары D с `UNKNOWN_INFO` показали Allow granted и Deny not denied. [Метод и права проверки](https://docs.cloud.google.com/policy-intelligence/docs/reference/policytroubleshooter/rest/v3beta/iam/troubleshoot).

HTTP 400 для Firestore `(default)` и Hosting site содержит `INVALID_ARGUMENT` и отклоняет `accessTuple.fullResourceName` как недопустимое имя ресурса. Для того же Scheduler job подстановка project number устранила ошибку имени. Для Storage Rules точный release ID принят с кодированным `%2F`. Тестирование заведомо отвергнутых форм остановлено.

| Production service agent | Прямой grant на проекте | Effective verification |
| --- | --- | --- |
| Cloud Functions `gcf-admin-robot` | `roles/cloudfunctions.serviceAgent` | `cloudbuild.builds.create` на проекте и `iam.serviceAccounts.actAs` на B — `UNKNOWN_INFO`, PAB unknown. |
| Cloud Build `gcp-sa-cloudbuild` | `roles/cloudbuild.serviceAgent` | `iam.serviceAccounts.getAccessToken` на B — `UNKNOWN_INFO`, PAB unknown. |
| Eventarc `gcp-sa-eventarc` | `roles/eventarc.serviceAgent` | `pubsub.topics.create` и `pubsub.subscriptions.create` на проекте, `pubsub.topics.get` на всех 8 точных topics и `pubsub.subscriptions.get` на всех 8 точных subscriptions — `UNKNOWN_INFO`. |
| Pub/Sub `gcp-sa-pubsub` | `roles/pubsub.serviceAgent` | `iam.serviceAccounts.getOpenIdToken` на R — `UNKNOWN_INFO`, PAB unknown. |
| Scheduler `gcp-sa-cloudscheduler` | `roles/cloudscheduler.serviceAgent` | `iam.serviceAccounts.getOpenIdToken` на R — `UNKNOWN_INFO`, PAB unknown. |
| Cloud Run `serverless-robot-prod` | `roles/run.serviceAgent` | `artifactregistry.repositories.downloadArtifacts` на `gcf-artifacts` — `UNKNOWN_INFO`, Allow granted, Deny not denied, PAB unknown. |

Будущие resource-level проверки для release acceptance относятся к шести HTTP targets `chatMessagesStream`, `mutateChatMessage`, `protectedImages`, `queryChatMessages`, `queryScopedClientDocuments`, `revokeOwnAdministratorSessions` и шести signal targets `syncClientActivitySignal`, `syncClientCourseContentSignal`, `syncClientCourseSignal`, `syncClientInstructorSignal`, `syncClientNotificationSignal`, `syncClientUserSignal`. После отдельно разрешённого CREATE сверить точную policy каждого Run service, expected invoker из 04A, доступ соответствующего principal и сохранность остальных bindings. До CREATE подтвердить полномочия на родительских ресурсах и условия, зависящие от имени target.

## Блокеры и rollback readiness

1. В CA-SEC-07H-05 передать точные пары с `PAB_ACCESS_STATE_UNKNOWN_INFO` проверяющему, который уже имеет видимость применимых principal sets и policy definitions. Повторить v3beta, сохранив Allow, Deny и PAB. Если такой доступ отсутствует, запросить диагностику Google Cloud Support по методу, full resource name, UTC и коду результата. Для service agents приложить доступные Cloud Audit Logs `authorizationInfo` по тому же principal, resource и permission за существующие операции. Совпадение фактической пары обязательно. Для новых identities исторических событий может не быть. [Cloud Audit Logs AuthorizationInfo](https://docs.cloud.google.com/logging/docs/reference/audit/auditlog/rest/Shared.Types/AuditLog#AuthorizationInfo).
2. Для Firestore `(default)` и Hosting sites, чьи exact names отвергнуты с HTTP 400, запросить у Google поддерживаемое resource-name representation или read-only диагностическую оценку для того же principal/resource/permission. Project-level results, fingerprint policies, успешные GET и прямой `testIamPermissions` доступны как дополнительное evidence. Они не закрывают database-specific permissions, авторизацию записи или service-agent PAB. До rollout получить достаточное подтверждение либо отдельное решение владельца о допустимом альтернативном evidence.
3. Rollback требует отдельного согласования и проверки зависимостей. Перед каждой компенсацией заново прочитать policy v3, использовать актуальный etag и после записи сверить остальные members. Применимы только восемь точных команд C–D и список 15 F ниже. SA и custom role требуют отдельного решения. LIVE-индекс сохраняется при application rollback.

```powershell
$project = 'ski-school-8f3ca'
$r = 'serviceAccount:carve-functions-runtime@ski-school-8f3ca.iam.gserviceaccount.com'
$b = 'serviceAccount:carve-functions-build@ski-school-8f3ca.iam.gserviceaccount.com'
gcloud artifacts repositories remove-iam-policy-binding gcf-artifacts --project=$project --location=us-central1 --member=$b --role=roles/artifactregistry.writer --condition=None
gcloud storage buckets remove-iam-policy-binding gs://gcf-v2-sources-782358732601-us-central1 --project=$project --member=$b --role=roles/storage.objectViewer --condition=None
gcloud projects remove-iam-policy-binding $project --member=$b --role=roles/logging.logWriter --condition=None
gcloud secrets remove-iam-policy-binding GUEST_ACTION_TOKEN_SECRET --project=$project --member=$r --role=roles/secretmanager.secretAccessor --condition=None
gcloud storage buckets remove-iam-policy-binding gs://ski-school-8f3ca.firebasestorage.app --project=$project --member=$r --role=roles/storage.objectUser --condition=None
gcloud projects remove-iam-policy-binding $project --member=$r --role=projects/ski-school-8f3ca/roles/CarveRuntimeAuth --condition=None
gcloud projects remove-iam-policy-binding $project --member=$r --role=roles/eventarc.eventReceiver --condition=None
gcloud projects remove-iam-policy-binding $project --member=$r --role=roles/datastore.user --condition=None

$runServices = @(
  'scheduledexpireguestlessonreservations',
  'syncinstructorlessonrevenuebooking',
  'scheduledresolvecourseenrollmentoutcomes',
  'scheduledresolvelessonbookingattendanceoutcomes',
  'scheduleddeliverdomainoutbox',
  'scheduledpurgeexpirednotifications',
  'synccourseenrollmentoutcomework',
  'syncguestenrollmentconfirmationwork',
  'scheduledreconcileguestconfirmationmismatches',
  'syncguestpaymentconfirmationwork',
  'syncinstructorlessonrevenuepayment',
  'synclessonbookingattendanceoutcomework',
  'scheduledexpireguestcoursereservations',
  'deliverdomainoutboxoncreate',
  'syncguestbookingconfirmationwork'
)
foreach ($service in $runServices) {
  gcloud run services remove-iam-policy-binding $service --project=$project --region=us-central1 --member=$r --role=roles/run.invoker --condition=None
  if ($LASTEXITCODE -ne 0) { throw "Rollback stopped at $service" }
}
```

[Project IAM CLI](https://docs.cloud.google.com/sdk/gcloud/reference/projects/remove-iam-policy-binding) · [Storage IAM CLI](https://docs.cloud.google.com/sdk/gcloud/reference/storage/buckets/remove-iam-policy-binding) · [Artifact Registry IAM CLI](https://docs.cloud.google.com/sdk/gcloud/reference/artifacts/repositories/remove-iam-policy-binding).

Production и Staging deployment, initial transition, изменения Functions, Cloud Run revisions и traffic, Scheduler, Eventarc, Staging IAM и API, чтение secret payload и записи данных не выполнялись. CA-SEC-07H-05 — Release candidate acceptance для оставшегося evidence. Этап 05 не начат. Rollout требует отдельного разрешения.
