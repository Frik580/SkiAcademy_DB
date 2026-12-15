# CA-SEC-07H · Готовность Production

## 1. Executive summary

12 декабря 2026. **Аудит PARTIAL · Production BLOCKED · rollout NOT AUTHORIZED.** PR #245 добавил локальный guard. Normal release блокирует переход с 55 Functions на прежних identities к 67 Functions с выделенными identities. Открыты IAM и LIVE-индекс чата, безопасный initial transition с rollback, приёмка кандидата и разрешение владельца. [Обновление CA-SEC-07H-02/03](ca-sec-07h-02-data-compatibility.md) подтверждает отсутствие канонических коммерческих обязательств в проверенном снимке и сокращает план выпуска. Три LIVE-курса старого формата, две pending obligations и одна непарная инструкторская ссылка остаются на решение владельца.

13 декабря 2026. **04B Infrastructure configuration COMPLETE · Effective IAM acceptance PARTIAL.** Подтверждены две SA без пользовательских ключей, `CarveRuntimeAuth`, восемь исходных grants, 15 Run invoker grants и один LIVE-индекс READY. Владелец принял положительный прямой `actAs` на обеих SA только для подготовки. Результат Troubleshooter остаётся `UNKNOWN_INFO` по PAB. [Фактический журнал и effective IAM](ca-sec-07h-04b-cloud-preparation.md).

15 декабря 2026. **CA-SEC-07H — DONE.** Functions 67/67 на `9264bf5b`, Rules и оба Hosting sites на `f1270750`, отклонение D-1 (замена восьми Eventarc triggers) принято владельцем. `AUTHENTICATED UI SMOKE — PASS, OWNER VERIFIED`. Коммерческие операции и изоляция данных в Production — NOT VERIFIED. IAM cleanup вынесен в CA-SEC-07I. [Итоговый baseline и приёмка](ca-sec-07h-closure.md). Разделы ниже сохраняют состояние на момент аудита и подготовки.

## 2. Audit scope

Чтение Git/GitHub, Functions v2, Run services/revisions и IAM, Build, Registry, Scheduler, Eventarc, Firestore Admin, Storage, Rules, Hosting live и публичного build-info, Auth, Secret Manager metadata, Monitoring и Logging. Снимки последовательные, не атомарные. Права Troubleshooter ограничены. Нет подмены identity, чтения secret payload, полного обхода документов, объектных ACL, пользовательских сообщений или реальных smoke-операций. Даже чтение приложения может писать admission counters. Deploy, dry-run, создание fixtures, изменения IAM, данных и обработка очередей исключены.

## 3. Source of truth

Ветка `audit/ca-sec-07h-production-readiness` существовала, дерево исходно чистое. HEAD, origin/main и remote refs/heads/main равны `97d9c9664b0774e4ed833bb23c49a0ec26d2a797`, GitHub #244 MERGED. Последние пять — #244, #243, #242, #241, #240. Руководство — AGENTS.md, CONTEXT.md, .cursor/rules, [07F](ca-sec-07f-release-acceptance.md), [07G E14](ca-sec-07g-functional-release-acceptance.md). Оба DONE.

- [Аудиты](../audits/) CA-SEC-04, 05, 05B, 06A–C (включая retention), 07A/B, 07D final и 03–06, [старый план](../audits/CA-SEC-07D-production-release-plan.md), [DR](../audits/CA-SEC-07E-disaster-recovery.md). Для 03 использован #210, отдельного 03 в каталоге нет. Локальный `docs/audits/CA-SEC-07F-iam-hardening.md` исключён .git/info/exclude. Runtime manifest встроен в таблицы REQUIRED PERMISSIONS / waves, build scope также в `.scratch/ca-sec-07f-build-iam/{runbook,migration-runbook}.md`. Не полагаться на наличие этих файлов в чистом checkout. Production manifest с утверждёнными значениями не найден.
- [Provenance](../deployment-provenance.md), .firebaserc, firebase.json, .env.example, package.json, scripts/{runReleaseCommand,deploymentRelease,deploymentProvenance,deploymentVerification,verifyDeployment}.mjs, scripts/stagingFunctionsDeploy.cjs, functions/src/{index,stagingHttpCanaryRuntime,deploymentProvenance}.ts, firestore.rules, storage.rules, firestore.indexes.json. .github/workflows/ci.yml проверяет сборку и тесты, Production gate там нет.
- Воспроизводимые адреса доказательств ниже — ключи приложений. [P](ca-sec-07h-prod.json) и [S](ca-sec-07h-stage.json) индексированы Function ID. [I](ca-sec-07h-infra.json) — IAM, releases, hashes, jobs, triggers, indexes и ресурсы. [C](ca-sec-07h-checks.json) — builds, scoped grants и права текущего оператора. [G](ca-sec-07h-graph.json) — runtime graph и поимённый план. [M](ca-sec-07h-metrics.json) — агрегаты. Пользовательские principals скрыты, env содержит только имена. Не использовать снимки как IAM policy для записи.

## 4. Production inventory

Проект `ski-school-8f3ca`, номер 782358732601. 55 Gen 2 ACTIVE, Node.js 22, us-central1, 55 Run services, 55 успешных builds, один Docker repo us-central1/gcf-artifacts. 40 HTTP с allUsers run.invoker (прикладная авторизация либо публичная выдача), 8 Firestore и 7 Scheduler без публичного invoker. Нет подтверждённого allAuthenticatedUsers. В I.event все 8 управляемых triggers из eur3, default DB/namespace, транспорт Pub/Sub. Источники — bookings, payments, course_enrollments и создание domain_outbox. Точные filters, topic, subscription, SA и destination в I.event, retry в P.trigger.

I.jobs — 7 ENABLED, проверены 34 локации, HTTP OIDC Compute default, deadline 180 s, retryConfig в GET отсутствует. UTC каждые 5 мин — scheduledExpireGuestLessonReservations, scheduledExpireGuestCourseReservations, scheduledReconcileGuestConfirmationMismatches, scheduledResolveLessonBookingAttendanceOutcomes, scheduledResolveCourseEnrollmentOutcomes. scheduledDeliverDomainOutbox каждые 30 мин UTC, scheduledPurgeExpiredNotifications каждые 24 ч Asia/Almaty.

| Site | Live version и UTC 17.11.2026 | Назначение |
|---|---|---|
| ski-school-8f3ca | 11beb5df338530da · 21:23:00.684 | prod hosting:primary. carve.academy HOST_MISMATCH / OWNERSHIP_MISSING |
| carveacademy | c192bf56498d0e4a · 21:23:21.115 | отдельный clone destination, без custom domains и отдельного target |

Оба build-info независимо вернули SHA P из §5, production, dirty=false, сборка 21:18:03.755Z. Конфигурации равны S. Redirects отсутствуют. /api/img → optimizeimage, ** → /index.html. index и build-info no-store, assets immutable на год. CSP Report-Only, DENY, nosniff, strict-origin-when-cross-origin, камера/микрофон/geolocation запрещены. Точные scopes и директивы в I[site]. Не считать custom domain рабочим или включённым в Auth.

Firestore Native (default) eur3, защита удаления и PITR включены, earliestVersionTime 05.12 15:18Z, ежедневный backup на 14 суток, 12 READY. Restore не испытывался. TTL ACTIVE deleteAt для error_logs, guest_reservation_admission, security_request_limits. I.collections — только имена корневых коллекций.

Storage — app bucket ski-school-8f3ca.firebasestorage.app US-EAST1, uniform access off, PAP inherited, нет CORS/lifecycle в ответе. Нет публичного bucket binding, ACL и ранее выданные download URLs не проверены. EU backup bucket PAP enforced. Два служебных US-CENTRAL1 bucket с Google CORS, sources versioned с очисткой после трёх более новых версий, uploads Delete age 1. См. I.buckets и политики по имени. Media retention отдельно, lifecycle не менять.

Auth email/password и google.com включены (I.auth, C.*AuthProviders). App Check services API 403 disabled/unused, фактический enforcement UNKNOWN. В коде callables enforceAppCheck=false. Отдельного включения MFA/App Check нет в плане.

## 5. Production provenance matrix

P[n] — Function ID, регион, generation, runtime, updated (последнее изменение), sha/dirty, build resource и serviceAccount сборки, trigger, options (runtime SA, revision, limits и secret refs), run.trafficStatuses, revisionSA, revisionSha, image с digest и IAM. C[n] — build finishTime и actual builder. 55/55 метки Function и обслуживающей revision совпали с `14695f71ef93c95d7131493d5c002c9fc323a16d`, dirty=false, 100% на одной LATEST, builder и runtime Compute default. Всего три разных image URI с digest, общий образ нельзя атрибутировать по имени одного handler. UNKNOWN SHA по labels — 0. Независимая криптографическая привязка исходников к digest UNKNOWN. Все 55 отстают по identity. Только Production — 0, удаление не требуется.

## 6. Staging acceptance baseline

`ski-school-staging`, S[n] в том же формате. 67 ACTIVE, 100% на соответствующих revisions, обе метки совпадают, clean. Runtime carve-functions-runtime и builder carve-functions-build 67/67, Build SUCCESS 67/67. Hosting 222464ba454053b5 от 12.12 12:19:49Z, build-info b55ed27f clean. 14 Eventarc, включая 8 принятых бизнес-destinations и 6 client signals. 7 jobs с теми же частотами и OIDC runtime.

| SHA меток S | Functions |
|---|---:|
| 5ddf1eeac1fed0d10a661b3472097967e5768d9d | 5 |
| 4ea932cc6f396756294afc073841874c98c60f02 | 36 |
| e25d072a18e4db83dc70dc5a0e3be6dabf19a019 | 17 |
| b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22 | 9 |

Маскированные GET по E13/E14 подтвердили R1 cancelled rev 3 после expiry, Course B active rev 2, R2 pending rev 1 до планового истечения 13.12 13:02:23Z. Оставить lifecycle штатным. Никаких переносов, cleanup, seed или повторной отправки.

## 7. Release candidate

Принятый функциональный Staging SHA — **b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22**. git diff b55ed27f..97d9c966 содержит только отчёты 07F/G. В G.changedStage нет изменённых достижимых модулей. Shared domain и Functions package совпадают, различия index.ts старых групп относятся к staging runtime options, проверенным по ревизиям. Кандидат на Production с initial guard и результатами wire tests указан в [приёмке 05](ca-sec-07h-05-release-candidate-acceptance.md#git-и-ci).

## 8. Production vs Staging vs Git

P → RC включает #210–243, в том числе UI #211–217, #221, #223–225, проверки #226–227, App Check monitoring #230, admin step-up/revoke #231, guest proof #234, Chat #235, Course #236, starter credit #237, IAM #239–240 и #241–243. В S последний backend diff достигает executeCanonicalCommand, executeGuestCanonicalCommand, queryCourseEnrollmentReadModels, queryKaspiPayments, queryLessonBookingReadModels и четырёх scheduledExpire*/scheduledResolve*. #243 меняет расписание карточек курса. Отдельного выката только этих девяти в P недостаточно.

G.exports[n].roots связывает объявления index.ts через локальные helpers с модулями, G.modules — смежность статических импортов и re-export после транспиляции TypeScript без type-only. Внешние пакеты — листья. changedProd и changedStage исключают сам index.ts, который проверяется отдельно. Граф консервативный на уровне модуля, не доказывает исполнение каждого пути. Общая загрузка bootstrap, identity, admission и deployment package требуют охвата всех 67, включая девять с единственным изменённым модулем stagingHttpCanaryRuntime. Одновременный unguarded deploy запрещён. Из сопоставимых options кроме SA/revision и проектных refs изменилась concurrency optimizeImage 80 → 4. В системных env ключ FUNCTION_SIGNATURE_TYPE различается у deleteErrorLog и optimizeImage, сверить SDK discovery, вручную не переносить.

## 9. Full deployment scope

| Component | Production state | Target state | Required action | Dependencies | Risk | Evidence |
|---|---|---|---|---|---|---|
| Functions | 55 | 67 | 55 PATCH, 12 CREATE по §16 | guard, IAM, индекс | P1 | P/S/G |
| 03/04 | до #210 | guest proof, instructor binding, private projections, dispatcher с запретом неизвестных команд | сменить обработчики и клиент | связи и replay | P1 | commandPolicies, instructorIdentity |
| 05B | старые прямые пути | scoped reads, LIVE/TEST isolation, protected media | обе Rules и клиент | signals, chat | P1 | §12 |
| 06A/B | старые загрузки | проверка MIME и байтов, квоты Account | bookingChatMedia, protectedImages, клиент | Storage, Firestore | P2 | 06A/B |
| 06C | 80 concurrent | 4, variants, global quota, DNS, conditional WebP, coalescing и меньше Storage reads | PATCH optimizeImage | /api/img | P2 | optimizeImageHttp |
| 07A/B/D/G | до изменений | мониторинг, admin, guest, trusted chat, Course, Wallet, recipient ownership и расписание | Functions + Hosting + Rules | §11–13 | P1 | §8 |
| Hosting | две версии | единый RC build | primary → verify → clone → verify | окно | P1 | I, deploymentRelease |
| Firestore Rules / Storage Rules | P | обе RC | обновить отдельно | старые вкладки | P1 | I.rules |
| Indexes | 69 READY | 70 LIVE rollout, 3 DEFERRED | создать один | READY до chat | P1 | §12 |
| IAM runtime/build | Compute Editor | R/B | создать и выдать точечные роли | owner | P1 | §10 |
| Eventarc | 8 | 14 | сохранить 8, добавить 6, auth R | in-place proof | P1 | I.event/stageEvent |
| Scheduler | 7 | 7 | сохранить расписания, заменить OIDC на R | invoker | P1 | I.jobs |
| Secrets | GUEST_ACTION_TOKEN_SECRET v1 ENABLED | тот же Production secret | добавить R accessor, проверить 38 → 42 refs | без rotation | P1 | I.versions, P/S |
| Env/Auth | production | production | проверить .env.example, проект, bucket, DB, region, Auth domains, отсутствие emulator/debug | build | P2 | I.auth |
| Backup, TTL, redirects, CSP headers | уже настроены | сохранить | сверить до/после | restore gate | P2 | I |
| Migration, settings | обязательная массовая миграция не установлена | без автоматических записей | UNKNOWN для legacy, проверить отдельно | §11 | P1 | выборка |
| Cloud Build / Registry | Compute, gcf-artifacts | B, тот же repo | scoped grants, без смены policy сборок | §10 | P1 | C |

CREATE HTTP — chatMessagesStream, mutateChatMessage, protectedImages, queryChatMessages, queryScopedClientDocuments, revokeOwnAdministratorSessions. CREATE Eventarc — syncClientActivitySignal, syncClientCourseContentSignal, syncClientCourseSignal, syncClientInstructorSignal, syncClientNotificationSignal, syncClientUserSignal. Точные оставшиеся 55 PATCH — все ключи P. В G действие относится к Function, не разрешает пересоздание trigger. Нет отдельного Hosting deploy для второго сайта из исходников.

## 10. IAM and infrastructure readiness

На исходном снимке I.iam Editor у Compute default, App Engine default и 782358732601@cloudservices.gserviceaccount.com. Один user Owner, нет parent в project GET. Compute также project run.invoker и eventarc.eventReceiver, accessor на секрете. Старый Cloud Build SA имеет builds.builder, не обслуживает текущие 55 builds. Firebase Admin SDK имеет auth.admin, storage.admin и tokenCreator, Pub/Sub agent также tokenCreator. Остальные service agents перечислены в I.iam. Не удалять роли по одному снимку. Локальные policies трёх прежних SA без bindings. На исходном снимке оператор testIamPermissions получил actAs/setIamPolicy на этих SA, getAccessToken не возвращён. Troubleshooter Compute для БД, secret, bucket, AR, IAM вернул 403. Для текущего deploy principal и результатов по выделенным SA см. [04B](ca-sec-07h-04b-cloud-preparation.md).

Ниже исходная матрица подготовки. R = carve-functions-runtime@ski-school-8f3ca.iam.gserviceaccount.com, B = carve-functions-build@ski-school-8f3ca.iam.gserviceaccount.com. Перед каждой записью требуется свежая policy с etag и сохранение остальных bindings. Откат снимает только согласованные добавленные членства после проверки зависимостей и актуальной policy. [Состояние каждой операции 04B](ca-sec-07h-04b-cloud-preparation.md#mutation-ledger).

| Предлагаемая мутация | Причина и радиус | До и проверка | Обратная операция |
|---|---|---|---|
| Создать R, B без ключей, project role CarveRuntimeAuth с firebaseauth.users.get и firebaseauth.users.update | lookup/revoke во всём Auth | разрешение владельца, проверить имена и точный набор | отвязать роль, отключить новые SA после проверки нулевого использования, удаление отдельно |
| R → roles/datastore.user, roles/eventarc.eventReceiver и CarveRuntimeAuth на проекте | транзакции и события, широкий доступ к данным | подтвердить границы default DB и отказ IAM admin | снять три конкретных grant, убрать созданную роль только без потребителей |
| R → roles/storage.objectUser на app bucket, roles/secretmanager.secretAccessor только на GUEST_ACTION_TOKEN_SECRET | media, proof и admission | подтвердить отсутствие прав backup/sources и управления секретами | снять по одному grant |
| B → roles/storage.objectViewer на gcf-v2-sources-782358732601-us-central1, roles/artifactregistry.writer на us-central1/gcf-artifacts, roles/logging.logWriter на проект | source, image, logs всех builds | проверить success и ожидаемый запрет Firestore, secrets, user media | снять все три по ресурсам после прекращения builds |
| Для согласованного deploy principal при необходимости roles/iam.serviceAccountUser на R и B | actAs, возможность запускать от их имени | сначала проверить existing permissions и независимый recovery principal | убрать только новые actAs grants |
| R → roles/run.invoker по одному на 14+7 приватных services, trigger SA и Scheduler OIDC → R | доставка, влияние на retries и старые jobs | до переключения проверить invoker, Pub/Sub signing, сохранение filters/transport/URI | восстановить Compute на старых 8+7, подтвердить delivery, затем убрать новые grants. Новые 6 отдельно изолировать |

Editor removal, снятие Compute project invoker и оптимизация App Engine/cloudservices — отдельное решение после inventory сторонних потребителей, теста восстановления и доказательства независимого доступа. До закрытия или явного согласования переходного риска не заявлять parity 07F. Не переносить staging credentials, service agents или project numbers. Нет необходимости создавать новый repo, secret или базу.

## 11. Data compatibility

Актуальный инвентарь и выводы опубликованы в [07H-02/03](ca-sec-07h-02-data-compatibility.md#production-inventory). Таблица ниже сохраняет исходный снимок 15:16 UTC.

Каталог корневых имён I.collections не раскрывает subcollections. Дополнительно проекции до пяти документов на группу (без имён, ID, контактов или содержимого), только наличие технических полей. Нерепрезентативная выборка, не сертификат совместимости. Статус относится к конкретной проверяемой несовместимости.

| Область | Evidence / статус | Последствие и проверка до допуска |
|---|---|---|
| Account, Participant | NOT FOUND пропуск lifecycle/revision/dataScope в 5 users и 5 participants, role 5/5 users | активный Account и отдельная личность каждого Participant. Проверить self/dependent и отсутствие пересечения доступа, backfill не доказан |
| ParticipantManagement, Instructor | UNKNOWN целостность. 5 management с role/revision, 2 instructor_relationships с revision, 3 instructors с revision/dataScope, есть participant_management_active_owner | profile instructorId и catalog linkedAccountId должны взаимно совпасть, иначе отказ. Проверить действующие пары и отзыв доступа, исправления отдельно |
| Booking, guest, CourseEnrollment | UNKNOWN, bookings и course_enrollments не перечислены | guestParticipantProof / guestLinkCredential условно обязательны для повторного использования или link, проверять purpose, subject и owner. Старые сессии могут потребовать повторного proof. Одна бронь на party, Enrollment на Participant. Не восстанавливать владение по контакту |
| Course / CourseDay | EXISTS — среди 5 courses один LIVE без revision и lifecycle. Ещё три LIVE с revision и один TEST. Нет подтверждения связанных дней | CourseSchema в courseEnrollmentAttendanceAdminIssue.ts default active для lifecycle, revision ≥1 обязательна. courseCatalogReadModels фильтрует parseCourse и active. Возможно исключение legacy из каталога. Сравнить видимость старым и новым parser на обезличенной структуре, canonical days, roster, scheduleProjection. До выяснения нет разрешения на repair |
| Attendance, Progress, Achievements | UNKNOWN покрытие и instructor relationships | проверять scoped read после начала занятия, отсутствие факта остаётся unknown, deadline и issue не заполнять по времени. Проверить cross-participant deny |
| Payment, Wallet, MonetaryEvent, Revenue | UNKNOWN полнота. monetary_events в выборке 1 с currency/dataScope, payments не перечислена, wallet вложен в users | сверить §13, не считать отсутствие root нулевым балансом |
| Chat, legacy projections | EXISTS изменение контракта, UNKNOWN записи | messages остаются архивом с очищенным авторством, новые verified_chat_messages читает сервер вместе со старыми, проверяет права и SSE. Старый UI не видит новые записи. Проверить homework, cursor, отзыв, нет обязательного копирования истории |
| Notifications, Domain Outbox | EXISTS 2 pending, leased и dead_letter NOT FOUND по delivery.status с limit 10 на значение | проверить due/channel/recipient без отправки. Guest email, account in_app, transfer по canonical ownership. Старая obligation автоматически не исправляется. Не replay/backfill |
| Media, legacy URLs | UNKNOWN существующие ссылки, MIME и ACL | protectedImages проверяет права на participant-avatars и admin images, bookingChatMedia — thread access, лимиты Account/байтов, proxy не выдаёт приватный оригинал. Сверить допустимые пути и отказы старых clients. Без копирования объектов и переноса quota counters |

Новые scoped reads и invalidation signals опираются на users, instructors, courses, course_catalog_content, notifications, activity_logs. Отсутствие сигналов до первого события не разрешает широкую подписку. TEST всегда изолирован по dataScope/testSessionId. Обязательного массового backfill в diff нет. Для проблемных связей и legacy-course возможен отдельный согласованный ticket, запуск сейчас исключён.

## 12. Rules and Indexes readiness

Активные releases I.rules — cloud.firestore → 621b219b-01bd-4a23-abfa-e19d9e8718e1 и firebase.storage/ski-school-8f3ca.firebasestorage.app → cef9700f-a71a-4994-bfe9-67219d6fae00. LF blobs совпали с 14695f71 (55a1cddd и 431d8cc9). Старый cloud.firestore/null → de079cb4… не трогать. S hashes после нормализации LF равны RC (Firestore d542d857…, Storage a18a2b71…, C). Новые Rules ограничивают прямые списки, запись canonical courses, старый chat, error_logs, TEST namespace и запись avatars. Новые gateway и callable должны работать до закрытия этих путей.

69/69 P READY совпадают с подмножеством 73 определений по collectionGroup/queryScope/порядку полей без неявного __name__. S 73 READY. Старый план «без индексов» устарел. Добавить только COLLECTION verified_chat_messages (isHomework ASC, timestamp DESC, __name__ DESC). chatMessagesRead.ts:37–40 фильтрует homework и сортирует по timestamp и ID. Ждать READY. Не запускать полный sync. Два notifications (dataScope, testSessionId, userId ASC, timestamp ASC либо DESC) и один activity_logs с timestamp DESC остаются DEFERRED, scopedClientReads добавляет testSessionId для TEST. LIVE-зависимость не найдена.

| Hosting / Functions / Rules | Оценка |
|---|---|
| старые / старые / старые | работающий baseline с прежними рисками, smoke заново не проводился |
| старые / новые / старые | частично совместимо, старые guest proof, admin step-up, proxy и replay могут отказать, прямые записи ещё разрешены |
| старые / любые / новые | несовместимо для прямых reads, chat, удаления логов и media. Старые вкладки требуют обновления |
| новые / старые / любые | отсутствуют 12 endpoints/triggers, недопустимо |
| новые / новые / старые | старые обходные пути ещё открыты, безопасность не принята |
| новые / новые / новые | целевое, принято на S с исключениями, требуется проверка P |

Для сокращённого выпуска подтвердить переход Functions → Firestore Rules → Storage Rules → Hosting и согласовать действия при частичном результате или обращении со старой вкладки. Границы проверки приведены в [07H-02/03](ca-sec-07h-02-data-compatibility.md#ca-sec-07h-03--начальный-переход-и-полный-выпуск).

## 13. Financial integrity

Сравнение 14695f71 → b55ed27f, functions/src/canonical/{finance,commands,courses,bookings}. Основной financeCommands.ts без прямой правки. Изменены financeAudit, starterCreditCommands, financeCorrectionCommands, authorization и replay. grant_starter_credit сохраняет ответ старому клиенту и исторический replay, новые вызовы без записи. Маскированное чтение settings/starter_credit.amountKzt = 0. Перед rollback проверить снова. Возврат к старому коду возвращает возможность выдачи при иной настройке. TEST reconciliation исключён до payment read, LIVE correction проходит server policy. Новой валюты или миграции схем Payment/Wallet не найдено.

- Booking, Course и guest — сверять один платёжный результат для соответствующего объекта, KZT, отсутствие дубля списания или refund, корректный остаток users/{id}/wallet/state по проведённым MonetaryEvent и исходному остатку. Не выводить сумму из статуса Booking. Сверять correction с исходной операцией и отдельным основанием. Revenue — вклад Booking/Payment только один раз, сверять projection после естественной доставки. Никакого пересчёта по таймеру или выдуманной Attendance.
- idempotentCommandExecution проверяет actorScope, scope/session, kind и fingerprint, возможна повторная авторизация. Сохранять command_idempotency и исходный ключ. Не повторять с новым ID при неизвестном результате. Замена образа сама не создаёт Firestore write, но retry, незакрытая lease, scheduled expiry, outcome work и guest mismatch reconciliation могут обработать старую работу и изменить результат. Проверка актуального состояния в courseEnrollmentOutcomeWorkSync снижает риск устаревшего события, не гарантирует exactly once.
- До окна получить обезличенные bounded summaries по due work, age, статусам и дубликатам, проверить две pending obligations. Корневые payment/booking/work не обнаружены в listCollectionIds, это не доказательство отсутствия исторических рисков. Полного live-reconciler в рамках аудита не проверяли. Если нет разрешённого наблюдения, выпуск остановить. После каждого этапа сопоставить изменения только для затронутых операций с audit/idempotency и ledger. При расхождении остановить дальнейшие записи согласованным способом, сохранить evidence, передать владельцу финансов. Не дренировать, не исправлять и не делать компенсирующую проводку автоматически.

## 14. Operational baseline

M, окончание 12.12.2026 15:18:27Z. Cloud Monitoring run.googleapis.com/request_count и request_latencies, cloud_run_revision, SUM за окно. Logging entries:list до 1000 совпадений на фильтр без payload в отчёте. {} — пустой ответ. Запросы включают служебные тики, не гарантируют покрытие пользовательских путей.

| Метрика | 24 ч | 7 дней |
|---|---:|---:|
| Run HTTP 200 / 204 | 1496 / 2 | 10429 / 2 |
| Run 4xx / 5xx, включая 503/504 | 0 / 0 | 0 / 0 |
| Среднее, мс | 693 | 722 |
| Верхняя граница bucket p95, мс | 1421 | 1563 |
| Starting new instance | 52 | 363 |
| PERMISSION_DENIED / audit status 7 | 0 / 0 | 0 / 0 |
| Eventarc errors / sync и deliver HTTP ≥400 | 0 | 0 |
| timeout / dead_letter по строке | 0 / 0 | 0 / 0 |
| Scheduler ERROR | 1 | 2 |
| MaxListenersExceededWarning | 10 | 10 |
| Совпадения retry | 48 | 336 |

Scheduler — scheduledExpireGuestLessonReservations 11.12 06:42:12Z без HTTP-кода и scheduledResolveCourseEnrollmentOutcomes 12.12 00:12:09Z HTTP 500. У всех семи последние три записи с HTTP ≥200 показали 200. Проверить причины и фактическое завершение work отдельно. Эти ошибки не отражены как Run 5xx. OBS-01/07G-04 в P по кодам не воспроизведены, нет сопоставимого профиля пользовательской нагрузки. Предупреждение OBS-07G-05 встречается в P, причина UNKNOWN. Фильтр proxy по имени недостаточен, отдельный запрос optimizeimage severity≥ERROR за 7 дней пуст. Строки retry не измеряют дубли. Нулевое число строк не равно гарантии доставки. Backlog OBS-01 и 07G-03…08 не включать автоматически.

## 15. Deploy Guard readiness

**CA-SEC-07H-01 · LOCAL DONE · PRODUCTION LIVE READINESS BLOCKED.** [Guard и manifest](ca-sec-07h-01-production-deploy-guard.md) влиты через #245. Release runner выполняет preflight и отдельные фазы, Hosting clone идёт после проверки primary. Для текущих 55 Compute normal deployment заблокирован. Live IAM, новые revisions и wire-контракт перехода требуют отдельного подтверждения.

Local Completion Review подтвердил на firebase-tools 15.34.1 с подменой API, что две onRequest и четыре onCall после CREATE запрашивают запись Run IAM для allUsers. Для шести новых Firestore signals Fabricator не назначает invoker. До перехода нужны отдельное решение о допустимом IAM diff, подготовка R/B и proof для project permissions, а после появления каждого сервиса — проверка фактической политики и доставки. Все 12 initialCreates закрыты для CREATE через normal, включая частично переведённый fleet. В [07H-04](ca-sec-07h-04-production-preparation.md) подготовлен локальный initial mode с отдельным approval и контролируемыми IAM ADD для 12 точных Run services. Production допуск зависит от effective IAM, READY индекса, проверяемого managed rollback и согласованного окна. Актуальный порядок приведён в §16. См. [матрицу и условия будущей проверки](ca-sec-07h-01-production-deploy-guard.md#local-completion-review).

Обязательные live-критерии включают сверку Cloud Build source generation и digest, ревизий, трафика и IAM delta. Локально сверяются утверждённый SHA, чистота checkout, сгенерированный и скомпилированный provenance, метки и доступные сведения Build/Run. Независимой криптографической аттестации нет. Статусы §20 и §23 по Production остаются в силе.

**На момент исходного аудита.** scripts/deploymentProvenance.mjs задаёт functions:prod как обычный firebase deploy с --only functions. full:prod шире и запрещён. scripts/stagingFunctionsDeploy.cjs:211–215 требует marker только при GCLOUD_PROJECT=ski-school-staging. Пин CLI 15.34.1, project number, регион, source bucket, проверка плана, запрет delete/recreate, подстановка builder и post-check успешной сборки/serving работают для S. stagingHttpCanaryRuntime возвращает {} вне S. Обычная проверка labels/dirty и сравнение build-info с локальным SHA после выпуска не гарантируют согласованный scope, правильные identities или отсутствие побочных IAM writes.

Предложение в существующем release path, отдельный ticket без реализации здесь.

1. Fail closed для неизвестного project, raw prod Functions и full deploy. Проверить чистый checkout, полный одобренный SHA, lockfiles, SDK/CLI, .firebaserc, resolved project number, все project-specific переменные. Отделить Hosting-only. Проверить staging и production отрицательными wire-тестами, включая обход marker.
2. До первой записи сравнить discovery, remote inventory, регион, URL transport, source generation/hash и список CREATE/PATCH с подписанным subset G. Запретить delete, recreate, неявные IAM/API изменения, неожиданные job/trigger diff и пропуск цели. Точно задать R, B и secret project во всех путях. Обнаружение необходимости replacement означает STOP и отдельный план.
3. После каждой цели сверить Operation, build SUCCESS и actual SA, resolved source, digest, labels обеих поверхностей, options, traffic, invoker, trigger и job. Для неизменённых целей сверить снимок. Проверить IAM audit delta. Сохранить журнал отката вне репозитория без credentials. Локальный guard не ограничивает иных операторов, нужен единственный согласованный канал записи.
4. Hosting-only уже поддержан `npm run deploy:prod` через runReleaseCommand → deploymentRelease. Проверить список сайтов и отсутствие прочих deploy hooks, production build, primary verify, затем clone и повторную проверку обоих. Любой partial release останавливает процесс.

## 16. Rollout plan

Действует [план 07H-04](ca-sec-07h-04-production-preparation.md) на основании [07H-02/03](ca-sec-07h-02-data-compatibility.md). Отдельно согласовать [подготовку IAM и одного LIVE-индекса](ca-sec-07h-04-cloud-operations.md). Первый `npm run deploy:prod:full` с initial approval начинает с одного scope 55 PATCH + 12 CREATE, проверяет identities, Eventarc и Scheduler, затем продолжает Rules и Hosting в том же запуске. Последующие releases используют normal approval.

Фазы full — Functions и их проверка, Firestore Rules, Storage Rules, Hosting primary и синхронизация второго сайта. После ошибки остановить дальнейшие фазы, сверить фактически изменившиеся ресурсы и применить §17 к затронутым поверхностям. Production deployment требует отдельной авторизации.

## 17. Rollback plan

Только для отдельно разрешённого восстановления. Остановить выдачу deploy, удерживать окно, записать последнюю успешную цель, текущие traffic, identities, event offsets/lease и финансовый delta. Сначала локализовать проблему. При общем возврате сохранить запрет старых записей, вернуть согласованные backend и маршруты, затем совместимые Rules и обе версии UI под закрытым доступом. Вновь открыть после §18–19. При утечке или ошибке прав приоритет у изоляции, старые разрешительные Rules автоматически не возвращать.

**R1.** Для существующей Gen 2 сначала GET service и старой revision из P, проверить Ready, digest, регион, runtime, доступ к старому secret и возможность управления traffic соответствующим service. Пример PowerShell для одной выбранной цели согласно [Cloud Run traffic](https://cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration). Не запускался.

```powershell
$baseline = Get-Content -Raw docs/operations/ca-sec-07h-prod.json | ConvertFrom-Json
$id = 'queryLessonPricingSettingsReadModel'
$old = $baseline.$id
$revision = $old.options.revision
$service = $old.run.latestReadyRevision.Split('/')[-3]
gcloud run services update-traffic $service --project=ski-school-8f3ca --region=us-central1 --to-revisions="$revision=100"
```

После переключения проверить trafficStatuses 100%, digest, ошибки и права. Дождаться завершения in-flight. Следующий Functions deploy способен перезаписать routing. Настройки управляемой Function, trigger, IAM и builder восстанавливаются отдельно по runbook. Если старая revision недоступна, оценить адресный guarded PATCH прежней source generation и конфигурации из snapshot. Пересборка может дать другой digest. Владелец снял требование предварительной облачной репетиции. Применимость in-place восстановления в Production остаётся `LIVE_ROLLBACK: NOT VERIFIED`.

**R2.** У новых 12 нет старой revision. Закрыть доступ новым HTTP через заранее утверждённое снятие только добавленного public invoker при отсутствии иных grants, проверить deny. Для шести signals до CREATE обязателен испытанный способ остановки или безопасного сосуществования с прежним backend. Снятие invoker с Eventarc порождает retries и не является выключателем. Не удалять функции или subscriptions. Для 8 старых восстановить trigger SA, filters и transport по I.event только подтверждённым in-place путём, для 7 jobs вернуть OIDC/URI по I.jobs. Проверить natural ticks и backlog, затем IAM §10. Если нужен recreate или отсутствует способ изоляции — NO-GO до отдельного runbook.

**R3.** Для каждого изменённого release GET и сравнение с ожидаемой новой версией, затем [Rules releases.patch](https://firebase.google.com/docs/reference/rules/rest/v1/projects.releases/patch) на точный name из I.rules, body с release.name, прежним release.rulesetName и updateMask=rulesetName. В обратном порядке Storage → Firestore. Проверить GET, LF hash §12 и deny/allow. Если старая политика вновь открывает неприемлемый путь, удержать изоляцию до fix-forward. Индекс оставить.

**R4.** Независимые [Hosting clones по version ID](https://firebase.google.com/docs/hosting/manage-hosting-resources) только на изменившихся сайтах, под закрытым доступом.

```powershell
firebase hosting:clone 'carveacademy:@c192bf56498d0e4a' 'carveacademy:live' --project ski-school-8f3ca
firebase hosting:clone 'ski-school-8f3ca:@11beb5df338530da' 'ski-school-8f3ca:live' --project ski-school-8f3ca
```

При partial до clone вернуть только primary. После каждой команды проверить exit, новую release, старый build-info, headers и bundles. Не клонировать повреждённый live. Убедиться заранее, что версии сохранены и разрешены для clone.

**R5.** Отправленные уведомления, revoked sessions, verified chat, overwrites media, expiry, проведённые операции и денежные corrections не отменяются rollback кода. Сохранить audit, idempotency, pending и evidence, провести адресную сверку. При потере данных — отдельный DR в изолированную базу и решение владельца, без штатного восстановления всей Production поверх текущих данных.

## 18. Production smoke plan

Назначить наблюдателя и владельца остановки. Выполнять после отдельного допуска. Отчёт по каждому пункту — UTC, роль без UID, сайт, build/revision, ожидаемое и фактическое, PASS/FAIL/NOT VERIFIED. Не сохранять содержимое экранов или ответов с PII.

1. Без сессии открыть оба web.app, проверить 200, index, JS/CSS, build-info, отсутствие ошибок загрузки, заголовки и CSP reports, /api/img на штатном публичном примере, гостевой каталог и расписание. Не отправлять форму и не инициировать оплату.
2. С существующими разрешёнными сессиями проверить доступ и отсутствие чужих разделов. Admin — workspace, course card, реальные CourseDay и read-only finance. Instructor — собственное расписание, доступный roster и Revenue. Student — cabinet, смена двух разрешённых Participants без старых карточек и Chat, Booking, CourseEnrollment, Wallet. Сверить прежние значения с разрешённым baseline без копирования.
3. Открыть существующий разрешённый thread, архив и homework, проверить SSE, защищённые media и отсутствие чужого контента после смены контекста. Не отмечать сообщения прочитанными, не менять Attendance, не загружать файлы. Проверить изоляцию по заранее согласованным отрицательным сценариям без перебора идентификаторов.
4. До шагов 1–3 классифицировать cache fills, admission, session refresh, last-seen, mark-read и telemetry. Использовать только пути без непредусмотренных записей. Если невозможно — отдельное разрешение либо NOT VERIFIED и возврат к владельцу, редирект на login не PASS. Никаких реальных оплат, внешних уведомлений, TEST sessions и ручных запусков jobs.
5. Mutating smoke по умолчанию исключён. Если невозможно подтвердить критическую доставку пассивно, согласовать отдельный сценарий на изолированной среде с synthetic identities, отключённой внешней доставкой и без денежных эффектов. До любой Production fixture нужны отдельные scope, доказательство невидимости пользователям, TTL/штатное завершение и утверждённый cleanup. Без них не создавать.

## 19. Monitoring and stop conditions

Предлагаемые пороги для утверждения, не действующие SLO. После каждой цели сразу проверить §15, затем каждые 5 мин в окно и минимум 30 непрерывных минут после последней операции или исправления. Повторить через 1, 6 и 24 ч. Для каждого инцидента записать revision, счётчик, окно и решение без payload.

- Немедленный STOP при одном неверном project, SHA, SA, неразрешённом grant, непредусмотренном delete/recreate, доступе к чужим данным, дублировании платежа, несогласованном KZT delta или ошибочном адресате. Изоляция и §17, финансы R5.
- Один неожиданный 403/5xx, 503/504, новый dead_letter или отказ trigger — пауза и атрибуция. Повтор по тому же пути за 5 минут либо подтверждённая регрессия критического чтения — откат поверхности. Ожидаемые запреты ролей отделить. Три неожиданных 4xx на одном разрешённом действии за 5 минут — пауза.
- При ≥20 запросах за 5 минут на сопоставимом наборе p95 >3,2 с два окна подряд — пауза, сопоставить cold starts и endpoint mix. При меньшей нагрузке не заявлять статистический PASS. Warning burst ≥10 за 30 минут расследовать, одно предупреждение не основание для отката.
- Проверять естественный tick каждого job. Два пропуска периода или две ошибки подряд — остановить, проверить OIDC и очереди. Для daily дождаться штатного запуска в +24 ч. Для 14 triggers сверить destination, транспорт, ошибки доставки, oldest unacked и естественные события. Рост oldest age два интервала подряд или просроченная lease — пауза. При отсутствии событий записать NOT OBSERVED, не создавать события ради отчёта. За 30 минут нельзя гарантировать все тики.
- До закрытия сопоставить 67/67 identities и builds, 14/14 routes, 7/7 jobs, 2/2 сайтов, Rules, 70 READY, отсутствие несогласованных IAM и денежных изменений. Отдельно зафиксировать неиспытанные пути.

## 20. Accepted exceptions and residual risks

Приняты только для S. Ни одно waiver не перенесено автоматически.

| Исключение | Возможный эффект в P | Контроль и решение |
|---|---|---|
| EV-01–03 WAIVER | funded-pending не завершится | наблюдение mismatch, due work и KZT, решение владельца либо отдельная репетиция |
| EV-08 WAIVER | поздняя оплата изменит результат после completion | сверить Revenue и correction, отдельное принятие либо тест вне P |
| R3 automated evidence | потерянное уведомление при transfer | проверить естественную доставку по ownership, принять отсутствие live proof либо повторить на S |
| R1 automated evidence | отказ link либо неверный recipient | replay/ownership tests и отдельное принятие отсутствия live proof |
| AP-08 TEST protectedImages | не относится к LIVE acceptance | сохранить TEST deny, отдельное решение не нужно без расширения scope |
| Self-service link UI | нет самостоятельного сценария | product gap вне rollout, не обещать возможность |
| Guest course confirmation after payment | доставка после оплаты не подтверждена | вне согласованного regression scope, владелец подтверждает границу или назначает отдельную проверку |

## 21. Blockers

| Блокер | Условие закрытия |
| --- | --- |
| Production effective IAM acceptance | Единственный открытый технический gate. Прямые проверки D и существующие Runtime invoker grants подтверждены. Оставшиеся обязательные tuples и минимальный способ их закрытия перечислены в [финальной оценке 05](ca-sec-07h-05-release-candidate-acceptance.md#final-iam-and-rollback-assessment). |

## 22. Owner decisions required

Владелец утвердил ограниченный scope IAM и LIVE-индекса для 04B и назначил deploy principal. В 05 владелец принял локальную репетицию и риск временной недоступности при первоначальном выпуске. После закрытия IAM потребуется отдельное разрешение на rollout и указание ответственного за recovery. Перед rollout повторить ограниченную проверку коммерческих обязательств по действующему preflight. Решения о карточках старого формата, исторических связях LIVE Account–Instructor и двух старых уведомлениях остаются в backlog коммерческого запуска. Аварийные мутации требуют отдельного разрешения.

## 23. Final readiness verdict

**Итог 15.12.2026: CA-SEC-07H DONE, Production выпущен и принят.** Блокер §21 закрыт выпуском. Вердикт ниже — исторический, на момент приёмки кандидата. Актуальное состояние, ограничения проверки и следующий этап — в [закрытии CA-SEC-07H](ca-sec-07h-closure.md).

**Release candidate acceptance BLOCKED по Effective IAM · Infrastructure configuration COMPLETE · Production rollout NOT AUTHORIZED.** [CA-SEC-07H-05](ca-sec-07h-05-release-candidate-acceptance.md) привязывает приёмку к `6eb7282e90a0d7ce1188df06b599b1c753674f16`. `quality` и `Playwright E2E` прошли на этом SHA. Dedicated Runtime/Build identities и LIVE-индекс `CICAgJil_p8K` READY. Initial transition IMPLEMENTED, TEST index delta 0, migration NOT REQUIRED.

`LOCAL_REHEARSAL: PASS` · `CLOUD_REHEARSAL: WAIVED_BY_OWNER` · `LIVE_ROLLBACK: NOT VERIFIED`. При частичном выпуске сначала рассмотреть контролируемое завершение после устранения причины. При необходимости использовать адресное восстановление или изоляцию по действующему runbook. `AUTHENTICATED WORKFLOW: NOT VERIFIED`.

Локальный initial guard поддерживает адресное принятие диагностического риска после проверки точного IAM baseline и прямого actAs. Заранее подтвердить IAM для Runtime Firestore и OIDC service agents. Решение владельца по конкретным допустимым UNKNOWN и CI для фактического нового SHA остаются открыты. Перед CA-SEC-07H-06 закрыть [оставшиеся обязательные IAM-проверки](ca-sec-07h-05-release-candidate-acceptance.md#final-iam-and-rollback-assessment) и получить отдельное разрешение владельца, привязанное к фактическому deploy SHA и свежему baseline. [Контракт и команды approval](ca-sec-07h-05-release-candidate-acceptance.md#шаблон-owner-approval-для-ca-sec-07h-06).
