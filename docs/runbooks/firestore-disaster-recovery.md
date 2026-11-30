# Аварийное восстановление Firestore

## Область и разрешения

Staging — `ski-school-staging`. Production — `ski-school-8f3ca`. Источник в каждом проекте — `(default)` в `eur3`. Каждый restore остаётся в проекте источника. Для изменения настроек staging, создания staging drill, изменения настроек production, создания production drill и удаления каждой временной базы нужны отдельные разрешения. Production backup configuration можно согласовать до `STAGING RESTORE VERIFIED`. Production restore drill начинается после `STAGING RESTORE VERIFIED`. Утверждение плана конфигурации не включает restore, PITR clone/export, изменение IAM или переключение приложения.

Зафиксируйте время инцидента в UTC, затронутый проект и базу, владельца инцидента, затронутые пути, последнее заведомо корректное состояние и операции, которые продолжали писать после него. Инвентаризируйте писателей, текущие настройки, Rules, TTL, индексы, Functions и задания. Храните доказательства в ограниченном хранилище. Перед любой записью в действующую базу согласуйте область, предварительные условия по ревизиям и идемпотентности, сверку и способ остановки.

## A. Случайное удаление документа

1. Выберите время до удаления. Проверьте `pointInTimeRecoveryEnablement` и `earliestVersionTime` командой `databases describe`. Для исторического чтения старше часа выберите целую минуту UTC в доступном PITR-окне. В последний час допустима точность до микросекунды. Сопоставьте `readTime` с моментом удаления и связанными документами. При недоступном PITR ищите пригодный backup.
2. Выполните ограниченное `BatchGetDocuments` или `RunQuery` с `readTime` в защищённой среде, с явным именем источника и полями, необходимыми для сверки. В журнал запишите timestamp, итоговый статус и агрегаты. Историческое чтение подтверждает доступ к выбранному моменту. Для проверки полного PITR-восстановления нужен отдельно согласованный clone или export/import.
3. Сверьте зависимости и состояние на текущий момент. Для денег сопоставьте MonetaryEvent, операции после выбранного времени, Payment, Wallet, банковские подтверждения и idempotency records. Предложите точечное восстановление с предусловиями либо каноническую компенсацию. Выполните изменение действующих данных только после отдельного согласования.

## B. Повреждение нескольких коллекций

1. Определите источник изменений и после согласования ограничьте затронутых писателей. Зафиксируйте границы инцидента и операции, прошедшие параллельно.
2. Выберите последний пригодный `READY` backup либо допустимый PITR timestamp. Восстановите в закрытую named database по процедуре ниже. Если нужен PITR clone, примените те же требования к изоляции с момента создания и согласуйте стоимость.
3. Выполните [проверку целостности](firestore-restore-validation.md). Подготовьте выборочное восстановление с проверкой ревизий, финансовой сверкой и учётом законных операций после snapshot. Простая замена Wallet, Payment или MonetaryEvent более старыми данными может потерять эти операции. Подготовьте перечень предполагаемых правок для владельца, прежде чем что-либо менять.

## C. Потеря основной базы

1. Перечислите сохранившиеся managed backups проекта и найдите последний пригодный по источнику, базе, UID, времени и состоянию. Сверьте с журналом инцидента. Сохраните исходные копии. Google хранит managed backup отдельно от исходной базы до его истечения, даже если исходная база удалена. [Документация Firestore](https://firebase.google.com/docs/firestore/backups)
2. Восстановите в изолированную базу. Проверьте данные, готовность индексов и отсутствие обработчиков. Подготовьте утверждённые Security Rules, IAM, TTL, Functions, Eventarc и расписания как отдельный план запуска. Сверьте Auth, Storage и конфигурацию, от которых зависят связи.
3. Для реального переключения отдельно утвердите маршрутизацию приложения и фоновых писателей, последовательность включения, smoke под авторизованной ролью, финансовую сверку и критерии возврата трафика. Восстановленные leases, locks и pending outbox требуют проверки до запуска обработчиков. В рамках drill приложение и фоновые исполнения остаются на действующей базе.

## Проверка backup и подготовка drill

Команды чтения для PowerShell. Задавайте `$project` по утверждённой среде. При ошибке проверьте HTTP-статус и остановите зависимый шаг. `403` оставляет состояние непроверенным.

```powershell
$project = 'ski-school-staging' # В отдельной production-фазе — ski-school-8f3ca
$source = '(default)'
$location = 'eur3'
gcloud firestore databases describe --project=$project --database=$source --format=json
gcloud firestore backups schedules list --project=$project --database=$source --format=json
gcloud firestore backups list --project=$project --location=$location --format=json
```

Если расписание есть, а подходящей `READY` копии ещё нет, зафиксируйте `BACKUP SCHEDULE CONFIGURED — FIRST BACKUP PENDING`. Повторяйте команды чтения. Время суток задаёт сервис. При просрочке внутреннего порога эскалируйте владельцу, проверьте наличие расписания и его аудит. Перед выбором заново опишите копию и сопоставьте `database`, `databaseUid`, `snapshotTime`, `expireTime`, регион и `state=READY` с исходной БД. Запишите `stats.sizeBytes`, если поле доступно. [Документация Firestore](https://firebase.google.com/docs/firestore/backups)

### Production backup configuration и текущая проверка

Контрольный источник production — `projects/ski-school-8f3ca/databases/(default)`, UID `99dbb567-1a11-4307-85b9-ad997adde286`, `eur3`. Ожидаются delete protection и PITR в состоянии `ENABLED`, одно daily schedule с `1209600s`. При неожиданном UID, отличающемся retention или недоступных метаданных остановитесь. Для любого изменения требуется отдельное разрешение. Команды и журнал Phase D находятся в аудите. [CA-SEC-07E](../audits/CA-SEC-07E-disaster-recovery.md) · [PITR](https://firebase.google.com/docs/firestore/pitr) · [Backup](https://firebase.google.com/docs/firestore/backups)

```powershell
gcloud firestore databases describe --project=ski-school-8f3ca --database='(default)' --format='json(name,uid,locationId,deleteProtectionState,pointInTimeRecoveryEnablement,earliestVersionTime,versionRetentionPeriod)'
gcloud firestore backups schedules list --project=ski-school-8f3ca --database='(default)' --format=json
$raw = gcloud firestore backups list --project=ski-school-8f3ca --location=eur3 --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify production backup status' }
($raw -join "`n") | ConvertFrom-Json | Where-Object {
    $_.database -ceq 'projects/ski-school-8f3ca/databases/(default)' -and
    $_.databaseUid -ceq '99dbb567-1a11-4307-85b9-ad997adde286'
} | Format-Table name,snapshotTime,expireTime,state
```

`versionRetentionPeriod=604800s` — настроенный предел истории PITR. Глубина доступной истории определяется свежим `earliestVersionTime`, а полные семь дней формируются постепенно. Состояние `READY` у backup и успешное историческое чтение проверяются отдельно. Риск изменения защиты и удаления копий широким Editor вынесен в будущую IAM Hardening задачу. [Аудит полномочий Editor](../audits/CA-SEC-07E-disaster-recovery.md)

При вводе в эксплуатацию 30 ноября 2026 г. в `03:00` Asia/Qyzylorda подтверждены обе защиты и расписание `9116d74d-81ba-42f2-af6f-34980885ab42`. Первый ответ содержал `earliestVersionTime=2026-11-29T21:01:00Z`. На проверке Phase D в обеих средах ещё не было backup. Для оперативных решений перечитайте метаданные командами выше. Проверка backup и допуск на restore остаются отдельными шагами.

Для отдельной проверки production PITR через `RunQuery` дождитесь, пока выбранный момент окажется после `earliestVersionTime` и более чем на час в прошлом. Так проверяется именно расширенное окно. Запустите в разрешённой среде и выведите только статус и timestamp. Запрос читает до одного документа системной коллекции с проекцией только `__name__`, которую оставляет в памяти. Пустая коллекция даёт подтверждение принятого `readTime`, без подтверждения исторического документа. [PITR read options](https://firebase.google.com/docs/firestore/use-pitr)

```powershell
$productionDb = 'projects/ski-school-8f3ca/databases/(default)'
$raw = gcloud firestore databases describe --project=ski-school-8f3ca --database='(default)' --format='json(name,pointInTimeRecoveryEnablement,earliestVersionTime)'
if ($LASTEXITCODE -ne 0) { throw 'Cannot read PITR state' }
$db = ($raw -join "`n") | ConvertFrom-Json
$candidate = [DateTimeOffset]::UtcNow.AddHours(-2)
$readTime = $candidate.ToString('yyyy-MM-ddTHH:mm:00Z')
if ($db.name -cne $productionDb -or $db.pointInTimeRecoveryEnablement -ne 'POINT_IN_TIME_RECOVERY_ENABLED' -or !$db.earliestVersionTime -or [DateTimeOffset]::Parse($readTime) -lt [DateTimeOffset]::Parse($db.earliestVersionTime)) { throw 'Wait for an eligible PITR timestamp' }
$query = @{
    readTime = $readTime
    structuredQuery = @{
        from = @(@{ collectionId = 'settings' })
        select = @{ fields = @(@{ fieldPath = '__name__' }) }
        limit = 1
    }
} | ConvertTo-Json -Depth 8 -Compress
$token = gcloud auth print-access-token --quiet 2>$null
if ($LASTEXITCODE -ne 0 -or !$token) { throw 'No active session' }
try {
    $rows = Invoke-RestMethod -Uri "https://firestore.googleapis.com/v1/$productionDb/documents:runQuery" -Method Post -Headers @{Authorization="Bearer $token"; 'x-goog-user-project'='ski-school-8f3ca'} -ContentType 'application/json' -Body $query -ErrorAction Stop
    [pscustomobject]@{ readTime = $readTime; status = 'OK'; documentsReturned = @($rows | Where-Object { $_.document }).Count }
} catch {
    throw 'PITR query failed. Inspect HTTP status in the approved environment without logging request headers or response documents.'
} finally {
    Remove-Variable token,rows -ErrorAction SilentlyContinue
}
```

### Идентификатор drill

```powershell
gcloud firestore backups describe --project=$project --location=$location --backup=$backupId --format=json
gcloud firestore databases list --project=$project --show-deleted --format='table(name,deleteTime)'
```

Проверьте отсутствие идентификатора и предыдущего связанного Rules release по доступным истории, аудит-логам и инвентаризации релизов. Формат — `restore-drill-staging-YYYYMMDD-HHMM` или `restore-drill-prod-YYYYMMDD-HHMM`. Согласуйте фактические ID, ресурс backup, время проверки, максимально допустимое хранение и стоимость.

### Условие изоляции до создания

- Все Eventarc триггеры Firestore во всех релевантных регионах должны исключать целевую БД. Сверьте точные фильтры базы, active Functions runtime и конфигурацию Scheduler. Проверьте явный выбор базы в исполняемом коде, проектные переменные и триггеры, способные подхватить новую базу. Проверьте нужные IAM права на уровне проекта, предков, групп, service accounts и проверки impersonation. SDK сервера обходит Rules.
- Для широких IAM прав требуется отдельно согласованное решение, действующее **с момента создания**. Рассмотрите изоляцию по тегу при restore и предварительно проверенному deny policy. Проверьте поддерживаемые разрешения, необходимые сервисные исключения и распространение политики на отдельно согласованном пустом ресурсе. У runtime и обычных principals должны отсутствовать доступ и возможность обхода через impersonation. Выделенному верификатору — только чтение целевой базы. Широкий allow сохраняет доступ, даже если отдельный allow верификатора условный.
- Подтвердите на разрешённом пустом ресурсе, что клиенты с Firebase token и без него получают отказ без связанного Rules release. При drill повторите проверку отказа на согласованных безопасных путях чтения. Проверьте эффективные запреты записи через Rules и IAM без тестовой записи в восстановленные данные. Никаких app deploy, новых Eventarc, TTL, Scheduler, финансовых команд или обработки outbox. Любая неподтверждённая часть изоляции блокирует restore.

### Выполнение после согласования и проверки изоляции

Следующая команда требует заранее проверенных `$project`, `$target`, `$sourceBackup` и, для схемы с тегом, `$isolationTags`. `$sourceBackup` — полное имя из `backups describe`, которое начинается с `projects/$project/locations/eur3/backups/`. Не создавайте целевую базу заранее.

```powershell
$prefix = switch ($project) {
    'ski-school-staging' { 'restore-drill-staging-' }
    'ski-school-8f3ca' { 'restore-drill-prod-' }
    default { throw 'Unexpected project' }
}
if ($target -cnotmatch "^${prefix}[0-9]{8}-[0-9]{4}$") { throw 'Unexpected target' }
if (!$sourceBackup.StartsWith("projects/$project/locations/eur3/backups/")) { throw 'Backup project/location mismatch' }
if (!$isolationTags) { throw 'Approved isolation tags required' }
gcloud firestore databases restore --project=$project --destination-database=$target --source-backup=$sourceBackup --tags=$isolationTags
if ($LASTEXITCODE -ne 0) { throw 'Inspect restore operation before retrying' }
gcloud firestore operations list --project=$project --database=$target --format=json
gcloud firestore databases describe --project=$project --database=$target --format=json
gcloud firestore indexes composite list --project=$project --database=$target --format=json
gcloud firestore fields ttls list --project=$project --database=$target --format=json
```

Запишите source backup, operation ID, start/end, итог, длительность, target UID, размер и готовность каждого ожидаемого composite index. У операции должны быть `done=true`, отсутствие `error` и правильный target. Backup восстанавливает данные и конфигурацию индексов. TTL и Rules контролируются отдельно. Выполните read-only валидацию и сохраните агрегаты. [Команда restore](https://docs.cloud.google.com/sdk/gcloud/reference/firestore/databases/restore) · [Backup и restore](https://firebase.google.com/docs/firestore/backups)

## Удаление временной базы

Запросите разрешение для каждой конкретной базы. Укажите проект, ID, UID, время создания, причину и результат проверки, фактические байты и прогноз хранения до удаления. Непосредственно перед удалением сверяйте точное полное имя, префикс среды, UID и отсутствие привязки приложения. Для команды используйте свежий `etag` из `databases describe`. Оставьте исходную БД и backup защищёнными. При неожиданной защите самой временной БД запросите отдельное решение.

```powershell
$prefix = switch ($approvedProject) {
    'ski-school-staging' { 'restore-drill-staging-' }
    'ski-school-8f3ca' { 'restore-drill-prod-' }
    default { throw 'Unexpected project' }
}
if ($approvedRestoreId -cnotmatch "^${prefix}[0-9]{8}-[0-9]{4}$" -or !$approvedRestoreUid) { throw 'Unexpected restore ID or missing UID' }
$metadata = gcloud firestore databases describe --project=$approvedProject --database=$approvedRestoreId --format='json(name,uid,etag,deleteProtectionState)'
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify restore database' }
$restore = ($metadata -join "`n") | ConvertFrom-Json
if ($restore.name -cne "projects/$approvedProject/databases/$approvedRestoreId" -or $restore.uid -cne $approvedRestoreUid -or !$restore.etag -or $restore.deleteProtectionState -ne 'DELETE_PROTECTION_DISABLED') { throw 'Restore identity or deletion protection check failed' }
# Только после сверки привязок и отдельного разрешения на этот ID и UID.
gcloud firestore databases delete --project=$approvedProject --database=$approvedRestoreId --etag=$($restore.etag)
if ($LASTEXITCODE -ne 0) { throw 'Inspect deletion failure before retrying' }
gcloud firestore databases list --project=$approvedProject --show-deleted --format='table(name,uid,deleteTime)'
```
