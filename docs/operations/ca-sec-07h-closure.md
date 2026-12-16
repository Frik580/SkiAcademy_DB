# CA-SEC-07H · Закрытие и приёмка Production release

**CA-SEC-07H — DONE · 15 декабря 2026.** Production `ski-school-8f3ca` переведён на release candidate с выделенными Runtime/Build identities. `AUTHENTICATED UI SMOKE — PASS, OWNER VERIFIED`. Коммерческие операции и изоляция данных в Production — `NOT VERIFIED` (§5).

Связанные документы: [готовность](ca-sec-07h-production-readiness.md), [приёмка кандидата 05](ca-sec-07h-05-release-candidate-acceptance.md), [подготовка 04B](ca-sec-07h-04b-cloud-preparation.md), [совместимость данных 02/03](ca-sec-07h-02-data-compatibility.md).

## 1. Итоговый Production baseline

| Поверхность                | Состояние                                                                                                                                                                                     | Опубликованный SHA                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Functions                  | 67/67 ACTIVE, Node.js 22, us-central1. Runtime `carve-functions-runtime`, builder `carve-functions-build`. Run `latestReady = latestCreated`, все revisions новые, незавершённых operations 0 | `9264bf5b3b0dcffef789fb943910b411fd1f8485` |
| Eventarc                   | 14/14 ACTIVE (8 заменённых по D-1 + 6 новых client signals), eur3, OIDC runtime, без осиротевших topics/subscriptions                                                                         | `9264bf5b`                                 |
| Scheduler                  | 7/7 ENABLED, OIDC `carve-functions-runtime`, расписания прежние                                                                                                                               | `9264bf5b`                                 |
| Run invokers               | 12/12 запланированных ADD. Публичного binding на не-HTTP services нет. Etags 15 прежних invoker policies равны baseline                                                                       | —                                          |
| Project IAM                | etag `BwZihBqMcxE=` равен baseline, изменений нет                                                                                                                                             | —                                          |
| Firestore Rules            | `projects/ski-school-8f3ca/rulesets/5ab4fad0-f7a9-48ec-990d-5a8102221ab4`                                                                                                                     | `f12707508038970171efaf85c9ad1ec005b2ab9d` |
| Storage Rules              | `projects/ski-school-8f3ca/rulesets/64243e45-f36c-4cce-8689-4bf676fb4a2b`                                                                                                                     | `f1270750`                                 |
| Hosting `ski-school-8f3ca` | version `9c7f4832672c09a5`, build-info production, dirty=false, built 2026-12-15T16:47:43.546Z                                                                                                | `f1270750`                                 |
| Hosting `carveacademy`     | clone, version `14801a9717bed944`, build-info совпадает с primary                                                                                                                             | `f1270750`                                 |
| Indexes                    | без изменений в выпуске. LIVE-индекс `verified_chat_messages` READY с 04B                                                                                                                     | —                                          |
| Firestore recovery         | PITR и delete protection включены. Backup на момент approval: `6e0335ac-1f78-4393-8cc2-5615dd06779a`, snapshot 2026-12-13T23:17:07Z, срок до 2026-12-27                                       | —                                          |

`git diff 9264bf5b..f1270750` затрагивает только `scripts/` и `tests/unit/deploymentProduction.test.ts` (#254, completion scope). Код Functions, `shared`, `src`, Rules и индексы между двумя SHA идентичны.

## 2. Ход выпуска

| Запуск (UTC)                                   | SHA               | Scope                                          | Результат                                                                                                                                             |
| ---------------------------------------------- | ----------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `production-253-r2`, 15.12 14:39–14:48         | `9264bf5b` (#253) | initial full                                   | Functions развёрнуты, guard остановил выпуск на `verify:functions` (`Eventarc replacement deliverDomainOutboxOnCreate`). Rules и Hosting не трогались |
| Partial release acceptance, 15.12 ~14:55–15:00 | `9264bf5b`        | read-only                                      | `PARTIAL_RELEASE_ACCEPTANCE — READY`, событийных потерь не найдено                                                                                    |
| Решение по D-1, 15.12 15:15:20                 | `9264bf5b`        | —                                              | Владелец: **ACCEPTED**                                                                                                                                |
| `production-254`, 15.12 16:46–16:50            | `f1270750` (#254) | normal completion: firestore, storage, hosting | `DEPLOYED_AND_VERIFIED`, `Production Hosting Sync: PASS`. CI run 49577340551 (`quality`, `Playwright E2E`) success                                    |

Approval completion-запуска: один запуск, TTL до 17:41:24Z, `acceptedDeviations: ["D-1"]`. Recovery sidecar: `localRehearsal PASS`, `cloudRehearsal WAIVED_BY_OWNER`, `liveRollback NOT_VERIFIED`. Evidence и approval хранятся вне репозитория у владельца.

## 3. Принятое отклонение D-1

План требовал in-place PATCH восьми существующих Eventarc triggers с сохранением name/uid/transport. Firebase CLI заменил их (~14:46:13–14:46:18Z), guard корректно зафиксировал replacement и остановил выпуск. Отклонение не скрыто: исходный baseline и post-Functions snapshot хранятся раздельно, соответствие old → new сохранено в evidence.

Влияние на доставку не обнаружено. Восемь заменённых функций имели 0 вызовов за 7 дней, `bookings`, `payments`, `course_enrollments` пусты, backlog Pub/Sub 0 (включая старые subscriptions до удаления), новых outbox и dead letters в окне нет, reconcilers отрабатывали каждые 5 минут без ошибок. Две записи `domain_outbox` в pending с 2026-09-20 существовали до выпуска и к нему не относятся.

Решение владельца: **ACCEPTED** (15.12.2026 15:15:20Z). Решение не разрешало deployment, merge, изменения IAM или rollback. Completion-запуск разрешён отдельным approval.

## 4. Функциональная проверка

**AUTHENTICATED UI SMOKE — PASS, OWNER VERIFIED.** Владелец лично проверил Production после выпуска:

| Область               | Результат     |
| --------------------- | ------------- |
| Публичная часть сайта | PASS          |
| Авторизация           | PASS          |
| Кабинет ученика       | PASS          |
| Кабинет инструктора   | PASS          |
| Панель администратора | PASS          |
| Видимые ошибки        | не обнаружены |

Ограничения проверки:

- Ручная визуальная проверка владельцем существующими учётными записями. Агент её не воспроизводил, протокол по UTC/ролям/сайтам и сравнение значений с baseline не составлялись.
- Без записей: тестовые данные, TEST Sessions, платежи и уведомления не создавались.
- Не охвачены отрицательные сценарии доступа, natural tick каждого job за +24 ч и повторные пороги мониторинга [§19 готовности](ca-sec-07h-production-readiness.md#19-monitoring-and-stop-conditions).

## 5. NOT VERIFIED

| Область                                                                                                        | Статус            | Причина                                                                                            |
| -------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------- |
| Коммерческие операции: оплата Booking/Course/guest, Wallet debit/credit, refund, correction, Revenue           | NOT VERIFIED      | mutating smoke исключён, тестовые данные запрещены                                                 |
| Изоляция данных в Production: cross-Account/Participant deny, чужие threads и media, отзыв доступа инструктора | NOT VERIFIED      | отрицательные сценарии не выполнялись                                                              |
| Доставка критических событий в живом трафике (guest confirmation, notifications, outcome work)                 | NOT VERIFIED      | событий в окне не было, отсутствие событий не доказывает delivery                                  |
| Live rollback                                                                                                  | NOT VERIFIED      | облачная репетиция снята владельцем                                                                |
| Waivers S (EV-01–03, EV-08, R1/R3 automated evidence)                                                          | не перенесены в P | см. [§20 готовности](ca-sec-07h-production-readiness.md#20-accepted-exceptions-and-residual-risks) |

Проверка этих областей — отдельное решение владельца с согласованным scope. Без него тестовые данные в Production не создаются.

## 6. Вынесено в отдельный этап: CA-SEC-07I · Production IAM cleanup

Все пункты — IAM mutations. Каждый требует свежей policy с etag, inventory потребителей и отдельного approval владельца. В CA-SEC-07H ничего из этого не выполнялось.

1. Снять `roles/run.invoker` у Compute default SA с семи Scheduler services (остался рядом с `carve-functions-runtime`, etag не менялся с baseline).
2. Подтвердить нулевое использование прежней Compute identity (Functions, Eventarc и Scheduler её уже не используют), затем снять её project-level `run.invoker`, `eventarc.eventReceiver` и accessor на `GUEST_ACTION_TOKEN_SECRET`.
3. Отдельное решение по Editor у Compute default, App Engine default и `cloudservices` после inventory сторонних потребителей и доказательства независимого recovery-доступа ([§10 готовности](ca-sec-07h-production-readiness.md#10-iam-and-infrastructure-readiness)).
4. Пересмотреть `actAs` deploy principal на Runtime/Build SA, принятый владельцем для подготовки 04B: оставить для штатных выпусков или сузить.
5. Закрыть `UNKNOWN_INFO` Policy Troubleshooter по PAB, если в cleanup понадобится effective-доказательство.

До закрытия CA-SEC-07I parity с 07F по удалению прежних широких ролей не заявляется.

**Update 16.12.2026:** CA-SEC-07I — DONE, итог и сохранённые privileges — в [закрытии 07I](ca-sec-07i-closure.md).

## 7. Roadmap

| Этап                                                                                                                      | Статус                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| CA-SEC-07F · Staging release acceptance                                                                                   | DONE                                                                                                          |
| CA-SEC-07G · Functional release acceptance                                                                                | DONE                                                                                                          |
| CA-SEC-07H · Production readiness, guarded release, acceptance                                                            | **DONE**                                                                                                      |
| CA-SEC-07I · Production IAM cleanup (§6)                                                                                  | **DONE**, [закрытие](ca-sec-07i-closure.md)                                                                   |
| Коммерческая проверка и изоляция данных в Production (§5)                                                                 | BACKLOG, решение владельца о scope без тестовых данных или с согласованными fixtures                          |
| Backlog коммерческого запуска: три LIVE-курса старого формата, две pending obligations, непарная связь Account–Instructor | BACKLOG, решения владельца ([§22 готовности](ca-sec-07h-production-readiness.md#22-owner-decisions-required)) |

В рамках закрытия deployment, облачные mutations и дополнительные аудиты не выполнялись.
