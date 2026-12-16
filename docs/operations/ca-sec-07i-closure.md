# CA-SEC-07I · Закрытие: очистка Production IAM

**CA-SEC-07I — DONE · 16 декабря 2026.** У прежнего Compute default SA `782358732601-compute@developer.gserviceaccount.com` (далее C) в `ski-school-8f3ca` сняты все согласованные привилегии. Deployment, grants, rollback и изменения Staging не выполнялись.

Основа: [подготовка 07I-01](ca-sec-07i-01-iam-cleanup-preparation.md), [закрытие 07H](ca-sec-07h-closure.md). Владелец утвердил единый план из трёх шагов с 24-часовым окном наблюдения. Этот план заменяет этапы и предусловия §5 документа 07I-01 (окно 72 ч, решение по recovery перед Editor).

## 1. Выполненные изменения

Только удаления, по одному binding за команду, со сверкой etag до записи.

| Шаг | Время (UTC)       | Удалённый binding у C                                               | etag до → после                 |
| --- | ----------------- | ------------------------------------------------------------------- | ------------------------------- |
| 1   | 15.12 18:17–18:19 | `roles/run.invoker` на 7 Scheduler Run services                     | per-service, см. evidence       |
| 2   | 16.12 18:18:30    | project `roles/run.invoker`                                         | `BwZihBqMcxE=` → `BwZixE1okZ0=` |
| 2   | 16.12 18:18:40    | project `roles/eventarc.eventReceiver`                              | `BwZixE1okZ0=` → `BwZixE4EnFU=` |
| 2   | 16.12 18:18:53    | `roles/secretmanager.secretAccessor` на `GUEST_ACTION_TOKEN_SECRET` | `BwZihBo_8OM=` → `BwZixE7QqRc=` |
| 3   | 16.12 19:07:34    | project `roles/editor`                                              | `BwZixE4EnFU=` → `BwZixPzin_c=` |

## 2. Основания и промежуточные проверки

- **Потребители.** По inventory конфигурации C не используют Run services, Eventarc, Scheduler и push subscriptions. Cloud Build triggers нет.
- **Deploy Guard.** `scripts/stagingFunctionsDeploy.cjs` (используется Production guard) подставляет `carve-functions-build` в `buildConfig.serviceAccount` каждой разрешённой записи Function и отклоняет другой builder. Проверено по коду, Deploy Guard не менялся.
- **Перед шагом 2.** `authn_events_count` за 15.12 15:00 — 16.12 16:00 UTC: у Runtime SA точки во всех 25 часовых окнах (4062 события), у C в тех же окнах ни одной. Отсутствие точек учитывалось только вместе с поступившими данными Runtime и inventory конфигурации. За окно все 7 jobs, включая суточный purge 16.12 14:47, вернули HTTP 200, 401/403 в Run logs нет.
- **Между шагами 2 и 3.** 47 минут: тики 200, 401/403 и записей `severity>=ERROR` нет.

## 3. Итоговая проверка (16.12 19:46 UTC)

| Критерий                  | Результат                                                                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions                 | 67/67 ACTIVE                                                                                                                                                                           |
| Eventarc                  | 14/14, идентичны before-снимку (с точностью до порядка `eventFilters` в ответе API)                                                                                                    |
| Scheduler                 | 7/7 ENABLED, конфигурация не изменилась. После шага 3 шесть jobs отработали с HTTP 200. Суточный purge последний раз отработал 16.12 14:47 (200), после шагов 2–3 его тика ещё не было |
| IAM-ошибки после шага 3   | 401/403 в Run logs и записей `severity>=ERROR` не найдено                                                                                                                              |
| Project IAM diff          | ровно 3 удаления по плану, добавлений нет                                                                                                                                              |
| Secret IAM diff           | ровно 1 удаление по плану, добавлений нет                                                                                                                                              |
| Run IAM diff              | 7 services по плану, 60 без изменений                                                                                                                                                  |
| SA-level policies R, B, C | без изменений                                                                                                                                                                          |
| Права Runtime SA          | `datastore.user`, `eventarc.eventReceiver`, `CarveRuntimeAuth`, `storage.objectUser` на app bucket, `secretAccessor` на секрете, invoker на 21 private service                         |
| Права Build SA            | `logging.logWriter`, `storage.objectViewer` на sources bucket, `artifactregistry.writer` на `gcf-artifacts`                                                                            |

Before/after policies, журнал команд и скрипты проверки сохранены локально у владельца в `.scratch/ca-sec-07i/` (gitignored).

## 4. Осознанно сохранённые privileges

| Principal                                             | Privilege                                                                                                | Причина                                   |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Owner (один user)                                     | `roles/owner`, включая унаследованный `actAs`                                                            | административный доступ и штатные выпуски |
| `carve-functions-runtime`, `carve-functions-build`    | перечислены в §3                                                                                         | канонические identities                   |
| App Engine default SA                                 | `roles/editor`                                                                                           | решение владельца: не менять в 07I        |
| Google APIs Service Agent (`cloudservices`)           | `roles/editor`                                                                                           | Google-managed                            |
| Legacy Cloud Build SA                                 | `roles/cloudbuild.builds.builder`                                                                        | решение владельца: не менять в 07I        |
| Firebase Admin SDK SA                                 | `firebase.sdkAdminServiceAgent`, `firebaseauth.admin`, `storage.admin`, `iam.serviceAccountTokenCreator` | Firebase-managed, вне scope               |
| Google service agents, включая Pub/Sub `tokenCreator` | текущие managed bindings                                                                                 | работа платформы                          |

## 5. Остаточные риски

1. **Нет независимого recovery-доступа.** Один user Owner, организации над проектом нет. Дополнительный аккаунт по решению владельца не создавался. Потеря аккаунта Owner означает потерю управления проектом.
2. **Cloud Build default SA проекта по-прежнему C.** Сборка без явно заданного service account (в обход Deploy Guard) теперь ожидаемо упадёт по правам. Реальная сборка после снятия Editor не запускалась: deployment был запрещён. Первым live-подтверждением станет следующий штатный выпуск.
3. **App Engine default SA сохраняет Editor** при отсутствии известных потребителей. Кандидат на отдельное решение в будущем.

## 6. Rollback

Не потребовался. Любой binding из §1 возвращает Owner командой `add-iam-policy-binding` с тем же member, role и ресурсом (для project — `--condition=None`). Service accounts не удалялись и не отключались.
