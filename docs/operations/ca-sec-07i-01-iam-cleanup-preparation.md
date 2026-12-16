# CA-SEC-07I-01 · Подготовка очистки Production IAM

> Исторический документ подготовки. План исполнен в утверждённой владельцем редакции; итог — [закрытие CA-SEC-07I](ca-sec-07i-closure.md).

**VERDICT: READY_FOR_OWNER_APPROVAL (этапы 1–2) · этапы 3–4 ждут решения по recovery-доступу.** Снимок 15.12.2026 ~17:30–17:55 UTC, только read-only. IAM mutations и deployment не выполнялись.

Основа: [закрытие 07H §6](ca-sec-07h-closure.md#6-вынесено-в-отдельный-этап-ca-sec-07i--production-iam-cleanup), [готовность §10](ca-sec-07h-production-readiness.md#10-iam-and-infrastructure-readiness), [04B](ca-sec-07h-04b-cloud-preparation.md), [07F](ca-sec-07f-release-acceptance.md) (Editor Removal на Staging — PASS).

Обозначения: C = `782358732601-compute@developer.gserviceaccount.com`, A = `ski-school-8f3ca@appspot.gserviceaccount.com`, G = `782358732601@cloudservices.gserviceaccount.com`, R = `carve-functions-runtime@…`, B = `carve-functions-build@…`.

## 1. Текущий baseline

| Объект                                  | Состояние                                                                              | etag           |
| --------------------------------------- | -------------------------------------------------------------------------------------- | -------------- |
| Project IAM                             | равен baseline 07H, auditConfigs нет                                                   | `BwZihBqMcxE=` |
| Организация                             | нет (`get-ancestors` возвращает только проект), единственный `roles/owner` — один user | —              |
| Run services                            | 67/67 us-central1, runtime R. Run jobs 0                                               | —              |
| Run invokers                            | 46 `allUsers` (HTTP/callable), 14 только R (Eventarc), 7 R + C (Scheduler)             | —              |
| Scheduler                               | 7/7 ENABLED, OIDC R                                                                    | —              |
| Eventarc / push subscriptions           | 14/14 R / 14/14 OIDC R                                                                 | —              |
| `GUEST_ACTION_TOKEN_SECRET`             | accessor C + R                                                                         | `BwZihBo_8OM=` |
| SA-level policies R, B, C, A, Admin SDK | пусто, user-managed ключей нет                                                         | `ACAB`         |
| Compute Engine API                      | не включён. App Engine app: нет. Cloud Build triggers: 0. Extensions SA: нет           | —              |
| Cloud Build default SA                  | **C**                                                                                  | —              |

Project bindings C, A, G (без условий): C — `editor`, `run.invoker`, `eventarc.eventReceiver`; A — `editor`; G — `editor`.

### Использование прежних identities

| Identity | Конфигурационные потребители                                                                              | Активность                                                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C        | 0 (Run, Eventarc, Scheduler, push, triggers). Последний build от C — 17.11.2026, все builds 14–15.12 от B | `authn_events_count` ~140/ч до окна 13:54–14:54 UTC 15.12 (cutover 14:46), позже точек нет. **У R после 14:54 точек тоже нет — метрика запаздывает, нулевое использование C пока НЕ доказано** |
| A        | 0                                                                                                         | 0 authn за 30 дней, admin-activity логов 0                                                                                                                                                     |
| G        | Google-managed service agent                                                                              | admin-activity логов 0                                                                                                                                                                         |

Data Access audit logs не включены, поэтому отсутствие записей в логах — слабое доказательство. Основное доказательство — inventory конфигурации и метрика authn.

## 2. Подтверждённо избыточные (при выполнении предусловий §4)

| #   | Binding                                           | Почему избыточен                                                                             |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | C `roles/run.invoker` на 7 Scheduler services     | все 7 jobs используют OIDC R, R уже invoker на каждом                                        |
| 2   | C `roles/run.invoker` на проекте                  | ни один caller не использует C                                                               |
| 3   | C `roles/eventarc.eventReceiver` на проекте       | все 14 triggers используют R                                                                 |
| 4   | C `secretAccessor` на `GUEST_ACTION_TOKEN_SECRET` | все 67 services работают от R                                                                |
| 5   | C `roles/editor`                                  | не runtime и не builder штатного выпуска. Прецедент 07F на Staging. Побочный эффект — см. §3 |

## 3. Сохранить

| Binding                                                                                      | Причина                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G `roles/editor`                                                                             | Google APIs Service Agent: Google-managed, обслуживает внутренние операции платформы. Снятие не рекомендуется Google и не даёт выигрыша для приложения                                                                    |
| Все `*.serviceAgent`, `firebaserules.*`, Pub/Sub `tokenCreator`                              | managed service agents                                                                                                                                                                                                    |
| Admin SDK SA (`firebaseauth.admin`, `storage.admin`, `tokenCreator`, `sdkAdminServiceAgent`) | Firebase-managed, вне scope 07I                                                                                                                                                                                           |
| R, B — все текущие bindings                                                                  | канонические runtime/build identities                                                                                                                                                                                     |
| `roles/owner` user                                                                           | единственный административный доступ                                                                                                                                                                                      |
| actAs deploy principal на R/B                                                                | отдельного grant нет: actAs наследуется из `roles/owner`, SA-level policies пусты (04B D — SKIPPED). Убирать нечего. Сужение требует отдельного non-Owner deployer principal, т.е. новой identity — вне ограничений этапа |

## 4. Неопределённые зависимости и предусловия

1. **Метрика C после cutover.** Перед этапом 2: 72 ч подряд `authn_events_count(C) = 0` при `authn_events_count(R) > 0` в том же окне.
2. **Cloud Build default SA = C.** После снятия Editor с C любой build без явного SA (`gcloud builds submit`, Firebase CLI в обход Deploy Guard, функция без явного builder/runtime) упадёт. Для штатного пути это fail-closed, B задан явно в `scripts/productionIdentity.json`. Смена default SA — изменение настроек, вне scope.
3. **A `roles/editor`.** Потребителей нет, authn 0 за 30 дней, но это Firebase-legacy identity (1st-gen functions, исторические интеграции). Классификация: UNCERTAIN → кандидат на удаление после стабильного этапа 3.
4. **Независимый recovery-доступ НЕ ПОДТВЕРЖДЁН.** Один user Owner, нет организации и второго principal. Ни одно из удалений не затрагивает Owner, и Owner может адресно вернуть любой binding. Но потеря этого аккаунта = потеря управления проектом без зависимости от 07I.
5. **PAB `UNKNOWN_INFO`.** Организации нет, PAB-политики в этой иерархии отсутствуют. Для удалений (только уменьшение доступа) effective-доказательство не требуется.
6. Вне scope, на заметку: legacy `782358732601@cloudbuild.gserviceaccount.com` `cloudbuild.builds.builder` не использован в последних 500 builds — кандидат на отдельную волну.

## 5. План удаления

Общие правила каждого этапа: свежая policy и etag до записи, сравнение с этим снимком (иное → STOP), один binding за команду, снимок after, отдельное approval на этап. `remove-iam-policy-binding` делает read-modify-write с etag и сохраняет остальные bindings.

```powershell
$P = "ski-school-8f3ca"
$C = "serviceAccount:782358732601-compute@developer.gserviceaccount.com"
```

**Этап 1 · Scheduler services (риск минимальный).** Для каждого из 7: `scheduledexpireguestlessonreservations`, `scheduledreconcileguestconfirmationmismatches`, `scheduledexpireguestcoursereservations`, `scheduledresolvelessonbookingattendanceoutcomes`, `scheduleddeliverdomainoutbox`, `scheduledresolvecourseenrollmentoutcomes`, `scheduledpurgeexpirednotifications`:

```powershell
gcloud run services remove-iam-policy-binding <service> --region us-central1 --project $P --member $C --role roles/run.invoker
```

Проверка: следующий tick каждого job — HTTP 200 (`gcloud scheduler jobs describe … status`/логи), 403 в Run logs нет. Наблюдение 1 ч + один natural tick суточных jobs.

**Этап 2 · project-level и секрет (после предусловия 1).**

```powershell
gcloud projects remove-iam-policy-binding $P --member $C --role roles/run.invoker --condition None
gcloud projects remove-iam-policy-binding $P --member $C --role roles/eventarc.eventReceiver --condition None
gcloud secrets remove-iam-policy-binding GUEST_ACTION_TOKEN_SECRET --project $P --member $C --role roles/secretmanager.secretAccessor
```

Проверка: 24 ч без новых 403/PERMISSION_DENIED в Run, Eventarc, Secret Manager; reconcilers каждые 5 минут без ошибок; backlog Pub/Sub 0.

**Этап 3 · Editor у C (после этапа 2 и решения по recovery).**

```powershell
gcloud projects remove-iam-policy-binding $P --member $C --role roles/editor --condition None
```

Проверка: 24 ч наблюдения как в 07F. Контрольная сборка через Deploy Guard — только при отдельном deployment approval; иначе первым build-доказательством станет следующий штатный выпуск.

**Этап 4 · Editor у A (опционально, после 7 дней стабильного этапа 3).**

```powershell
gcloud projects remove-iam-policy-binding $P --member "serviceAccount:ski-school-8f3ca@appspot.gserviceaccount.com" --role roles/editor --condition None
```

## 6. Rollback

Адресный возврат только снятого binding той же командой `add-iam-policy-binding` с тем же member/role/ресурсом (для project — `--condition None`), затем проверка delivery соответствующего этапа. Порядок — обратный этапам. Сервисные аккаунты не удаляются и не отключаются, поэтому восстановление мгновенное. Rollback выполняет Owner.

```powershell
gcloud run services add-iam-policy-binding <service> --region us-central1 --project $P --member $C --role roles/run.invoker
gcloud projects add-iam-policy-binding $P --member $C --role <role> --condition None
gcloud secrets add-iam-policy-binding GUEST_ACTION_TOKEN_SECRET --project $P --member $C --role roles/secretmanager.secretAccessor
```

## 7. Требуемые решения владельца

1. Approval этапа 1.
2. Approval этапа 2 после 72 ч предусловия по метрике.
3. Recovery: добавить второй независимый Owner-principal до этапа 3 или явно принять риск единственного Owner.
4. Approval этапа 3 и принятие fail-closed поведения builds без явного SA.
5. Решение по этапу 4 (A Editor): удалять или оставить.
6. G Editor и actAs — подтвердить решение «сохранить».

Server impact этого шага: Functions NO, Hosting NO, Rules NO, Indexes NO, Migration NO, Settings NO, Schedulers NO, IAM NO.
