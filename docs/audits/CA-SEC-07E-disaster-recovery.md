# CA-SEC-07E — Disaster Recovery & Backup Verification

## VERDICT

**`STAGING CONFIGURED` · `BACKUP SCHEDULE CONFIGURED — FIRST BACKUP PENDING`.** Phase B выполнена после согласования. **`PARTIAL` — восстановление. B3 и CA-SEC-07D-02 открыты.** Облачные изменения ограничены настройками резервного копирования и защиты от удаления для staging `(default)`.

**Phase C — `PREFLIGHT PLAN READY`, `RESTORE NO-GO`.** Готовой копии ещё нет. План изоляции готов к разбору, но действие политики и независимый аварийный доступ предстоит подтвердить. В Phase C выполнено только чтение staging.

**`PRODUCTION CONFIGURED — FIRST BACKUP PENDING`.** Phase D выполнена после отдельного согласования. Для `ski-school-8f3ca/(default)` включены delete protection и PITR, подтверждено одно daily schedule с хранением 14 дней. Restore и IAM Hardening остаются отдельными задачами.

## INITIAL STATE

Инвентаризация от 29 ноября 2026 г. (Asia/Qyzylorda, UTC+5). Время из API указано в UTC. Ветка `infra/ca-sec-07e-disaster-recovery` создана от `891652566419358803fd49bdf649d3b5f6766ed3`, который совпал с текущим GitHub `main`. Исходное рабочее дерево было чистым. Проверен Google Cloud CLI `583.0.0`. Найден Firebase CLI `15.28.2` в локальном npm-кэше, версия в `package.json` — `15.34.1`. В Phase A использованы gcloud и API. Активная Google Cloud сессия видит оба проекта в `ACTIVE`. Идентификатор пользователя в отчёт не включён. Firestore API доступен, Cloud Billing включён в обоих проектах.

Материалы сверки — [аудит 07D](CA-SEC-07D-final-security-audit.md), [план релиза](CA-SEC-07D-production-release-plan.md), исторический 07C из `66a15347`, [план staging backup/attendance](../operations/staging-backup-attendance-readiness.md), `firebase.json`, `.firebaserc` и текущие Functions. Старый план staging содержит отдельный проектный gate и исторический замер. Для данного тикета действуют параметры и свежие измерения ниже. Reset/recovery helpers в `functions/scripts/data-reset` не запускались.

| Параметр | Staging `ski-school-staging` | Production `ski-school-8f3ca` |
| --- | --- | --- |
| Firestore | `(default)`, `eur3`, Standard, Native | `(default)`, `eur3`, Standard, Native |
| Named databases | 0 в актуальном списке, включая возвращаемые удалённые | 0 в актуальном списке, включая возвращаемые удалённые |
| Данные и индексы | 16 671 134 байта, `2026-11-29T17:48:00Z` | 2 089 946 байт, `2026-11-29T17:49:00Z` |
| Размер только индексов | Отдельная разбивка недоступна. Метрика объединяет данные и индексы | То же |
| PITR | OFF, `earliestVersionTime=2026-11-29T16:51:19.234964Z` | OFF, `earliestVersionTime=2026-11-29T16:51:44.230338Z` |
| Delete protection | OFF | OFF |
| Managed schedules / backups | 0 / 0. Retention, snapshots, readiness отсутствуют в списках | 0 / 0. Retention, snapshots, readiness отсутствуют в списках |
| Manual exports | Выделенный backup/export bucket не обнаружен. В доступной истории Firestore operations export не обнаружен. Другие местоположения не подтверждены | Маркеры в отдельном EU bucket 25.10.2026 `17:35:02Z` и 28.10.2026 `17:49:03Z`. Содержимое, полнота и восстановимость неизвестны |
| Composite indexes | 73 READY | 69 READY |
| Field overrides / TTL | 6 / 3 ACTIVE | 6 / 3 ACTIVE |
| Functions | 67 v2 (`nodejs22`, `us-central1`), 0 v1, в том числе 14 Firestore triggers | 55 v2 (`nodejs22`, `us-central1`), 0 v1, в том числе 8 Firestore triggers |
| Eventarc | 14 triggers в общем списке, у всех точный database filter `(default)` | 8, у всех точный database filter `(default)` |
| Cloud Scheduler | Проверены все 34 региона из `locations.list`. Все 7 заданий `ENABLED` в `us-central1` | Проверены все 34 региона из `locations.list`. Все 7 заданий `ENABLED` в `us-central1` |
| IAM | Project policy читается. Три service accounts с безусловным Editor. Runtime всех 67 Functions имеет эту роль | То же, runtime всех 55 Functions |
| Firestore / Storage Rules | Читаются текущие Firestore и Storage releases и обе версии Rules | Читаются текущие Firestore и Storage releases. Есть отдельный `cloud.firestore/null` без соответствующей базы в актуальном списке |
| Firebase Auth / Hosting | Google и email/password включены, 3 authorized domains, 1 Hosting site | Google и email/password включены, 7 authorized domains, 2 Hosting sites |
| App Check | `UNENFORCED` для Firestore, Storage и Auth | `NOT VERIFIED`, API вернул HTTP 403 `SERVICE_DISABLED` |
| Storage | 3 buckets, soft delete 7 дней. Versioning у одного. Lifecycle у двух | 4 buckets, soft delete 7 дней. Versioning у одного. Lifecycle у двух. EU export bucket без versioning и lifecycle |

TTL действует на `error_logs/deleteAt`, `guest_reservation_admission/deleteAt` и `security_request_limits/deleteAt`. Размер взят из `firestore.googleapis.com/storage/data_and_index_storage_bytes`. Индексы уже включены в общий объём. Метрика может отставать. Метрики `backups_storage_bytes` и `pitr_storage_bytes` не содержали рядов за проверенный интервал. [Метрики Google Cloud](https://cloud.google.com/monitoring/api/metrics_gcp_d_h)

Project `testIamPermissions` подтвердил `datastore.databases.update`, `datastore.backupSchedules.create`, `datastore.backupSchedules.update`, права чтения базы, backup и расписаний, а также `datastore.backups.restoreDatabase` и `datastore.databases.create` для обоих проектов. Это проверка доступных прав текущей сессии на уровне проекта. Унаследованные allow/deny, доступ через группы и impersonation для целевой базы отдельно проверяются в restore gate.

## TARGET CONFIGURATION

| Настройка | STAGING STATUS | PRODUCTION STATUS |
| --- | --- | --- |
| PITR STATUS | OFF, подтверждено | ON, окно формируется |
| DELETE PROTECTION | ON, подтверждено | ON, подтверждено |
| BACKUP STATUS | Daily, 7 дней. Первая копия ожидается | Daily, 14 дней. Первая копия ожидается |
| Restore drill | Обязателен после READY и отдельного согласования | Обязателен после `STAGING RESTORE VERIFIED`, READY и отдельного согласования |
| Автоматическое восстановление | Не предусматривается | Не предусматривается |

`earliestVersionTime` при выключенном PITR отражает доступную краткосрочную историю. Семидневное окно production начнёт формироваться после включения. READY backup и доступность исторического чтения проверяются отдельными операциями. [PITR](https://firebase.google.com/docs/firestore/pitr) · [Историческое чтение и восстановление](https://firebase.google.com/docs/firestore/use-pitr)

### Phase B — фактический результат staging

Сначала подтверждены `ski-school-staging` в состоянии `ACTIVE`, полное имя `projects/ski-school-staging/databases/(default)` и UID `6f45a668-400d-4f11-8dd3-fb8dceba03c1`, совпавший с Phase A. Защита от удаления и PITR были выключены. Списки расписаний и backup были пусты. Время API в UTC. `18:04 UTC` 29 ноября соответствует `23:04` 29 ноября в Asia/Qyzylorda.

| Проверка | Результат API |
| --- | --- |
| Повторная сверка источника | Те же имя и UID, Firestore Native Standard, `eur3` |
| Delete protection | `DELETE_PROTECTION_ENABLED`, `updateTime=2026-11-29T18:04:26.186775Z` |
| Daily backup schedule | Одно `dailyRecurrence` для проверенной базы, ID `e7f5d163-44b8-479c-a5d8-05f11499dbd4`, создано `2026-11-29T18:04:35.416812Z` |
| Retention | `604800s` (7 дней) |
| PITR | `POINT_IN_TIME_RECOVERY_DISABLED` до изменения и после создания расписания |
| Первая копия | `2026-11-29T18:04:44Z` — 0 совпадающих backup, 0 `READY`. Snapshot time, expire time и размер пока неизвестны |

Повторная проверка ограничивает вывод конкретным источником и его UID. Если появится кандидат `READY`, отдельно сверить `snapshotTime` с временем создания расписания и убедиться, что `expireTime` оставляет время на drill. При необходимости использовать `backups describe` по ID из списка.

```powershell
$backups = gcloud firestore backups list --project=ski-school-staging --location=eur3 --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify backup status' }
($backups -join "`n") | ConvertFrom-Json | Where-Object {
    $_.database -ceq 'projects/ski-school-staging/databases/(default)' -and
    $_.databaseUid -ceq '6f45a668-400d-4f11-8dd3-fb8dceba03c1'
} | Format-Table name,snapshotTime,expireTime,state
```

### Команды, использованные в Phase B

Команды изменения приведены для журнала операции. При повторной проверке достаточно команд чтения. Любое дальнейшее изменение настроек требует отдельного согласования.

На этом Windows-хосте Python Google Cloud CLI не доверял сертификату прокси по умолчанию. Для чтений использована отдельная сессия PowerShell без `SSLKEYLOGFILE` и с `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE`, указывающим на временный PEM из `Cert:\LocalMachine\Root` и `Cert:\CurrentUser\Root`. Проверка TLS сохранена. Временный PEM удалён, постоянные настройки CLI не менялись.

```powershell
# Чтение перед изменениями и проверка после них.
gcloud firestore databases describe --project=ski-school-staging --database='(default)' --format='json(name,uid,locationId,type,databaseEdition,deleteProtectionState,pointInTimeRecoveryEnablement,earliestVersionTime)'
gcloud firestore backups schedules list --project=ski-school-staging --database='(default)' --format=json
gcloud firestore backups list --project=ski-school-staging --location=eur3 --format='json(name,database,databaseUid,snapshotTime,expireTime,state)'
```

```powershell
# После явного согласования и сверки baseline. Пропустить, если защита уже ON.
gcloud firestore databases update --project=ski-school-staging --database='(default)' --delete-protection
if ($LASTEXITCODE -ne 0) { throw 'Delete protection update failed' }
# Только если повторное чтение подтвердило отсутствие daily schedule.
gcloud firestore backups schedules create --project=ski-school-staging --database='(default)' --recurrence=daily --retention=7d
if ($LASTEXITCODE -ne 0) { throw 'Backup schedule create failed; re-read before retrying' }
```

```powershell
# Только чтение. После появления кандидата из списка сверить READY, UID, времена и stats.
gcloud firestore backups describe --project=ski-school-staging --location=eur3 --backup=$verifiedBackupId --format=json
```

Ожидается `DELETE_PROTECTION_ENABLED`, `POINT_IN_TIME_RECOVERY_DISABLED`, ровно одно daily schedule с `604800s`. После конфигурации повторить три команды чтения. Если подходящей готовой копии ещё нет, зафиксировать `BACKUP SCHEDULE CONFIGURED — FIRST BACKUP PENDING` и позднее повторить `backups list`, затем `describe`. Время создания задаёт сервис. При отсутствии READY дольше 36 часов проверить расписание, retention, доступность сервиса и логи, эскалировать владельцу. 36 часов — порог операционной эскалации. [Backup schedules](https://firebase.google.com/docs/firestore/backups) · [Delete protection](https://firebase.google.com/docs/firestore/manage-databases)

## RESTORE DRILL RESULTS / DATA INTEGRITY / ISOLATION VERIFICATION

`NOT RUN` для обоих проектов. Измерения длительности, сравнительная таблица, финансовая сверка и PITR historical read отсутствуют. План — отдельная `restore-drill-staging-YYYYMMDD-HHMM` внутри staging, затем отдельная `restore-drill-prod-YYYYMMDD-HHMM` внутри production. Перед созданием нужен отдельный план с точными ID, именем READY backup и подтверждённой изоляцией. Действующие назначения Eventarc подтверждены, но IAM runtime Editor требует защиты с момента создания копии. Проверка Rules клиента и эффективного IAM для сервера обязательна отдельно. До выполнения этих условий restore заблокирован. [Runbook восстановления](../runbooks/firestore-disaster-recovery.md) · [Протокол целостности](../runbooks/firestore-restore-validation.md)

### Phase B — read-only исследование изоляции

В staging повторно подтверждены три service accounts с безусловным проектным `roles/editor` и 67 из 67 Functions v2 с runtime под одной из этих учётных записей. В Phase A у 14 Firestore Eventarc triggers был точный фильтр базы `(default)`. До drill его нужно обновить вместе с перечнем фактических целей Scheduler. Firebase Rules действуют на каждую базу отдельно, серверные SDK авторизуются через IAM. Выдача узкого allow отдельному верификатору сама по себе оставляет существующие права Editor. [Firestore IAM](https://docs.cloud.google.com/firestore/native/docs/security/iam) · [Firebase Rules](https://firebase.google.com/docs/firestore/security/rules-structure)

**Минимальный предлагаемый контур — заранее действующий запрет на доступ к любой базе без разрешающего тега.** Для staging это одна IAM deny policy на уровне проекта и один разрешающий тег, привязанный непосредственно к существующей `(default)`. Тег не наследуется от проекта, папки или организации. Для доступа к документам условие deny срабатывает при отсутствии этого тега (`!resource.matchTagId(...)`). Исключения — выделенный верификатор с IAM allow на чтение строго согласованной named database и только те отдельные сервисные principals, необходимость которых подтверждена проверкой. Для верификатора отдельно подтвердить отсутствие записи через унаследованные grants. Разнести identity оператора restore и identity верификатора. Runtime, обычные клиенты и их principals в исключения не входят. Не давать runtime возможность назначать разрешающий тег или получить credentials исключённого principal. [IAM deny](https://cloud.google.com/iam/docs/deny-access) · [IAM и теги](https://cloud.google.com/iam/docs/tags-access-control)

Охват политики проверяется для `entities.*` и доступных runtime обходных административных путей, включая export, clone, import и bulk delete. Эти Firestore permissions поддерживаются IAM deny. Проверить, на каком ресурсе вычисляется условие для каждого метода, кто может менять теги или policy, и какие унаследованные allow/deny и права impersonation есть у участников. При остаточном доступе изменения ролей потребуют отдельного решения. [Поддерживаемые deny permissions](https://cloud.google.com/iam/docs/deny-permissions-support)

Тег `quarantine` можно передать вместе с запросом restore через `--tags`. Google документирует создание новой базы в этой операции, но изменения тегов и IAM распространяются с задержкой. Поэтому предлагаемый запрет должен действовать для будущей базы даже без тега `quarantine`. Перед любым restore владелец отдельно согласует IAM, тег для staging `(default)` и безопасную проверку на пустой базе. Сначала требуется подтвердить сохранение доступа существующего runtime к `(default)`, отказ runtime и обычным principals на пустой named базе, права верификатора только на чтение и отказ Firebase-клиентам с токеном и без него. Зафиксировать эффективные теги, отсутствие старого публичного Rules release и отсутствие обработчиков для целевого ID. Если этот контур нельзя подтвердить до создания базы с данными, restore остаётся заблокированным. [Restore API](https://cloud.google.com/firestore/docs/reference/rest/v1/projects.databases/restore) · [Распространение тегов](https://cloud.google.com/resource-manager/docs/tags/tags-creating-and-managing)

На момент окончания Phase B дополнительный запуск чтения был остановлен автоматической проверкой разрешений. Результаты повторной инвентаризации и уточнённый план приведены ниже.

### Phase C — Restore Isolation Preflight, 30 ноября 2026 года

В `02:35:11` Asia/Qyzylorda (`2026-11-29T21:35:11Z`) источник `(default)` с прежним UID по-прежнему имел включённую защиту от удаления, выключенный PITR и одно daily schedule `604800s`. Последнее чтение в `02:41:10` Asia/Qyzylorda (`2026-11-29T21:41:10Z`) вернуло **0 backups, 0 READY** в `eur3` для этого UID. Все облачные проверки Phase C выполнены только в `ski-school-staging`.

| Предмет | Наблюдение и предел проверки |
| --- | --- |
| Effective tags / наследование | 0 effective tags проекта и `(default)`, 0 tag keys проекта. Cloud Resource Manager `getAncestry` вернул только сам проект. Folder/organization allow/deny в этой иерархии отсутствуют. IAM v2 вернул 0 project deny policies. Project allow policy version 3 прочитана. |
| Runtime / Scheduler | 67 Functions v2 используют одну runtime identity с безусловными Editor, Eventarc Event Receiver и Cloud Run Invoker. Всего три безусловных проектных Editor service accounts. Семь Scheduler jobs используют OIDC с одним из проектных Editor principals. У всех 14 Firestore Eventarc triggers точный database filter `(default)`. |
| Firebase и сервисные агенты | Подтверждены Firebase Management, Admin SDK, App Check, Storage, Rules System, Rules Firestore, Firestore, Eventarc и Scheduler service-agent bindings. Два service accounts имеют project Token Creator, в том числе Firebase Admin SDK. Functions runtime среди них отсутствует. Agents сохраняют текущие роли. Исключение из deny возможно только для подтверждённо нужного агента и разрешения. |
| Сервисные аккаунты и impersonation | У трёх перечисляемых локальных accounts, включая runtime, Firebase Admin SDK и App Engine default, нет собственных IAM bindings и user-managed keys. Это не охватывает все Google-managed agents и внешние principals. Editor включает `iam.serviceAccounts.actAs` и `iam.serviceAccountKeys.create`, а также изменение Functions и Cloud Run. Editor по своему определению не даёт `getAccessToken`, `signBlob`, `signJwt` и `iam.serviceAccounts.setIamPolicy`. Возможность получить привилегии через ключ, присоединение identity или дополнительные grants должна быть закрыта до restore. Фактическое получение ключей или токенов других аккаунтов не выполнялось. |
| Теги и policy | Editor включает `resourcemanager.tagValueBindings.create/delete`, но его определение не включает Firestore `datastore.databases.createTagBinding/deleteTagBinding`, изменение IAM проекта или tag key/value, `iam.denypolicies.update/delete`. Firebase Rules `releases.create/update` и `rulesets.create` входят в Editor. Временная база с закрытыми Rules может быть открыта изменением releases. |
| Эффективная проверка | Policy Troubleshooter v3 вернул HTTP 403 `SERVICE_DISABLED`. Наличие отдельных permissions в роли подтверждено. Итоговое решение движка для каждой identity и каждой цели, условия tag binding, отсутствие косвенного доступа и независимый администратор отката остаются `NOT VERIFIED`. API не включали. |

Действующий Editor даёт Firestore `entities.get/list/create/update/delete`. `databases.export/import/clone/bulkDelete` в этой роли отсутствуют. Перед применением сверить, что эти права не получены другими grants, и проверить их на пустой базе. [Firestore IAM](https://docs.cloud.google.com/firestore/native/docs/security/iam) · [Firebase Rules IAM](https://docs.cloud.google.com/iam/docs/roles-permissions/firebaserules) · [Google-managed service agents](https://docs.cloud.google.com/iam/docs/service-agents)

#### Сравнение вариантов

| Вариант | Изоляция при создании | Риск для staging и зависимости | IAM, трудоёмкость, стоимость и откат |
| --- | --- | --- | --- |
| **Project deny без разрешающего тега + запреты обхода** | При заранее действующем deny новая БД блокируется сразу. Единственный разрешающий тег закреплён на `(default)`. Условие применяется и при ошибке вычисления. Тег новой базы для защиты не требуется. Закрыть цепочки actAs/keys, IAM и публикацию Rules до приёма данных. | Средний риск. Неверный tag scope или нераспространившийся tag затронет все 67 Functions, клиентский Firestore и Scheduler. Запреты `actAs` и изменения Rules могут затронуть автоматизацию под общим runtime. Firebase Auth/Storage сами не меняются, но вход, права на media и signed URLs проверяются после изменения. Eventarc/Scheduler используют прежние identities и цели. | Нужны `iam.denypolicies.create/get/update/delete`, права на определение и привязку тегов у отдельного администратора и право `projects.setIamPolicy` для точечных временных bindings. Средняя сложность, несколько фаз распространения. Дополнительные затраты — пробные обращения и аудит. Откат через отдельную identity, удаление конкретной новой deny и восстановление прежних привязок. |
| **Firestore IAM Conditions на `(default)` для runtime** | `resource.name` позволяет ограничить новый allow именем базы. Пока действует любой широкий grant, такой allow не ограничивает доступ. Editor как basic role нельзя сделать условным. | Наибольший риск для 67 Functions при снятии Editor. Надо отдельно восстановить нужные Auth, Storage, Eventarc, Scheduler, Run и иные разрешения, плюс учесть права остальных Editor principals. | Нужны проектный IAM admin, при custom roles — администратор ролей, и полный анализ потребления. Высокая трудоёмкость. Прямые расходы — проверки и аудит. Откат точечным возвращением проверенных bindings с актуальным `etag`, после защиты любой копии с данными. Снятие Editor вне текущего согласования. |
| **Отдельный изолированный проект, managed export/import** | Сильная граница при отдельном IAM и отсутствии общих runtime identities. Firestore managed **backup restore** требует тот же проект, поэтому export/import даёт другой DR-сценарий. | Низкий непосредственный риск для 67 Functions. Нужны отдельный bucket, совместимые локации и граница IAM. Новые Firebase Auth, Storage, Eventarc и Scheduler к импортированной БД не подключаются. | Нужны отдельные права на проект, billing, Firestore export/import и Storage, согласование передачи данных. Цена — reads/writes на документы, временное хранение и возможная сеть. Откат изолирован, удаление ресурсов согласуется отдельно. Не заменяет согласованный drill. |
| **Только Rules, теги при restore, PAB или периметр** | Rules закрывают web/mobile для нового ID, но SDK сервера проверяет IAM. Тег `quarantine`, переданный в restore, имеет риск задержки распространения, если он один определяет запрет. PAB оперирует проектами/папками/организациями. VPC Service Controls ограничивает периметр сервиса, а не выбор БД среди двух баз staging. | Мало прямых рисков от отдельных Rules, но сохраняется обход через Editor. Периметр или PAB может повлиять на связанные сервисы и источники вызовов всего проекта. | Требуются разные административные права и проверка совместимости. Периметр может увеличить трудоёмкость и операционные затраты. Применять как дополнительный контроль только после отдельного согласования. |

Проба пустой named database не требует restore, ёмкость и Firestore операции тарифицируются по факту без free quota named database. При лимите 100 оплачиваемых Firestore reads ориентир для `eur3` до `$0.00006` за сами reads. Стоимость логов, времени администратора и существующих workflow измеряется отдельно. Действующая оценка staging backup и будущего restore в разделе расходов сохраняется. [Deny overview](https://docs.cloud.google.com/iam/docs/deny-overview) · [Firestore database IAM](https://firebase.google.com/docs/firestore/manage-databases) · [Межпроектный export/import](https://docs.cloud.google.com/firestore/native/docs/manage-data/move-data) · [PAB](https://docs.cloud.google.com/iam/docs/principal-access-boundary-policies) · [VPC Service Controls](https://docs.cloud.google.com/vpc-service-controls/docs/supported-products) · [Firestore pricing](https://cloud.google.com/firestore/pricing)

#### Рекомендуемый вариант и допуск

Предлагается первый вариант, без изменения `roles/editor`. Пробу допускает отдельное разрешение на IAM, тег для staging `(default)` и пустую базу. До допуска определить независимого администратора отката и двух отдельных principals для restore и проверки. Предпочтительны отдельные управляемые человеческие identities с MFA без прав в runtime и без service-account ключей. У администратора отката подтвердить из отдельной сессии `iam.denypolicies.get/delete/update`, `resourcemanager.projects.getIamPolicy/setIamPolicy` и снятие конкретного tag binding. Доступ должен сохраняться при отказе Firestore и работе deny. Snapshot исходного allow policy version 3, перечня deny, тегов, ролей и метаданных сохранить с `etag` в закрытом хранилище. Проверить, что права независимой identity нельзя получить через runtime, группу, ключ, `actAs`, federation или IAM-изменение. На текущем staging такой аварийный доступ **не подтверждён**.

**Проект политики для ревью.** Один новый `denypolicies/ca-sec-07e-restore-preflight` на staging. Для защищаемого доступа к данным условие `!resource.matchTagId('<tagKeys/ID>', '<tagValues/ID>')`. Разрешающее значение непосредственно на `(default)`, без наследования от проекта. До применения проверить exact resource scope каждой permission. `datastore.googleapis.com/entities.*` закрывается явно. Дополнительно проверить `databases.export/clone/import/bulkDelete` и включить в запрет с тем же условием, если права достижимы. Исключение из общего data deny для verifier не даёт allow. Добавить для verifier самостоятельный запрет `entities.*` на serving-базу с положительным `resource.matchTagId(...)` и безусловный запрет `entities.create/update/delete/allocateIds`. Allow на `roles/datastore.viewer` выдаётся с `resource.name == "projects/ski-school-staging/databases/<точный-ID>"` только при отсутствии других прав на действующую базу. Google документирует ограничение применения по-базовых IAM Conditions в Cloud Console. Проверить невозможность доступа verifier к `(default)` и записи интерактивно и через REST. Для проверки содержимого использовать REST из разрешённой сессии. [Firestore database IAM](https://firebase.google.com/docs/firestore/manage-databases)

**Запреты обхода.** Для подтверждённых runtime/Editor principals план включает запрет публикации Rules (`firebaserules.googleapis.com/releases.create/update/delete`), выпуска ключей (`iam.googleapis.com/serviceAccountKeys.create`) и назначения более привилегированной identity (`iam.googleapis.com/serviceAccounts.actAs`). Проверить и закрыть достижимые обходы через `getAccessToken`, `getOpenIdToken`, `signBlob`, `signJwt`, `implicitDelegation` и обновление Cloud Run/Functions под другой identity. У `actAs` сначала проверить влияние на существующие workflows и обе стороны OIDC с Cloud Scheduler. `signBlob` и `getAccessToken` могут понадобиться штатным агентам, поэтому список principals формируется по фактическим полномочиям. Проверить `setIamPolicy`, редактирование/удаление deny и изменение тегов. Для tag binding подтвердить требуемые разрешения на целевой Firestore resource и tag value, отсутствие `Tag User` и эффективного изменения тега у runtime. Учитывать только поддерживаемые deny permissions. Если изменение защитного тега, Rules или доступ к привилегированным principals остаются возможными, оставить `NO-GO`. [Deny permissions](https://docs.cloud.google.com/iam/docs/deny-permissions-support) · [Firestore tags](https://docs.cloud.google.com/firestore/native/docs/tags)

**Restore operator.** В отдельной будущей фазе минимальный набор сверяется с [`roles/datastore.restoreAdmin`](https://docs.cloud.google.com/firestore/native/docs/security/iam). Предварительно нужны `datastore.backups.get/list/restoreDatabase`, `datastore.databases.create/getMetadata/list`, `datastore.operations.get/list`. При выбранном restore без целевого тега право `createTagBinding` не нужно. Привязка должна быть временной. Оператору не нужны entity read/write, Rules, Settings/IAM правки или доступ к storage. Право создания и восстановления на уровне проекта требует проверок целевого ID и backup через согласованную процедуру. Не выдавать роль оператору пустой пробы автоматически.

#### Команды подготовки и пробы после отдельного разрешения

Имена с `$approved…` берутся из отдельно согласованного манифеста. Утвердить точные identities, ID базы, scope guard policy и hash её JSON. Сведения IAM с principals хранить только в закрытой среде. Команды ниже образуют отдельные шаги с проверками между ними. При ошибке остановиться на текущем шаге.

```powershell
$project = 'ski-school-staging'
$location = 'eur3'
$defaultResource = '//firestore.googleapis.com/projects/ski-school-staging/databases/(default)'
$probe = $approvedProbeId
if ($probe -cnotmatch '^restore-isolation-probe-[0-9]{8}-[0-9]{4}$') { throw 'Unexpected probe ID' }
$probeResource = "//firestore.googleapis.com/projects/$project/databases/$probe"
$projectNumber = gcloud projects describe $project --project=$project --format='value(projectNumber)'
if ($LASTEXITCODE -ne 0 -or !$projectNumber -or $projectNumber -ne $approvedProjectNumber) { throw 'Unexpected project number' }
$attachment = "cloudresourcemanager.googleapis.com/projects/$projectNumber"
$policyId = 'ca-sec-07e-restore-preflight'
gcloud firestore databases list --project=$project --show-deleted --format='table(name,uid,deleteTime)'
gcloud iam policies list --project=$project --attachment-point=$attachment --kind=denypolicies --format=json
gcloud resource-manager tags bindings list --project=$project --location=$location --parent=$defaultResource --effective --format=json
```

1. Убедиться, что ID пробы никогда не использовался по доступным метаданным и истории, Rules release для него отсутствует, а на имени будущего ресурса нет внешних маршрутов. До изменений выполнить baseline smoke и проверки прав аварийной identity. Проверить отсутствие policy с запланированным ID.
2. Под отдельным разрешением создать определения тега и привязать разрешающее значение **только** к `(default)`. Проверить прямую привязку и effective tag. Проверить отсутствие этого наследуемого значения на проекте. Дождаться распространения тега и повторить baseline smoke перед deny.

```powershell
gcloud resource-manager tags keys create ca-sec-07e-firestore-access --project=$project --parent="projects/$projectNumber"
# ID из успешной операции выше, формат tagKeys/число.
gcloud resource-manager tags values create serve --project=$project --parent=$approvedTagKeyId
# ID из успешной операции выше, формат tagValues/число.
gcloud resource-manager tags bindings create --project=$project --location=$location --parent=$defaultResource --tag-value=$approvedServeTagValueId
gcloud resource-manager tags bindings list --project=$project --location=$location --parent=$defaultResource --effective --format=json
```

3. Сверить проверенный JSON с описанием deny выше. Использовать `principalSet://goog/public:all` для запрета данных и только утверждённые узкие исключения. Запреты изменения Rules и IAM/credentials применяются отдельными rules к согласованным identities. Не включать служебные операции Auth, Storage, Eventarc, Scheduler и права аварийного администратора в data deny. Отдельно проверить console/SDK access и машинные аккаунты. Затем создать deny и подтвердить, что статус операции `done`, policy читается и аварийный доступ действует из независимой сессии. Повторить smoke по `(default)` до создания пробы.

```powershell
if ((Get-FileHash -LiteralPath $approvedDenyPolicyFile -Algorithm SHA256).Hash -ne $approvedDenyPolicySha256) { throw 'Policy differs from reviewed copy' }
gcloud iam policies create $policyId --project=$project --attachment-point=$attachment --kind=denypolicies --policy-file=$approvedDenyPolicyFile
if ($LASTEXITCODE -ne 0) { throw 'Deny policy creation failed' }
gcloud iam policies get $policyId --project=$project --attachment-point=$attachment --kind=denypolicies --format=json
```

4. После подтверждения deny создать **пустую** Standard Native probe в `eur3`, без PITR, backup, TTL, разрешающего тега и отдельного Rules release. UID записать для проб и будущей очистки. Для verifier выдать временный allow с точным ресурсом probe и сохранить то же выражение для удаления привязки. Если у verifier уже есть права на `(default)`, выбрать отдельную identity либо остановиться. В командах `$approvedVerifierMember` — отдельно подтверждённый `user:…` либо иной согласованный principal. Не использовать runtime.

```powershell
gcloud firestore databases create --project=$project --database=$probe --location=$location --type=firestore-native --edition=standard --no-enable-pitr
if ($LASTEXITCODE -ne 0) { throw 'Probe database creation failed' }
gcloud firestore databases describe --project=$project --database=$probe --format='json(name,uid,etag,locationId,pointInTimeRecoveryEnablement)'
gcloud firestore backups schedules list --project=$project --database=$probe --format=json
gcloud firestore fields ttls list --project=$project --database=$probe --format=json
gcloud resource-manager tags bindings list --project=$project --location=$location --parent=$probeResource --effective --format=json
$condition = 'expression=resource.name=="projects/{0}/databases/{1}",title=ca-sec-07e-probe-read' -f $project,$probe
gcloud projects add-iam-policy-binding $project --project=$project --member=$approvedVerifierMember --role='roles/datastore.viewer' --condition=$condition
```

5. От момента доступности пустой БД выполнить матрицу, затем повторить её после стабилизации политик с новыми сессиями. Google отмечает задержку распространения IAM, возможны 7 минут и более, а Firestore кэширует IAM до 5 минут. Стабильность подтвердить минимум двумя одинаковыми сериями после распространения, с интервалом не менее 5 минут. Любой неожиданный доступ, `UNKNOWN`, таймаут или 401 оставляет `NO-GO`. Проверка policy объясняет ожидаемое решение. Дополнительно нужны запросы к API под фактической identity. [Распространение IAM](https://cloud.google.com/iam/docs/access-change-propagation) · [Firestore IAM cache](https://docs.cloud.google.com/firestore/native/docs/security/iam)

```powershell
# Read-only, после появления разрешённого доступа к Policy Troubleshooter.
# Повторить для каждой identity, ресурса и permission из матрицы.
gcloud policy-intelligence troubleshoot-policy iam $probeResource --project=$project --principal-email=$approvedVerifierEmail --permission=datastore.entities.get
gcloud policy-intelligence troubleshoot-policy iam $defaultResource --project=$project --principal-email=$approvedVerifierEmail --permission=datastore.entities.get
gcloud policy-intelligence troubleshoot-policy iam $probeResource --project=$project --principal-email=$approvedRuntimeEmail --permission=datastore.entities.list
```

Для живой проверки чтения использовать короткоживущие credentials согласованных principals в памяти и безопасный заведомо отсутствующий ключ. Пользовательский токен Firebase и Google OAuth токен проверяются раздельно. Заголовок `Authorization` и тела ответов в отчёт не выводятся. Перед тестом подтвердить существование базы независимым `databases describe`. `404 NOT_FOUND` для отсутствующего документа означает разрешённое чтение только при подтверждённой корректности базы и запроса. Ожидаемый отказ — `403 PERMISSION_DENIED`.

```powershell
# $databaseId из матрицы, $approvedProbeToken из разрешённой сессии в памяти.
# Для проверки без аутентификации передать пустой token.
$headers = @{}
if ($approvedProbeToken) { $headers.Authorization = "Bearer $approvedProbeToken" }
$path = "https://firestore.googleapis.com/v1/projects/ski-school-staging/databases/$databaseId/documents/ca_sec_07e_probe/$approvedMissingNonce"
try {
    $null = Invoke-RestMethod -Uri $path -Headers $headers -Method Get -TimeoutSec 10 -ErrorAction Stop
    'UNEXPECTED_DOCUMENT'
} catch {
    if (!$_.Exception.Response) { throw 'Probe transport failed' }
    $status = [int]$_.Exception.Response.StatusCode
    $apiStatus = try { ($_.ErrorDetails.Message | ConvertFrom-Json).error.status } catch { 'UNKNOWN' }
    "HTTP $status $apiStatus"
} finally { Remove-Variable headers,approvedProbeToken -ErrorAction SilentlyContinue }
```

#### Матрица доступа и проверка staging

| Principal → ресурс | Критерий PASS | Метод и критерий остановки |
| --- | --- | --- |
| Runtime 67 Functions и другие service accounts с Editor → `(default)` | Имеющиеся Firestore и продуктовые операции доступны | Чтение безопасного отсутствующего ключа или ограниченный read-only запрос под разрешённой runtime identity. `entities.get/list/create/update/delete` сверить без записи в действующие данные. OIDC Scheduler отдельно проходит фактическим job при его следующем запуске. |
| Те же principals → probe и позднее restore DB | Запрещены чтения и записи, export/clone/import/bulk delete недоступны | `403 PERMISSION_DENIED` при GET/`RunQuery`, результаты по каждой permission в Troubleshooter. Actual update проверять только на пустой probe по отсутствующему ключу с `currentDocument.exists=true`, что исключает создание при ошибочной политике. Запрет создания, удаления, экспорта и публикации Rules подтверждать проверкой effective permissions без исполнения операций. |
| Firebase clients → probe и позднее restore DB | Firestore deny, без авторизации и с корректным Firebase ID token | Прочитать безопасный отсутствующий ключ из выбранной named DB в отдельном клиенте. Отсутствие Rules release подтвердить независимо. Проверку permissions записи выполнять только для пустой probe с невыполнимым предусловием. Не устанавливать клиентам allow Rules. |
| Verifier → probe и позднее restore DB | Get/List разрешены, запись и административные операции запрещены | Пустой ограниченный запрос завершается успешно. Проверить create/update/delete/allocateIds и права export/clone, теги, IAM и Rules. Conditional grant повторить отдельно только для утверждённого restore ID. |
| Verifier → `(default)` | Запрещены доступ к данным и изменения | Live GET получает `403 PERMISSION_DENIED`, effective permissions чтения и записи отсутствуют. |
| Restore operator → backup/target | Только чтение метаданных backup и status операции и разрешённое восстановление | Проверить `backups.*`, `databases.*` и `operations.*` в части согласованных permissions. Не запускать restore в пробе. У оператора отсутствуют entity read/write, изменение IAM, Rules и тегов. |
| Runtime и достижимые identities → control plane | Нельзя открыть Rules, поменять защитный тег или получить полномочия исключённых principals | Проверить target resource и tag value, `setIamPolicy`, deny update/delete, service-account `getAccessToken`, sign, `actAs`, `keys.create`, федерацию и смену identity существующего workload. Не выпускать ключи и не изменять конфигурацию ради отрицательной проверки. |
| Независимый администратор → rollback | Из отдельной сессии может прочитать и откатить точную новую policy и bindings | Подтвердить эффективные IAM permissions до применения. Полный rollback rehearsal только с пустой БД и отдельным разрешением. |

До изменений, после применения и после rollback выполнить одинаковый разрешённый smoke: вход тестовым существующим Auth аккаунтом, чтения каталога и кабинета, safe read-only Functions, чтение разрешённого media и отказ на закрытом media. Для Eventarc и Scheduler сверить identity и target metadata, штатные успешные исполнения и отсутствие новых `PERMISSION_DENIED` в Cloud Logging за полный цикл семи расписаний. Историю Eventarc сверять по штатным staging событиям, ничего не записывать в действующие документы ради smoke. Если подходящего события или авторизованного доступа нет, указать `NOT VERIFIED` и не считать проверку пройденной. Пользовательские данные, финансовые команды и фоновые обработчики вручную не запускаются.

#### Rollback

При регрессии остановить пробу, закрыть сессии verifier и проверить, что target остаётся пустой. Независимый администратор удаляет только новую deny policy по сверенным проекту, ID и текущей версии. Если policy изменил другой оператор, сначала согласовать её актуальный diff. Сначала откатывается deny. После подтверждения эффекта и smoke удаляются точечная привязка verifier и только созданная привязка тега. Полный `setIamPolicy` из старого snapshot может затереть параллельные изменения, использовать его только как источник для сверки. Удаление probe, определения тегов и любых ресурсов требует отдельного разрешения. Если в будущей фазе существует копия с реальными данными, сохранить эффективный запрет для неё до отдельного согласования безопасного удаления или замены границы изоляции.

```powershell
# Выполняет независимый администратор после подтверждения безопасного отката.
$currentPolicyEtag = gcloud iam policies get $policyId --project=$project --attachment-point=$attachment --kind=denypolicies --account=$approvedBreakGlassAccount --format='value(etag)'
if ($LASTEXITCODE -ne 0 -or !$currentPolicyEtag -or $currentPolicyEtag -cne $approvedRollbackPolicyEtag) { throw 'Policy version mismatch' }
gcloud iam policies delete $policyId --project=$project --attachment-point=$attachment --kind=denypolicies --account=$approvedBreakGlassAccount --etag=$currentPolicyEtag
if ($LASTEXITCODE -ne 0) { throw 'Deny policy rollback failed' }
# Проверить отсутствие новой deny, дождаться распространения и повторить smoke.
gcloud iam policies list --project=$project --attachment-point=$attachment --kind=denypolicies --account=$approvedBreakGlassAccount --format=json
gcloud projects remove-iam-policy-binding $project --project=$project --member=$approvedVerifierMember --role='roles/datastore.viewer' --condition=$condition --account=$approvedBreakGlassAccount
gcloud resource-manager tags bindings delete --project=$project --location=$location --parent=$defaultResource --tag-value=$approvedServeTagValueId --account=$approvedBreakGlassAccount
```

Для отдельного удаления пустой пробы сверить ID, UID, отсутствие данных и `etag` с манифестом. Сохранять префикс `restore-isolation-probe-` как дополнительное предусловие. Эта команда не относится к действующей или восстановленной базе.

```powershell
if ($probe -cnotmatch '^restore-isolation-probe-[0-9]{8}-[0-9]{4}$') { throw 'Unexpected probe ID' }
$rawProbe = gcloud firestore databases describe --project='ski-school-staging' --database=$probe --format='json(name,uid,etag)'
if ($LASTEXITCODE -ne 0) { throw 'Cannot read probe metadata' }
$probeDb = ($rawProbe -join "`n") | ConvertFrom-Json
if ($probeDb.name -cne "projects/ski-school-staging/databases/$probe" -or !$approvedProbeUid -or $probeDb.uid -cne $approvedProbeUid -or !$probeDb.etag) { throw 'Probe identity mismatch' }
gcloud firestore databases delete --project='ski-school-staging' --database=$probe --etag=$($probeDb.etag)
```

**Итог Phase C.** Метаданные прочитаны и варианты сравнены. Проба и изменение IAM `NOT RUN`. Требуются допуск на точный манифест, проверка effective permissions, включая обходные права, и подтверждение независимого rollback-доступа. Возобновлять restore можно только при успешной матрице и появлении пригодного `READY` backup. B3 и CA-SEC-07D-02 открыты.

## PRODUCTION CONFIGURATION PREFLIGHT — 30 ноября 2026 года

По принятому решению настройку production Firestore можно отдельно согласовать до `STAGING RESTORE VERIFIED`. Допуск на любой restore по-прежнему требует подтверждённого backup, изоляции и отдельного разрешения. Production restore drill сохраняет требование сначала подтвердить staging restore. План IAM deny из Phase C сохранён как **вариант, `NOT VERIFIED`**, без разрешения на применение.

| Read-only проверка | Фактическое состояние |
| --- | --- |
| Staging `02:46:28` Asia/Qyzylorda (`2026-11-29T21:46:28Z`) | `projects/ski-school-staging/databases/(default)`, UID `6f45a668-400d-4f11-8dd3-fb8dceba03c1`. Delete protection ON, PITR OFF, daily `604800s`, **0 backups, 0 READY**. |
| Production `02:46:36` Asia/Qyzylorda (`2026-11-29T21:46:36Z`) | `ski-school-8f3ca` в `ACTIVE`, `projects/ski-school-8f3ca/databases/(default)`, UID `99dbb567-1a11-4307-85b9-ad997adde286`. UID совпал с Phase A. Firestore Native, Standard, `eur3`. Cloud Billing включён, Firestore Admin API отвечает. |
| Production настройки | Delete protection OFF, PITR OFF. `earliestVersionTime=2026-11-29T20:46:30.9788Z`. **0 schedules, 0 backups для этого UID**. |
| Права оператора | Текущая сессия выполнила `databases list/describe`, а также прочитала schedules и backups. Project `testIamPermissions` подтвердил `datastore.databases.update`, `datastore.backupSchedules.create/update/list`, `datastore.backups.list/get`, `datastore.databases.getMetadata`. |
| Размер и стоимость | Замер `02:43` Asia/Qyzylorda (`2026-11-29T21:43:00Z`) подтвердил прежние значения данных с индексами. Staging `16 671 134` байта, production `2 089 946` байт. Production в расчёте steady state — `$0.000817/мес.` за 14 копий и `$0.000350/мес.` за PITR, всего около **`$0.00117/мес.`**. Оценка drill остаётся `$0.00679` с 24 ч хранения и до 10 000 читаемых единиц. |

Применение использует два административных вызова Firestore к существующему проекту и права оператора уже доступны. В этот план входят только изменение флагов базы и создание одного ежедневного расписания. Изменений IAM, API, Security Rules, Cloud Functions, пользовательских документов, индексов и TTL эти операции не требуют. Billing уже включён. [Firestore IAM](https://firebase.google.com/docs/firestore/security/iam) · [PITR](https://firebase.google.com/docs/firestore/use-pitr) · [Backup schedules](https://firebase.google.com/docs/firestore/backups)

### Точные команды PowerShell

1. Повторно прочитать исходное состояние сразу перед применением. Остановиться при несовпадении имени, UID, режима, региона или при ошибке чтения. Если найдено daily с `1209600s`, не создавать новое. Если retention отличается, остановиться для сверки. Weekly schedules и другие backups не менять.

```powershell
gcloud projects describe ski-school-8f3ca --project=ski-school-8f3ca --format='json(projectId,lifecycleState)'
gcloud firestore databases describe --project=ski-school-8f3ca --database='(default)' --format='json(name,uid,locationId,type,databaseEdition,deleteProtectionState,pointInTimeRecoveryEnablement,earliestVersionTime,versionRetentionPeriod)'
gcloud firestore backups schedules list --project=ski-school-8f3ca --database='(default)' --format=json
```

2. **Только после отдельного разрешения.** При подтверждённой исходной конфигурации включить оба флага одним обновлением. Перечитать оба флага и UID перед созданием daily. При ошибке не продолжать. При частичном выполнении сохранить включённую защиту и подтвердить состояние до повторной попытки.

```powershell
$beforeRaw = gcloud firestore databases describe --project=ski-school-8f3ca --database='(default)' --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify production target' }
$before = ($beforeRaw -join "`n") | ConvertFrom-Json
if ($before.name -cne 'projects/ski-school-8f3ca/databases/(default)' -or $before.uid -cne '99dbb567-1a11-4307-85b9-ad997adde286' -or $before.locationId -cne 'eur3' -or $before.type -cne 'FIRESTORE_NATIVE' -or $before.databaseEdition -cne 'STANDARD') { throw 'Production baseline mismatch' }
if ($before.deleteProtectionState -cne 'DELETE_PROTECTION_ENABLED' -or $before.pointInTimeRecoveryEnablement -cne 'POINT_IN_TIME_RECOVERY_ENABLED') {
    gcloud firestore databases update --project=ski-school-8f3ca --database='(default)' --delete-protection --enable-pitr
    if ($LASTEXITCODE -ne 0) { throw 'Protection update failed; describe before retrying' }
}
$dbRaw = gcloud firestore databases describe --project=ski-school-8f3ca --database='(default)' --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify production flags' }
$db = ($dbRaw -join "`n") | ConvertFrom-Json
if ($db.name -cne 'projects/ski-school-8f3ca/databases/(default)' -or $db.uid -cne '99dbb567-1a11-4307-85b9-ad997adde286' -or $db.deleteProtectionState -cne 'DELETE_PROTECTION_ENABLED' -or $db.pointInTimeRecoveryEnablement -cne 'POINT_IN_TIME_RECOVERY_ENABLED') { throw 'Unexpected production database or protection flags' }
$scheduleRaw = gcloud firestore backups schedules list --project=ski-school-8f3ca --database='(default)' --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify existing daily schedules' }
$daily = @(($scheduleRaw -join "`n") | ConvertFrom-Json | Where-Object { $_.PSObject.Properties.Name -contains 'dailyRecurrence' })
if ($daily.Count -gt 1 -or ($daily.Count -eq 1 -and $daily[0].retention -cne '1209600s')) { throw 'Unexpected daily schedule or retention' }
if ($daily.Count -eq 0) {
    gcloud firestore backups schedules create --project=ski-school-8f3ca --database='(default)' --recurrence=daily --retention=14d
    if ($LASTEXITCODE -ne 0) { throw 'Daily schedule creation failed; list before retrying' }
}
```

3. Повторить `databases describe` и `backups schedules list` из первого блока. Ожидать прежний UID, `DELETE_PROTECTION_ENABLED`, `POINT_IN_TIME_RECOVERY_ENABLED`, `versionRetentionPeriod=604800s` для PITR и ровно один `dailyRecurrence` с `retention=1209600s` для backup. Записать время изменения и `earliestVersionTime`. Окно PITR расширится со временем. Для подтверждения доступности исторических данных нужна отдельная проверка чтения.

4. Проверить первую копию и повторять чтение до появления `READY` либо до операционной эскалации. Команда возвращает только метаданные того же источника и UID. `snapshotTime` должен быть после создания расписания, `expireTime` проверяется перед использованием. Если копии ещё нет, статус `PRODUCTION CONFIGURED — FIRST BACKUP PENDING`. При появлении кандидата проверить `backups describe`.

```powershell
$backupRaw = gcloud firestore backups list --project=ski-school-8f3ca --location=eur3 --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify production backup status' }
($backupRaw -join "`n") | ConvertFrom-Json | Where-Object {
    $_.database -ceq 'projects/ski-school-8f3ca/databases/(default)' -and
    $_.databaseUid -ceq '99dbb567-1a11-4307-85b9-ad997adde286'
} | Format-Table name,snapshotTime,expireTime,state
# После появления кандидата. ID из списка выше.
gcloud firestore backups describe --project=ski-school-8f3ca --location=eur3 --backup=$verifiedProdBackupId --format=json
```

### Отдельная будущая задача IAM Hardening — остаточный риск Editor

Повторно прочитана публичная дефиниция `roles/editor` и production project policy. У трёх service accounts безусловный Editor. Все 55 Cloud Functions v2 используют одну runtime identity с этим grant, Eventarc Event Receiver и Cloud Run Invoker. Это подтверждает права, входящие в данный grant. Любые внешние политики и ограничения операций могут дополнительно влиять на эффективный доступ. Операции для проверки возможности уничтожения backup или изменения флагов не выполнялись.

| Поверхность | Проверенное право в Editor и риск |
| --- | --- |
| Firestore backups | `datastore.backups.delete` есть. Managed copy может быть удалена досрочно и без восстановления. `datastore.backups.restoreDatabase` и `datastore.databases.export` в Editor отсутствуют. |
| Backup schedules | `datastore.backupSchedules.create/update/delete` есть. Можно сократить retention для будущих копий или остановить выпуск новых. Удаление schedule сохраняет уже созданные копии до их expiry либо отдельного удаления. |
| PITR | `datastore.databases.update` есть. Можно выключить PITR и потерять доступ к накопленному окну. Немедленное повторное включение историческое окно не возвращает. |
| Delete protection | `datastore.databases.update` есть, поэтому можно снять защиту. `datastore.databases.delete` в Editor отсутствует. Удаление базы требует дополнительного права. Отдельно у Editor есть права изменения и удаления документов. |
| Security Rules | `firebaserules.releases.create/update/delete` и `rulesets.create/delete` есть. Можно изменить клиентскую границу доступа либо нарушить её работу. |
| Service accounts | `iam.serviceAccounts.create/delete/disable/actAs` и `iam.serviceAccountKeys.create/delete` есть. Риски включают вывод runtime из строя и обход через доступную identity или ключ. `getAccessToken`, `getOpenIdToken`, `signBlob`, `signJwt`, `setIamPolicy` сервисного аккаунта, `projects.setIamPolicy` и управление deny policies из Editor напрямую не следуют. Проверка косвенных цепочек остаётся частью отдельного IAM preflight. |

IAM Hardening технически возможен отдельной задачей. Сначала составить матрицу фактических разрешений runtime и разделить identities для runtime, вызовов Scheduler/Eventarc, деплоя и DR. Начальная гипотеза для workload — по-базовый Firestore data-access allow с условием на точный `(default)`, права на фактические Firebase Auth вызовы, нужные Storage buckets и отдельные Secret Manager resources. Проверить, нужны ли подпись media URL и доступ к отдельному signer. Прямой `run.invoker` выдавать только вызывающим identities и нужным сервисам. Сверить по манифестам, коду и разрешённым логам, с явным покрытием редких job/incident-путей. Затем отдельным согласованием — staging canary, проверка Auth/Firestore/Storage/Eventarc/Scheduler и возврат на прежнюю identity при регрессии. Узкая роль рядом с Editor избыточные права не убирает. Для гарантии потребуется отдельно утверждённый вывод runtime из широких grants и ревизия прочих проектных Editors. До того managed backups и PITR улучшают восстановление, а риск отключения защиты и удаления копий общим Editor сохраняется. [Firestore IAM](https://firebase.google.com/docs/firestore/security/iam) · [Удаление расписаний и backup](https://firebase.google.com/docs/firestore/backups) · [Отключение PITR](https://firebase.google.com/docs/firestore/use-pitr)

## PHASE D — PRODUCTION CONFIGURATION RESULT

30 ноября 2026 г. по времени Asia/Qyzylorda. Перед первой операцией повторно подтверждены `ski-school-8f3ca` в `ACTIVE`, `(default)`, UID `99dbb567-1a11-4307-85b9-ad997adde286`, `eur3`, Firestore Native Standard. PITR и delete protection были выключены, PITR retention был `3600s`, расписаний было 0. UID не изменился после операций.

| Проверка | Результат |
| --- | --- |
| Delete protection | `DELETE_PROTECTION_ENABLED` |
| PITR | `POINT_IN_TIME_RECOVERY_ENABLED`, `versionRetentionPeriod=604800s`. Флаги изменены `2026-11-29T22:00:05.251158Z` |
| Earliest version time | `2026-11-29T21:01:00Z` (`02:01` 30 ноября Asia/Qyzylorda) в первом чтении после включения |
| Daily schedule | Ровно одно, ID `9116d74d-81ba-42f2-af6f-34980885ab42`, `dailyRecurrence`, `retention=1209600s`, создано `2026-11-29T22:00:19.015322Z` |
| Production backup | `2026-11-29T22:00:53Z` (`03:00:53` Asia/Qyzylorda) — 0 копий и 0 `READY` для источника. `PRODUCTION CONFIGURED — FIRST BACKUP PENDING` |
| Staging backup | `2026-11-29T22:00:56Z` (`03:00:56` Asia/Qyzylorda) — 0 копий и 0 `READY` для staging UID. `STAGING CONFIGURED — FIRST BACKUP PENDING` |

`604800s` — настроенный предел PITR. Полное семидневное окно формируется постепенно. Историческое чтение и фактическое восстановление в Phase D не выполнялись. Для повторной проверки использовать `databases describe`, `backups schedules list` и `backups list` из [runbook](../runbooks/firestore-disaster-recovery.md). Успешный ответ расписания и включённый PITR ещё не подтверждают восстановление.

До и после операций совпали контрольные суммы метаданных списка баз, allow policy IAM, Firestore и Storage Rules releases, Functions (0 v1, 55 v2), 2 Hosting sites и текущих releases, настроек 4 Storage buckets, 69 composite indexes, 3 TTL policies, 6 field overrides, 8 Eventarc triggers и 7 Scheduler jobs в `us-central1`. Запись пользовательских документов, deploy и операции изменения staging не выполнялись.

В production Admin Activity за `2026-11-29T21:59:20Z`–`22:01:05Z` видны две операции: `FirestoreAdmin.UpdateDatabase` с `updateMask=deleteProtectionState,name,pointInTimeRecoveryEnablement` и `FirestoreAdmin.CreateBackupSchedule`. Изменение общего отпечатка метаданных `(default)` согласуется с появлением `backupConfig.backupSchedulesEnabled=true` после создания daily. По сверенным поверхностям и журналу незапланированных изменений не обнаружено. Read-only проверка staging после операции отдельно подтвердила прежний UID, `eur3`, delete protection ON и PITR OFF.

## RPO / RTO

Staging — целевой RPO около 24 часов при успешных daily backups. Контроль ведётся по времени последнего пригодного snapshot. Production — восстановление на допустимый момент внутри фактического PITR window, которое может вырасти до семи дней. Старше часа точность выбора точки составляет одну минуту. Это глубина истории, а фактический RPO зависит от времени инцидента и последней корректной версии. Альтернатива в production — около 24 часов при исправном daily backup. RTO предстоит измерить отдельно для операции restore, готовности индексов, проверок данных, подготовки приложения и полной финансовой сверки. Сейчас фактические RPO/RTO не подтверждены.

## PERFORMANCE IMPACT

Managed backup выполняется сервисом. Firestore описывает backups как не влияющие на производительность live database. Restore пишет в отдельную базу. Сначала ограничить валидацию до 10 000 оплачиваемых единиц чтения на проект с пагинацией и общим пределом. Исторические запросы выполняются в пределах этого же бюджета. Фактическое влияние и длительность drill `NOT RUN`. [Backup semantics](https://firebase.google.com/docs/firestore/backups) · [Цена чтений и индексов](https://cloud.google.com/firestore/pricing)

## MONTHLY COST / ONE-TIME RESTORE COST

Оценка в USD по публичному тарифу Standard `eur3`, без учёта скидок, налогов, валюты billing account, egress и текущего планового хранения основной базы. Размер `S` в GiB включает данные и индексы. Тариф backup storage — `$0.03/GiB-месяц`, PITR и восстановленная named DB — `$0.18/GiB-месяц`, restore — `$0.40/GiB` объёма backup, reads — `$0.06/100 000`. Использован 30-дневный расчётный месяц, одинаковый размер копий, установившиеся 7/14 daily snapshots. Production PITR оценён по размеру базы, фактическое начисление зависит от измеренного billable storage. Десятичные МБ/ГБ переведены в GiB. [Firestore pricing, Europe 3](https://cloud.google.com/firestore/pricing)

| Размер | GiB | Staging 7 backups / мес. | Prod 14 backups / мес. | Prod PITR / мес. | Prod итого / мес. | Restore разово | Копия 24 ч | Drill, включая 10 000 reads |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Текущий staging | 0.015526 | 0.003261 | — | — | — | 0.006210 | 0.000093 | 0.012304 |
| Текущий production | 0.001946 | — | 0.000817 | 0.000350 | 0.001168 | 0.000779 | 0.000012 | 0.006790 |
| 10 МБ | 0.009313 | 0.001956 | 0.003912 | 0.001676 | 0.005588 | 0.003725 | 0.000056 | 0.009781 |
| 100 МБ | 0.093132 | 0.019558 | 0.039116 | 0.016764 | 0.055879 | 0.037253 | 0.000559 | 0.043812 |
| 1 ГБ | 0.931323 | 0.195578 | 0.391155 | 0.167638 | 0.558794 | 0.372529 | 0.005588 | 0.384117 |
| 10 ГБ | 9.313226 | 1.955777 | 3.911555 | 1.676381 | 5.587935 | 3.725290 | 0.055879 | 3.787170 |

Staging PITR в целевой конфигурации выключен. Чтения в расчёте drill — до `$0.006` за 10 000 тарифицируемых единиц. Истечение 24 часов не удаляет временную базу. При хранении всей восстановленной копии месяц текущая оценка составляет `$0.002795` для staging и `$0.000350` для production. Для реальной аварии к одному restore прибавьте `S × $0.18 × дни / 30`, фактические запросы, egress и утверждённые работы переноса. PITR clone считается по собственному SKU, export/import — по операциям с документами, storage и сетевому трафику. Перед реальным восстановлением пересчитать по объёму выбранного backup и числу проверяемых данных. Не экстраполировать 10 000 reads на полную проверку 1–10 ГБ.

## BACKUP COVERAGE / AUTH / STORAGE RECOVERY GAPS

| Компонент | Текущая защита и доступный путь | Что может быть потеряно / дальнейшие действия | Стоимость вне Firestore |
| --- | --- | --- | --- |
| Firestore | Backup защищает документы и конфигурацию индексов после появления READY. Доступны метаданные TTL и field overrides | Зафиксировать активные Rules/TTL отдельно. Исторические экспорты production требуют отдельного restore для доказательства | Выше |
| Firebase Authentication | Google и email/password включены. Схема приложения связывает Auth UID с `users`/Account. Резервная копия Auth не подтверждена | Managed backup не покрывает Auth UID mapping со стороны Auth, credentials, claims и OAuth config. Согласовать сохранение UID, provider identities и claims. Возможность сохранения паролей зависит от совместимых credential records и параметров хеширования. При их утрате нужен отдельно согласованный сброс паролей. Сессии и вход проверять отдельно. Экспорт не выполнялся. [Firebase Auth import](https://firebase.google.com/docs/auth/admin/import-users) | Без дополнительных расходов в Phase A. Смета зависит от утверждённого защищённого хранения и Auth тарифа |
| Cloud Storage | На видимых buckets soft delete 7 дней; на одном bucket в каждом проекте есть versioning. Есть lifecycle rules | Firestore восстанавливает ссылки. Chat media, avatars, видео, изображения курсов и protected media восстанавливаются по отдельной процедуре для фактического bucket и поколения объекта. Потери возможны за пределами retention или для никогда не сохранённых поколений | Проверить `GiB-месяц` сохранённых поколений, soft-deleted bytes, recovery operations и egress по региону каждого bucket. Замер по объектам в Phase A не выполнялся |
| Cloud Functions / Scheduler | Развёрнутые v2 манифесты и runtime видны. На всех Functions есть Git provenance labels | Сохранить развёрнутый Git SHA, артефакт, runtime manifest и расписания. При восстановлении отдельно подтвердить database filters и безопасный запуск workload | Git и текущие ресурсы. Стоимость повторного build/runtime зависит от фактической нагрузки |
| Rules / Configuration | В репозитории есть Firestore/Storage Rules, индексы и `firebase.json`. IAM project policy, TTL и индексы видны | Отдельно сохранить развернутые Rules, индексы и overrides, TTL, IAM, approved domains, App Check и Hosting metadata. Локальные файлы сами по себе не удостоверяют активный cloud release | Без новых ресурсов в Phase A. Хранение небольших манифестов по выбранному тарифу |
| Secret Manager | В каждом проекте видны 1 secret resource, 1 ENABLED version и 1 привязка `secretAccessor` на ресурсе | Сохранить ссылки на версии и конфигурацию доступа. При утрате версии восстановить у владельца исходного секрета по отдельному разрешению. Содержимое не считывалось | Публичный тариф активной версии — `$0.06` за версию на локацию, плюс операции, до учёта бесплатного лимита. Существующие версии учтены в текущей нагрузке. [Secret Manager pricing](https://cloud.google.com/secret-manager/pricing) |

## ОБЯЗАТЕЛЬНАЯ ПРОВЕРКА СТАРЫХ TEST-ДАННЫХ ПОСЛЕ ВОССТАНОВЛЕНИЯ

Добавлено 27.12.2026, CA-ARCH-01 A6. Копии Production, снятые до 26.12.2026, содержат TEST-данные, удалённые на этапе A3. **Восстановленную базу или Storage нельзя открывать пользователям, пока эта проверка не пройдена** и результат не записан в отчёт о восстановлении. Проверка нужна и при восстановлении только Firestore, только Storage или только Auth.

**Почему одних Rules мало**

| Что вернулось                                                  | Закрыто Rules и сервером | Что делать                                                                |
| -------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| Аккаунт или документ с `dataScope: test` или `testSessionId`   | да                       | найти и удалить                                                           |
| Аккаунт из `test_actors`, но его `users/{uid}` LIVE или без `dataScope` | **нет**                  | не открывать доступ, отключить вход, разобрать вручную                    |
| Запись `test_actors` есть, а `users/{uid}` нет                 | **нет**: можно создать LIVE-профиль | отключить или удалить аккаунт Auth                                        |
| Фото TEST-участника в `participant-avatars/`                   | **нет**: папка открыта для чтения по точному пути | удалить файл                                                              |
| 13 индексов с `testSessionId`                                  | не влияют на доступ      | копия возвращает и индексы; удалить по [документу A6](../operations/ca-arch-01-a6-release.md#3-индексы) |

**Известные объекты A3.** Два UID и три пути к фото записаны в манифесте A3: `.firebase/ca-arch-01-a3/manifest.json` в рабочей папке владельца. В Git его нет намеренно: репозиторий публичный, а фото открываются по точному пути. Сохраните копию манифеста в закрытом месте. Без него после восстановления одного только Storage эти фото не найти.

### Порядок

1. Убедиться, что действуют Rules A6 и Functions не старше A5. Более старая версия Functions при пустом реестре примет TEST-аккаунт за LIVE.
2. Из корня репозитория, в PowerShell 7, указать проект, базу и bucket и выполнить команду целиком. Она только читает: считает документы, проверяет реестр, аккаунты и файлы. Содержимое документов и токен не выводит, но печатает UID и ID участников: вывод не публиковать.

   ```powershell
   $project = 'ski-school-staging'; $database = '(default)'; $bucket = "$project.firebasestorage.app"
   $h = @{ Authorization = "Bearer $(gcloud auth print-access-token)"; 'x-goog-user-project' = $project }
   $docs = "https://firestore.googleapis.com/v1/projects/$project/databases/$database/documents"
   $manifest = Get-Content '.firebase/ca-arch-01-a3/manifest.json' -Raw -ErrorAction Stop
   $knownUids = @([regex]::Matches($manifest, 'test_actors/([\w-]+)"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
   $knownPhotos = @([regex]::Matches($manifest, 'participant-avatars/([\w-]+)/avatar\.jpg') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
   if ($knownUids.Count -ne 2 -or $knownPhotos.Count -ne 3) { throw 'Манифест A3 не тот: нужны 2 аккаунта и 3 фото' }
   function Send-Json($url, $body) { Invoke-RestMethod $url -Method Post -Headers $h -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 12) -MaximumRetryCount 3 -RetryIntervalSec 2 -ErrorAction Stop }
   function Get-State($url) { try { $null = Invoke-RestMethod $url -Headers $h -MaximumRetryCount 0 -ErrorAction Stop; 'ЕСТЬ' } catch { if ([int]$_.Exception.Response.StatusCode -eq 404) { 'нет' } else { throw } } }
   function Find-Ids($collection, $field, $op, $value) {
     $query = @{ from = @(@{ collectionId = $collection }); select = @{ fields = @(@{ fieldPath = '__name__' }) } }
     if ($field) { $query.where = @{ fieldFilter = @{ field = @{ fieldPath = $field }; op = $op; value = @{ stringValue = $value } } } }
     @((Send-Json "${docs}:runQuery" @{ structuredQuery = $query }) | ForEach-Object { $_ } | Where-Object document | ForEach-Object { ($_.document.name -split '/')[-1] })
   }
   $collections = @(); $page = ''
   do { $r = Send-Json "${docs}:listCollectionIds" @{ pageSize = 300; pageToken = $page }; $collections += $r.collectionIds; $page = $r.nextPageToken } while ($page)
   "Коллекций проверено: $($collections.Count)"
   foreach ($c in $collections) { $ids = @(Find-Ids $c 'dataScope' 'EQUAL' 'test') + @(Find-Ids $c 'testSessionId' 'GREATER_THAN_OR_EQUAL' '') | Sort-Object -Unique; if ($ids) { "TEST-документы: $c = $($ids.Count)" } }
   foreach ($c in 'test_actors', 'test_actor_assignments', 'test_sessions', 'test_session_manifests') { "Реестр ${c}: $(@(Find-Ids $c).Count)" }
   foreach ($uid in @($knownUids) + @(Find-Ids 'test_actors') | Sort-Object -Unique) {
     $auth = (Send-Json "https://identitytoolkit.googleapis.com/v1/projects/$project/accounts:lookup" @{ localId = @($uid) }).users
     "Аккаунт ${uid}: users — $(Get-State "$docs/users/$uid"), Auth — $(if ($auth) { 'ЕСТЬ' } else { 'нет' })"
   }
   foreach ($id in @($knownPhotos) + @(Find-Ids 'participants' 'dataScope' 'EQUAL' 'test') | Sort-Object -Unique) { "Фото ${id}: $(Get-State "https://storage.googleapis.com/storage/v1/b/$bucket/o/$([uri]::EscapeDataString("participant-avatars/$id/avatar.jpg"))")" }
   foreach ($p in 'test-sessions/', 'test-actors/') { "Файлов в ${p}: $(@((Invoke-RestMethod "https://storage.googleapis.com/storage/v1/b/$bucket/o?maxResults=1000&prefix=$p" -Headers $h).items).Where({ $_ }).Count)" }
   ```

3. Сравнить с допустимым результатом:

   | Строка                                       | Допустимо                                                                     |
   | -------------------------------------------- | ----------------------------------------------------------------------------- |
   | TEST-документы                               | нет строк; в Production — только `admin_maintenance_events = 2`, это история  |
   | Реестр                                       | везде 0                                                                       |
   | Аккаунты                                     | `users` — нет, Auth — нет                                                     |
   | Фото                                         | везде «нет»                                                                   |
   | Файлы `test-sessions/`, `test-actors/`       | 0                                                                             |

4. При любом другом результате восстановление не принимать. Сначала отключить найденные аккаунты в Firebase Auth. Затем составить список на удаление и получить отдельное разрешение владельца. Удалять вместе с вложенными записями (`wallet`, `days`) и связями без отметки TEST: `participant_management`, `participant_management_active_owner`, `instructor_relationships`, `participant_blocks`. Как это делалось на A3 — [CA-ARCH-01](../architecture/ca-arch-01-test-sessions-retirement.md), инструмент — `git show 58f27495:scripts/caArch01TestDataCleanup.cjs`. Его ожидаемые количества рассчитаны на состояние 26.12.2026, поэтому без новой инвентаризации запускать его нельзя.
5. После удаления фото проверить, что прямая ссылка на файл отвечает 404. Удалённый файл остаётся в soft delete 7 дней и по ссылке не открывается.
6. Повторить шаг 2 и приложить вывод к отчёту о восстановлении.

**Ограничение.** Команда ищет отметку TEST в корневых коллекциях. Вложенные записи без TEST-родителя она не найдёт.

## MONITORING PLAN

В обоих проектах Cloud Monitoring доступен. Списки alert policies и notification channels пусты. Billing notifications через бюджеты не проверены из-за HTTP 403 Billing Budgets API. На первом этапе владелец ежедневно сверяет READY snapshot, UID, `snapshotTime`, `expireTime`, ежедневное расписание и retention. Допустимый начальный порог предупреждения — 36 часов с последнего пригодного snapshot, затем скорректировать по фактической регулярности. Отдельно проверяет изменение PITR и delete protection по Admin Activity. Ошибки расписания искать в доступных Operations/Logging и сигнале по возрасту READY backup. Gauge backup storage показывает объём и не устанавливает свежесть. Для расходов проверять существующий Billing workspace по Firestore PITR/Backup/Restore SKU. Подключение уведомлений или автоматических проверок требует отдельного согласования. [Firestore Audit Logs](https://docs.cloud.google.com/firestore/native/docs/audit-logging) · [Метрики Google Cloud](https://cloud.google.com/monitoring/api/metrics_gcp_d_h)

## CLEANUP STATUS / ROLLBACK

В Phase A–D временные ресурсы не создавались. При частичном выполнении конфигурации перечитайте настройки и завершите согласованный шаг. Отключение защиты или PITR, сокращение хранения и удаление backup запрещены без отдельного разрешения. При ошибке restore сохраните доказательства и изоляцию до отдельного решения. Процедура удаления временной базы по ID, UID и `etag` приведена в runbook.

## RESIDUAL RISKS / NOT VERIFIED

- В staging метаданные проекта не показывают Resource Manager предков или deny. До restore нужны проверки effective permissions, цепочек impersonation, штатных Scheduler jobs и отсутствия Rules release для конкретного целевого ID. Project-wide Editor у runtime даёт доступ к документам и изменение Firebase Rules.
- Billing budgets и уведомления по ним недоступны по HTTP 403. Раздельный размер индексов, экспорт за пределами обнаруженного backup bucket и восстановимость исторических экспортов неизвестны.
- App Check production вернул HTTP 403 `SERVICE_DISABLED` даже с явным quota project. Результат чтения не устанавливает enforcement. Пользовательские Auth records, custom claims и фактическая доступность media объектов не проверялись.
- При компрометации облачного администратора с правами на настройки и удаление backup возможна потеря защиты в том же проекте. Изоляция ролей и независимое хранение копий требуют отдельного решения владельца.
- На последней проверке готовых managed backups не было в обеих средах. Историческое PITR-чтение, полноценное PITR restore, оба drills, финансовые инварианты, фактические длительности и способ восстановления Firebase Auth/Storage остаются непроверенными.

## RELEASE BLOCKER B3 STATUS

**OPEN.** Phase D завершена. Следующий контроль — первая пригодная `READY`-копия в каждой среде. IAM, пустая проба и restore идут отдельно. B3 и CA-SEC-07D-02 остаются открытыми до успешной проверки восстановления production backup с выполнением критериев целостности и изоляции.
