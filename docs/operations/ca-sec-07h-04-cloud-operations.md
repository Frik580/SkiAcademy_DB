# CA-SEC-07H-04 · Будущие облачные операции

**Ожидает отдельных разрешений владельца.** Команды рассчитаны на PowerShell. Выполнять группами в указанном порядке, останавливаясь на первом nonzero exit code или дельте вне утверждённой матрицы. Сохранять read-only evidence вне репозитория. Не сохранять credentials и секреты.

## 1. Read-only перед подготовкой

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$project = 'ski-school-8f3ca'
$projectNumber = '782358732601'
$region = 'us-central1'
$database = '(default)'
$runtime = "carve-functions-runtime@$project.iam.gserviceaccount.com"
$builder = "carve-functions-build@$project.iam.gserviceaccount.com"
$sourceBucket = 'gcf-v2-sources-782358732601-us-central1'
$mediaBucket = 'ski-school-8f3ca.firebasestorage.app'
$secret = 'GUEST_ACTION_TOKEN_SECRET'
$identity = Get-Content -Raw scripts/productionIdentity.json | ConvertFrom-Json
$existingManaged = @($identity.functions.PSObject.Properties |
  Where-Object { $_.Value.type -in 'eventarc','scheduler' -and $_.Name -notin $identity.initialCreates } |
  ForEach-Object { $_.Name.ToLowerInvariant() })
if ($existingManaged.Count -ne 15 -or $identity.project -ne $project) { throw 'Unexpected Production manifest' }
gcloud projects describe $project --format='value(projectId,projectNumber)'
gcloud projects get-iam-policy $project --format=json
gcloud iam service-accounts list --project=$project
gcloud iam roles list --project=$project --filter='name:CarveRuntimeAuth'
gcloud services list --enabled --project=$project --format='value(config.name)'
gcloud functions list --v2 --project=$project --format='table(name,state,serviceConfig.serviceAccountEmail,buildConfig.serviceAccount)'
gcloud eventarc triggers list --project=$project --location=eur3
gcloud scheduler jobs list --project=$project --location=$region
gcloud firestore databases describe --project=$project --database=$database
gcloud firestore backups schedules list --project=$project --database=$database
gcloud firestore backups list --project=$project --location=eur3
gcloud firestore indexes composite list --project=$project --database=$database
gcloud secrets versions describe 1 --project=$project --secret=$secret --format='value(state)'
gcloud artifacts repositories describe gcf-artifacts --project=$project --location=$region
gcloud storage buckets describe "gs://$sourceBucket"
gcloud storage buckets describe "gs://$mediaBucket"
```

Сверить точный project ID/number, 55/8/7, две версии Hosting, два active Rules releases, индексный baseline, наличие source/media/repo, PITR и свежий READY backup. Проверить, что две целевые SA и custom role отсутствуют либо их наличие уже объяснено предыдущим утверждённым шагом. Сверить прямые и inherited grants, deny, principal access boundary и ограничения публичных members. Для Secret Manager достаточно metadata. Одобрение `allUsers` должно учитывать effective organization policies на Cloud Run, включая domain restrictions и обязательный Invoker IAM check.

## 2. Создать identities и custom role

```powershell
gcloud iam service-accounts create carve-functions-runtime --project=$project --display-name='Carve Functions Runtime'
gcloud iam service-accounts create carve-functions-build --project=$project --display-name='Carve Functions Build'
gcloud iam roles create CarveRuntimeAuth --project=$project --title='Carve Runtime Auth' --permissions='firebaseauth.users.get,firebaseauth.users.update' --stage=GA
gcloud iam service-accounts describe $runtime --project=$project
gcloud iam service-accounts describe $builder --project=$project
gcloud iam service-accounts keys list --iam-account=$runtime --managed-by=user --project=$project
gcloud iam service-accounts keys list --iam-account=$builder --managed-by=user --project=$project
gcloud iam roles describe CarveRuntimeAuth --project=$project --format='yaml(name,includedPermissions,stage,deleted)'
```

Проверить точные имена, enabled, ноль user-managed keys и ровно два permissions. Возврат подготовки после снятия новых grants и подтверждения отсутствия consumers — `gcloud iam service-accounts disable $runtime --project=$project`, аналогично для `$builder`, и `gcloud iam roles update CarveRuntimeAuth --stage=DISABLED --project=$project`. Отключение ресурсов требует отдельного решения после проверки, что работающих зависимостей нет.

## 3. Внести только согласованные bindings

Снять policy v3 проекта, buckets, secret, repo, обеих SA и 15 существующих Run services перед изменением. D должен совпасть с именованной учётной записью, фактически используемой Firebase CLI. Привязки actAs выполняются только для точно указанных SA, если их не хватает. Существующие grants оставлять на месте.

```powershell
$runtimeMember = "serviceAccount:$runtime"
$buildMember = "serviceAccount:$builder"
$runtimeRole = "projects/$project/roles/CarveRuntimeAuth"

gcloud projects add-iam-policy-binding $project --member=$runtimeMember --role='roles/datastore.user' --condition=None
gcloud projects add-iam-policy-binding $project --member=$runtimeMember --role='roles/eventarc.eventReceiver' --condition=None
gcloud projects add-iam-policy-binding $project --member=$runtimeMember --role=$runtimeRole --condition=None
gcloud storage buckets add-iam-policy-binding "gs://$mediaBucket" --member=$runtimeMember --role='roles/storage.objectUser'
gcloud secrets add-iam-policy-binding $secret --project=$project --member=$runtimeMember --role='roles/secretmanager.secretAccessor' --condition=None
gcloud projects add-iam-policy-binding $project --member=$buildMember --role='roles/logging.logWriter' --condition=None
gcloud storage buckets add-iam-policy-binding "gs://$sourceBucket" --member=$buildMember --role='roles/storage.objectViewer'
gcloud artifacts repositories add-iam-policy-binding gcf-artifacts --location=$region --project=$project --member=$buildMember --role='roles/artifactregistry.writer'

# Установить только по отдельному owner approval, содержащему точный IAM member.
$deployerMember = $env:CARVE_APPROVED_DEPLOYER_MEMBER
if ($deployerMember -notmatch '^(user|serviceAccount):[^\s@]+@[^\s@]+$') { throw 'Missing approved deployer member' }
# Выполнить только соответствующую строку при подтверждённой нехватке actAs.
gcloud iam service-accounts add-iam-policy-binding $runtime --project=$project --member=$deployerMember --role='roles/iam.serviceAccountUser' --condition=None
gcloud iam service-accounts add-iam-policy-binding $builder --project=$project --member=$deployerMember --role='roles/iam.serviceAccountUser' --condition=None

foreach ($service in $existingManaged) {
  gcloud run services add-iam-policy-binding $service --region=$region --project=$project --member=$runtimeMember --role='roles/run.invoker'
  if ($LASTEXITCODE -ne 0) { throw "Invoker preparation failed for $service" }
  gcloud run services get-iam-policy $service --region=$region --project=$project --format=json
  if ($LASTEXITCODE -ne 0) { throw "Invoker policy read failed for $service" }
}
```

После группы проверить дельту соответствующими read-only командами:

```powershell
gcloud projects get-iam-policy $project --format=json
gcloud storage buckets get-iam-policy "gs://$sourceBucket" --format=json
gcloud storage buckets get-iam-policy "gs://$mediaBucket" --format=json
gcloud secrets get-iam-policy $secret --project=$project --format=json
gcloud artifacts repositories get-iam-policy gcf-artifacts --location=$region --project=$project --format=json
gcloud iam service-accounts get-iam-policy $runtime --project=$project --format=json
gcloud iam service-accounts get-iam-policy $builder --project=$project --format=json
```

Для отката внесённых IAM bindings применять соответствующую команду `remove-iam-policy-binding` с теми же target/member/role/condition после сравнения current policy. Удалять только записанную в журнале дельту, если потребитель больше не зависит от неё. На 15 Run services снять только R после возврата old invocation. После каждого удаления повторить `get-iam-policy` и проверить сохранность остальных bindings.

## 4. Effective IAM evidence

Использовать `ski-school-staging` как consumer project для Policy Troubleshooter, оставляя Production в имени проверяемого ресурса. Read-only проба `v3beta` от 13 декабря 2026 для legacy Compute SA и `run.routes.invoke` на Production `scheduledexpireguestlessonreservations` вернула `CAN_ACCESS`, Allow `GRANTED`, Deny `NOT_DENIED` и Principal Access Boundary `NOT_ENFORCED`. Consumer `ski-school-8f3ca` вернул `SERVICE_DISABLED`. Доступность метода подтверждена для этой пары principal/resource. Матрицу для новых accounts и будущих grants проверить после отдельно утверждённой подготовки.

```powershell
$consumer = 'ski-school-staging'
gcloud services list --enabled --project=$consumer --filter='config.name=policytroubleshooter.googleapis.com' --format='value(config.name)'
$request = @{ accessTuple = @{
  principal = $runtime
  fullResourceName = "//firestore.googleapis.com/projects/$project/databases/$database"
  permission = 'datastore.entities.get'
} } | ConvertTo-Json
$token = gcloud auth print-access-token
try {
  Invoke-RestMethod -Method Post -Uri 'https://policytroubleshooter.googleapis.com/v3beta/iam:troubleshoot' -ContentType 'application/json' -Headers @{
    Authorization = "Bearer $token"
    'x-goog-user-project' = $consumer
  } -Body $request
} finally {
  Remove-Variable token
}
```

Проверить все строки матрицы, включая реальные операции `datastore.entities.{get,list,create,update,delete}`, media objects, Auth lookup/revoke, secret access, source object reads, repo uploads, logs, `eventarc.events.receiveEvent`, `run.routes.invoke`, Scheduler jobs get/update и `iam.serviceAccounts.actAs` для R и B. Для D проверить `cloudfunctions.functions.{get,list,create,update,sourceCodeSet}`, `run.services.{get,getIamPolicy,setIamPolicy}` для 12 точных Run targets, а также права Rules и Hosting. Для ещё отсутствующего Run service проверить create-time permissions на родителе, применимость условий по resource name и после CREATE сверить фактическую policy. Источник Build должен совпадать с утверждённым bucket. Новый bucket grant требует отдельного согласования.

Запрос использует `serviceusage.services.use` на consumer. Для полной оценки нужны права `getIamPolicy` на целевом ресурсе и предках, `iam.denypolicies.get` и `iam.denypolicies.list`, `iam.principalaccessboundarypolicies.get` и `searchPolicyBindings` для применимых principal sets. Для custom roles, условий и групп могут потребоваться дополнительные права чтения. При неполном ответе использовать уже авторизованного проверяющего. Policy Troubleshooter входит в бесплатные возможности Policy Intelligence, запросы учитываются в квоте consumer. Если Staging перестанет быть доступен, резервный вариант потребует отдельного согласования `policytroubleshooter.googleapis.com` на `ski-school-8f3ca` с `serviceusage.services.enable`. Включение меняет Service Usage проекта и открывает использование API уже имеющим доступ принципалам. Для проверки подтвердить состояние ENABLED и повторить пробу `v3beta` с Production в `x-goog-user-project`. [Права и метод проверки](https://docs.cloud.google.com/policy-intelligence/docs/reference/policytroubleshooter/rest/v3beta/iam/troubleshoot) · [Service Usage](https://docs.cloud.google.com/service-usage/docs/enable-disable) · [Стоимость](https://docs.cloud.google.com/policy-intelligence/docs/billing-questions).

Сверить на проекте существующие service agents и их роли для Cloud Functions `service-782358732601@gcf-admin-robot.iam.gserviceaccount.com` с `roles/cloudfunctions.serviceAgent`, Cloud Build `service-782358732601@gcp-sa-cloudbuild.iam.gserviceaccount.com` с `roles/cloudbuild.serviceAgent`, Eventarc `service-782358732601@gcp-sa-eventarc.iam.gserviceaccount.com` с `roles/eventarc.serviceAgent`, Pub/Sub `service-782358732601@gcp-sa-pubsub.iam.gserviceaccount.com` с `roles/pubsub.serviceAgent`, Scheduler `service-782358732601@gcp-sa-cloudscheduler.iam.gserviceaccount.com` с `roles/cloudscheduler.serviceAgent` и Run `service-782358732601@serverless-robot-prod.iam.gserviceaccount.com` с `roles/run.serviceAgent`. Проверить эффективное создание build под B, pull образа, управление Eventarc transport и выпуск OIDC от R. Если signing не подтверждён, остановиться и вынести точный grant на отдельное согласование. Три существующие Editor bindings сохраняются.

Success означает authoritative ALLOW для требуемых операций и DENY для явно запрещённых. Недоступность deny/inherited/conditional evidence, 403 или UNKNOWN блокируют выпуск. Альтернатива требует owner approval и эквивалентных данных для каждой пары (resource, principal, permission), с учётом inherited policy, deny, boundaries и context. Сохранить method, principal, timestamp, evaluated resources, решения и project IAM etag. После отсутствия consumers включённый специально для проверки API можно отдельно вывести из эксплуатации. [Policy Troubleshooter](https://docs.cloud.google.com/policy-intelligence/docs/troubleshoot-access) · [Cloud Scheduler OIDC](https://docs.cloud.google.com/scheduler/docs/http-target-auth) · [Eventarc IAM](https://docs.cloud.google.com/run/docs/triggering/trigger-with-events).

На `ski-school-8f3ca` read-only подтверждены включённые API `artifactregistry`, `cloudbuild`, `cloudfunctions`, `cloudresourcemanager`, `cloudscheduler`, `eventarc`, `firebase`, `firebasehosting`, `firebaserules`, `firestore`, `iam`, `iamcredentials`, `identitytoolkit`, `logging`, `pubsub`, `run`, `secretmanager`, `serviceusage` и `storage` с суффиксом `.googleapis.com`. Для проверенного пути подготовки дополнительного включения API не требуется.

## 5. LIVE index

Сначала убедиться, что зафиксированы 69 READY и точного эквивалента нет.

```powershell
gcloud firestore indexes composite list --project=$project --database=$database --format=json
gcloud firestore indexes composite create --project=$project --database=$database --collection-group=verified_chat_messages --query-scope=collection --field-config='field-path=isHomework,order=ascending' --field-config='field-path=timestamp,order=descending'
gcloud firestore indexes composite list --project=$project --database=$database --format=json
```

Firestore добавляет `__name__ DESC` по направлению последнего поля. Дождаться READY и подтвердить точные три поля и единственную дельту +1 по resource name. Записать его и полный отсортированный набор имён в baseline файла approval. Остановиться при ошибке или неожиданном отличии. Индекс сохраняется при rollback приложения. [Команда gcloud](https://docs.cloud.google.com/sdk/gcloud/reference/firestore/indexes/composite/create).

## 6. Deployment и возврат после отдельного допуска

Перед единственным вызовом обновить snapshot и срок owner bundle, подтвердить credentials D, точные SHA, IAM etag, READY, отсутствие новых коммерческих обязательств, доступность rollback assets и один канал записи.

Поля обычного approval описаны в [07H-01](ca-sec-07h-01-production-deploy-guard.md#будущий-пользовательский-workflow). Для initial добавить `mode: "initial"`, `identityMigration` с полями `oldRuntime`, `oldBuilder`, `runtime`, `builder` и `invokers` из `productionInitial.cjs`. Для каждой старой Function использовать точный REST `updateTime`. В `baseline.events` ключом служит Function ID, значение содержит `name`, `uid` и `transport`. В `baseline.jobs` ключом служит Function ID, значение содержит `userUpdateTime` и фактический `audience`, если он задан. `initialInfrastructure.json` содержит обычные поля evidence, а также `manifestHash`, `identityMigration`, `managed` и `invokers` из approval. Посчитать SHA-256 файла после фиксации содержимого. Digest самого approval получить от владельца отдельным согласованным каналом.

```powershell
$env:CARVE_PRODUCTION_APPROVAL = $env:CARVE_OWNER_APPROVAL_PATH
$env:CARVE_APPROVAL_SHA256 = $env:CARVE_OWNER_APPROVAL_DIGEST
node --input-type=module -e "import {readApproval,validateCheckout,validatePlan} from './scripts/productionRelease.mjs'; const a=readApproval(process.env); validateCheckout(a,'full',process.env); validatePlan(a)"
npm run deploy:prod:full
```

Guard выполняет Run policy v3 GET, CAS POST `https://run.googleapis.com/v2/projects/ski-school-8f3ca/locations/us-central1/services/{lowercaseFunctionId}:setIamPolicy` с `updateMask=bindings,etag` в теле и повторный GET для каждой из 12 целей. Набор и member по [CREATE-контракту](ca-sec-07h-04-production-preparation.md#initial-transition-внутри-deployprodfull). Для семи существующих Scheduler jobs используется PATCH на `https://cloudscheduler.googleapis.com/v1/projects/ski-school-8f3ca/locations/us-central1/jobs/firebase-schedule-{FunctionId}-us-central1?updateMask=httpTarget` с тем же HTTP target, где меняется только `oidcToken.serviceAccountEmail`. До/после подтверждаются job config и project. При конфликте не повторять запись с новым etag. [Cloud Run IAM policy](https://docs.cloud.google.com/run/docs/reference/rest/Shared.Types/Policy).

При ошибке зафиксировать фактическое состояние и прекратить следующие фазы. После устранения причины сначала рассмотреть адресное завершение выпуска по свежему согласованному recovery plan. Если оно невозможно, согласовать и выполнить только нужные шаги восстановления или безопасной изоляции. Повтор initial approval и автоматический rollback исключены. `LOCAL_REHEARSAL: PASS`, `CLOUD_REHEARSAL: WAIVED_BY_OWNER`, `LIVE_ROLLBACK: NOT VERIFIED`. Владелец принял риск временной недоступности первого выпуска.

- Если согласована изоляция, снять фактически созданные public grants только там, где наблюдается ожидаемая дельта, тем же read/modify/write с policy v3 и etag. Затем убедиться в отказе неавторизованного вызова. Для шести новых Eventarc routes оценить безопасное сосуществование по фактическому состоянию и доставке. Если нужна изоляция, согласовать обратимый способ с учётом backlog и retries. Сохранить triggers и retention.
- Для старых Functions подготовить per-resource `PATCH https://cloudfunctions.googleapis.com/v2/{name}?updateMask=buildConfig.source,buildConfig.serviceAccount,serviceConfig.serviceAccountEmail,eventTrigger.serviceAccountEmail,labels` из свежего rollback snapshot. Маска Eventarc применяется только к восьми event targets. Включить также конфигурационные поля, которые фактически изменил релиз. Использовать подтверждённую source generation предыдущего SHA, прежний Compute default и сохранить существующий Eventarc UID/transport. Дождаться завершения LRO и сверить конфигурацию и доставку. Применимость in-place PATCH к Firebase-managed trigger в Production не проверена. При требовании replacement остановить восстановление этой цели и согласовать дальнейший шаг. [Functions v2 PATCH](https://docs.cloud.google.com/functions/docs/reference/rest/v2/projects.locations.functions/patch).
- Для семи jobs PATCH того же HTTP target старым OIDC identity из snapshot с тем же audience/URI. Сравнить scheduler GET до/после, затем observed natural ticks. Без ручного run.
- Для Rules восстановить только изменившийся release, Storage перед Firestore, точным `PATCH https://firebaserules.googleapis.com/v1/{releaseName}?updateMask=rulesetName` с прежним `rulesetName` и сверить active content hash. Возврат допустим только после оценки прежних Rules на доступ.
- Для Hosting вернуть только изменившиеся сайты на их собственные сохранённые версии. Команды для подтверждённого снимка приведены в [07H §17](ca-sec-07h-production-readiness.md#17-rollback-plan). Проверить released version, build-info и маршруты каждого сайта независимо.

После успешного релиза сверить 67 обслуживающих Functions, 14 Eventarc, семь Scheduler, active Rules, обе версии Hosting, IAM audit delta и естественную доставку. Затем провести отдельно утверждённый smoke и наблюдение за 403/5xx, очередями и отсутствием неожиданных денежных дельт.
