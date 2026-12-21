# CA-LAUNCH-03A — Production Release Readiness

Дата: 2026-12-19. Production `ski-school-8f3ca`. Цель — подготовить выпуск исправления Kaspi QR (CA-LAUNCH-02B) в Production. Deployment в этой задаче не выполнялся. Связано: [CA-LAUNCH-02](ca-launch-02-commercial-readiness.md), [Deploy Guard 07H-01](ca-sec-07h-01-production-deploy-guard.md), [закрытие 07H](ca-sec-07h-closure.md), [provenance](../deployment-provenance.md).

## VERDICT

**Выпуск выполнен 19.12 (CA-LAUNCH-03B): Functions `18d3bb88`, Hosting `20e9e023` через CA-OPS-01. Итог и read-only проверки — в [CA-LAUNCH-02](ca-launch-02-commercial-readiness.md#ca-launch-03b--выпуск-в-production--19122026). Ниже исходный план.**

**READY_TO_DEPLOY · кандидат и план выпуска готовы. Технических блокеров не найдено.** Выпуск начинается только после действий владельца из §10: approval bundle на каждый запуск и отдельное разрешение. Без них штатный Deploy Guard выпуск не запустит, и это ожидаемое поведение.

Успешный smoke в Staging не считается доказательством безопасности для Production. Готовность обоснована отдельно: полный diff кода (§2), сверка live-состояния Production (§1, §4), Rules и индексы (§3), ограничения guard (§5) и критерии остановки (§8).

## 1. Фактическое состояние Production · 19.12.2026, только чтение

| Поверхность | Факт | SHA |
| --- | --- | --- |
| Hosting `ski-school-8f3ca` | version `0e3d3c2a308cdc7d`, release 17.12 12:33:09Z, `build-info` production, `dirty: false` | `2e787beada0972156bcdd02ae1f93b587501c2bd` |
| Hosting `carveacademy` и `carve.academy` | version `b5b79755d5382a9f`, `build-info` совпадает с primary | `2e787bea` |
| Cloud Functions | 67/67, us-central1, у всех `commit_sha=9264bf5b3b0dcffef789fb943910b411fd1f8485`, `commit_dirty=false`. `protectedImages` → `protectedimages-00001-bax`, 100% трафика, runtime `carve-functions-runtime` | `9264bf5b` |
| Eventarc | 14 триггеров eur3, созданы 15.12 14:45–14:46Z (D-1), SA `carve-functions-runtime` | — |
| Scheduler | 7 ENABLED: шесть каждые 5 минут, `scheduledDeliverDomainOutbox` каждые 30 минут, `scheduledPurgeExpiredNotifications` раз в сутки | — |
| Firestore Rules | ruleset `5ab4fad0-f7a9-48ec-990d-5a8102221ab4`, содержимое совпадает с `firestore.rules` в `main` с точностью до окончаний строк | — |
| Storage Rules | ruleset `64243e45-f36c-4cce-8689-4bf676fb4a2b`, содержимое совпадает с `storage.rules` в `main` с точностью до окончаний строк | — |
| Indexes | 70 composite, все READY. В репозитории 73: три TEST-only индекса `notifications` и `activity_logs` с `testSessionId` исключены намеренно (07H-02/04B). Live без лишних индексов | — |
| Secrets | `GUEST_ACTION_TOKEN_SECRET`, версия 1 ENABLED, используется 42 Functions. Других `defineSecret` и `define*` параметров в коде нет. Значения не читались | — |
| Firestore recovery | PITR и delete protection включены, earliest version 11.12. Последний backup `5ce3da8c-71ca-4704-bf70-e02dc4500719`, snapshot 17.12 23:48Z, хранится до 31.12. Расписание с retention 14 дней | — |
| `payment_configuration/kaspi_manual` | HTTP 404 | — |

До PR #260 `main` = `origin/main` = `2d63882bdba30ccaf3d29b9f1be1350fd72338c4`, CI PASS. После merge PR #260 (CI PASS 10/10) `main` = `origin/main` = `ce343a63f146b0c1011ea31f995d4dfceda85545`. Отличие от `2d63882b` только в `docs/`. Локальный toolchain: Node 22.23.2, `firebase-tools` 15.34.1 (guard требует ровно эту версию), `.firebaserc` `prod → ski-school-8f3ca`. В `.env` для Vite `VITE_FIREBASE_PROJECT_ID` указывает на Production; значения не выводились.

## 2. Изменения между Production и целевым `main`

`9264bf5b..2d63882b`: 7 коммитов, 19 файлов. Вне `docs/` изменено 13 файлов.

| Область | Файлы | Влияние на Production |
| --- | --- | --- |
| Functions | `functions/src/security/mediaTypePolicy.ts`, `protectedImageAccess.ts`, `protectedImagesHttp.ts` | Аддитивная ветка для пути `kaspi-qr/{uid}/…` в `protectedImages`: только запись, путь совпадает с uid, активный LIVE-администратор, политика сессий и TOTP, без TEST actor. Объект неизменяемый: при повторе HTTP 409 `already-exists`, в том числе при precondition 412. Прочие пути, коды ответов и квоты прежние. `mediaTypePolicy` импортируют также `chatMediaHttp`, `chatMessagesWrite` и `optimizeImage`. Изменён только неэкспортируемый `LIVE_PUBLIC_IMAGE_PREFIX`, и его использует только `isAllowedProtectedImageType`, то есть путь `protectedImages` |
| Hosting | `src/infrastructure/firebase/protectedImageClient.ts` | Загрузка в `kaspi-qr/` идёт через `protectedImages`, а не прямой записью в Storage. Изменение `firebaseEnvironmentGuard.ts` из `2e787bea` уже выпущено |
| Release tooling | `scripts/productionRelease.mjs`, `deploymentProvenance.mjs`, `runReleaseCommand.mjs`, `package.json` (`deploy:prod:complete`) | Completion scope (#254) и разрешение хоста `carve.academy` (#257). Production-ресурсы не меняются |
| Тесты | `e2e/kaspi-manual-payment.spec.ts`, `chatMedia.emulator.test.ts`, `tests/unit/deployment*.test.ts`, `firebaseEnvironment.test.ts` | Нет |
| Rules, индексы, `firebase.json`, `packages/shared-domain` | без изменений | Нет. `KaspiQrStoragePathSchema` уже был в shared-domain |

Дерево `2d63882b` совпадает с деревом `5da87e6c`, которое принято в Staging. Документационные коммиты после него не меняют код.

## 3. Объём выпуска

| Поверхность | Нужно | Обоснование |
| --- | --- | --- |
| Cloud Functions | **YES**: функционально `protectedImages`, технически все 67 | Production guard обновляет весь fleet (§5). Все Functions получат новый `commit_sha`. Поведение меняется только у `protectedImages` |
| Hosting | **YES** (`ski-school-8f3ca`, затем clone в `carveacademy`) | Новый клиентский путь загрузки QR |
| Firestore Rules | NO | Live совпадает с репозиторием, diff пуст |
| Storage Rules | NO | Live совпадает с репозиторием, diff пуст. Исправление не требует прямого доступа клиента к Storage |
| Indexes | NO | Новых запросов нет. `indexDelta` в approval остаётся `[]` |
| Миграции | NO | Схемы и данные не меняются |
| Настройки | NO для выпуска. После выпуска отдельно B4: `kaspi_manual` (§9) | — |
| Schedulers | NO | Расписания и цели прежние. Функции schedulers пересобираются в общем fleet |
| IAM | NO | Тот же runtime/build SA, секрет и invoker. Plan с IAM delta guard отклоняет |

**Рекомендованная форма — два штатных запуска:** `functions:prod`, затем `hosting:prod`. `full:prod` технически возможен, но включает фазы `firestore` и `storage` и опубликовал бы те же Rules новым ruleset. Это лишний change surface при Rules scope NO.

## 4. Совместимость с данными и переходный период

- **Данные Production** (срез 17.12, повторно 19.12): Bookings, Enrollments и Payments по 0, `payment_requests` 0, Kaspi config отсутствует, Instructors 3, из них связан 1 (TEST). Новая ветка `protectedImages` не читает и не пишет Firestore, кроме существующих адресных проверок аккаунта и TEST actor. Миграция и backfill не нужны.
- **Сначала Functions, Hosting ещё старый:** старый клиент пишет QR напрямую в Storage. Это действие доступно только администратору, сейчас и так падает, а конфигурации нет. Аватары, чат и курсы идут прежними путями. Регрессии нет.
- **Hosting без новых Functions** (порядок нарушен или выпуск Functions сорвался): загрузка QR получит отказ старого `protectedImages`, то есть сохранится текущее состояние. Поэтому Hosting выпускается только после `DEPLOYED_AND_VERIFIED` для Functions.
- **Eventarc:** 15.12 Firebase CLI пересоздал 8 триггеров при смене identities (D-1). В Staging полный redeploy 67 Functions тем же CLI 18.12 в 20:45–20:47Z триггеры не пересоздал (create time 3–5.12). Это довод, а не гарантия: guard проверяет name/uid/transport и остановит выпуск при замене (§8).
- **Kaspi после выпуска:** `save_kaspi_configuration` создаёт документ при `expectedRevision = 0` с `enabled: false`. Включение — отдельная команда `set_kaspi_payment_enabled` после проверки схемы (§9).

## 5. Deploy Guard и выборочный деплой

**Выборочный деплой Functions в Production штатный guard не поддерживает.**

- `deploy:functions:prod` → `runReleaseCommand functions:prod` → `scripts/productionFunctions.cjs`. Дочерний процесс требует `process.argv.length === 2` и `CARVE_FUNCTION_PHASE === approval.sha`, дополнительных аргументов нет.
- `validatePlan` требует операцию для каждой из 67 Functions манифеста `productionIdentity.json`. `SKIP` допустим, только если live SHA уже равен SHA выпуска. Сейчас у всех `9264bf5b`, поэтому каждая операция — `PATCH`.
- `--function` есть только у Staging guard (`stagingFunctionsDeploy.cjs`). У `deploy:verify` `--function` только читает.
- Обходить guard (`firebase deploy --only functions:protectedImages` или Cloud Run напрямую) нельзя: это выпуск вне approval, baseline и проверок identities.

Approval задаётся вне репозитория: `CARVE_PRODUCTION_APPROVAL` (путь к JSON) и отдельно `CARVE_APPROVAL_SHA256`. TTL не больше 1 часа. Рядом должны лежать `compatibility.json`, `rollback.json`, `candidateReview.json`, `transitionOrder.json`, а для Functions ещё `iam.json`, каждый привязан к `sha`, `scope`, `phases` и `baselineHash`. Команды репозитория approval не генерируют. Локально 19.12: 262/262 тестов `tests/unit/deployment{Production,Release,Provenance,DualHosting}.test.ts` PASS.

## 6. Команды выпуска · PowerShell

Выполняются только после отдельного разрешения владельца, из чистого checkout. `<RELEASE_SHA>` — HEAD `main` на момент approval.

Подготовка checkout:

```powershell
git switch main
git -c http.sslBackend=schannel pull --ff-only
git status --short
git rev-parse HEAD
git diff --stat 2d63882bdba30ccaf3d29b9f1be1350fd72338c4 HEAD -- . ':!docs'
gh run list --branch main --limit 1 --json headSha,conclusion
```

Условия: `git status --short` пуст, diff вне `docs/` пуст, последний CI для `<RELEASE_SHA>` — `success`.

Окружение процесса (значения от владельца не логируются):

```powershell
$env:NODE_USE_SYSTEM_CA = '1'
$env:FUNCTIONS_DISCOVERY_TIMEOUT = '30'
$env:CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE = 'C:\ProgramData\Avast Software\Avast\wscert.pem'
```

Запуск 1 — Functions:

```powershell
$env:CARVE_PRODUCTION_APPROVAL = '<путь к approval.json для scope functions>'
$env:CARVE_APPROVAL_SHA256 = '<digest, полученный от владельца отдельно>'
npm run deploy:functions:prod
```

Ожидаемый итог: `DEPLOYED_AND_VERIFIED`. Затем проверка:

```powershell
npm run deploy:verify -- --environment production --functions-only
```

Запуск 2 — Hosting, только после PASS запуска 1 и smoke §7.1:

```powershell
$env:CARVE_PRODUCTION_APPROVAL = '<путь к approval.json для scope hosting>'
$env:CARVE_APPROVAL_SHA256 = '<digest, полученный от владельца отдельно>'
npm run deploy:prod
```

Ожидаемый итог: `DEPLOYED_AND_VERIFIED` и `Production Hosting Sync: PASS`. Итоговый аудит:

```powershell
npm run deploy:verify -- --environment production --functions
```

Очистка окружения:

```powershell
Remove-Item Env:CARVE_PRODUCTION_APPROVAL, Env:CARVE_APPROVAL_SHA256 -ErrorAction SilentlyContinue
```

## 7. Порядок и post-deploy smoke

Порядок: (0) merge документационных PR и CI → (1) baseline и approval Functions → (2) `deploy:functions:prod` → (3) smoke 7.1 → (4) baseline и approval Hosting → (5) `deploy:prod` → (6) smoke 7.2 → (7) отдельная процедура B4 (§9).

### 7.1 После Functions, только чтение

- `deploy:verify --functions-only`: 67/67 `<RELEASE_SHA>`, `dirty=false`, ready revision со 100% трафика.
- Eventarc: 14 триггеров, name/uid/transport равны baseline.
- Scheduler: 7 ENABLED, два последовательных цикла пятиминутных schedulers с HTTP 200.
- Cloud Logging с начала выпуска: 0 `ERROR+` и 0 HTTP 5xx по `protectedImages`, `executeCanonicalCommand`, `optimizeImage`, `bookingChatMedia`, `mutateChatMessage` и schedulers.
- `domain_outbox`: те же 2 исторические `pending`, новых нет. `payment_configuration/kaspi_manual` по-прежнему 404.

### 7.2 После Hosting

- Автоматически: `build-info.json` на `ski-school-8f3ca.web.app`, `carveacademy.web.app` и `carve.academy` = `<RELEASE_SHA>`, `environment: production`, `dirty: false`, одинаковый `buildTimestamp`.
- Владелец (`AUTHENTICATED WORKFLOW`): вход администратора на `carve.academy` с TOTP, открытие панели администратора и раздела Kaspi («Kaspi QR — приём платежей»). Ожидается сообщение о неполной конфигурации и недоступное включение. Также вход ученика и открытие кабинета, каталог курсов и инструкторов, раздел кошелька.
- Консоль браузера во время smoke: без `ERROR`. Отдельно отслеживать **OBS-02B-01** (React `removeChild`, причина не установлена). При появлении сохранить маршрут, действия, браузер, расширения, состояние автоперевода и стек.
- Загрузку аватара или медиа в чат в Production как регрессию `protectedImages` выполнять только с отдельного решения владельца: это запись данных Production.
- Логи 30 минут после Hosting: без новых `ERROR+` и 5xx по затронутым Functions.

## 8. Критерии остановки

Остановиться, ничего не повторять автоматически, Hosting не запускать, сверить live-состояние и получить новое решение владельца, если:

1. Guard вернул любой статус, кроме `DEPLOYED_AND_VERIFIED`: `PRECONDITION_FAILED`, `PLAN_REJECTED`, `BUILD_FAILED`, `DEPLOYMENT_FAILED`, `PARTIAL_DEPLOYMENT`, `VERIFICATION_FAILED`, `HOSTING_SYNC_FAILED`.
2. План содержит не `PATCH` (CREATE, DELETE, recreation), IAM delta или посторонний ресурс.
3. Замена Eventarc триггера, drift Scheduler или IAM etag.
4. Provenance любой Function или сайта не равен `<RELEASE_SHA>`, либо `dirty=true`.
5. `ERROR+` или 5xx по затронутым Functions, падение schedulers, новые dead letters outbox.
6. Не работает вход администратора или ученика, не открывается кабинет или панель.
7. OBS-02B-01 воспроизводится и блокирует сценарий. Разовое появление без потери функции фиксируется и разбирается, но выпуск не откатывает.
8. Истёк TTL approval или изменилось live-состояние между baseline и запуском.

## 9. Rollback

Rollback выполняется вне штатного release runner и требует отдельного разрешения владельца. Он возвращает код, но не отменяет данные (07H R5): загруженные QR-объекты неизменяемы и остаются, документ Kaspi остаётся и выключается штатным переключателем.

**Hosting**, если ошибка клиента. Вернуть версии из baseline:

```powershell
firebase hosting:clone 'ski-school-8f3ca:@0e3d3c2a308cdc7d' 'ski-school-8f3ca:live' --project ski-school-8f3ca
firebase hosting:clone 'carveacademy:@b5b79755d5382a9f' 'carveacademy:live' --project ski-school-8f3ca
npm run deploy:verify -- --environment production
```

После Hosting-rollback ожидается `build-info` `2e787bea`. Проверка с `HEAD` даст mismatch; это ожидаемо, сверять с `2e787bea`.

**Functions, адресно** — ошибка только в `protectedImages`:

```powershell
gcloud run services update-traffic protectedimages --project=ski-school-8f3ca --region=us-central1 --to-revisions='protectedimages-00001-bax=100'
```

**Functions, весь fleet:** ту же команду выполнить для каждого service с revision из `baseline.functions` approval. Перед этим проверить Ready старой revision. Закреплённый трафик блокирует автоматический переход на новые revisions: следующий штатный выпуск должен вернуть `--to-latest` или выпускаться новым approval. Альтернатива — штатный `deploy:functions:prod` из checkout `9264bf5b` с новым approval. Fleet-rollback в Production не репетировался (07H: `liveRollback NOT_VERIFIED`).

**Сочетание:** при откате Functions сначала откатить Hosting, чтобы новый клиент не обращался к старому `protectedImages`. Для Kaspi это безопасно в любом порядке, так как отказ равен текущему поведению.

## 10. Что осталось до запуска выпуска

| # | Действие | Кто | Статус |
| --- | --- | --- | --- |
| R1 | PR #260 и PR CA-LAUNCH-03A: CI PASS и merge | агент и владелец | PR #260 — DONE (`ce343a63`). PR 03A — CI и merge |
| R2 | Свежий baseline Production (`hosting`, `rules`, `functions`, `events`, `jobs`, `projectIamEtag`, `serviceIdentityOperations`, `indexes`) непосредственно перед запуском | владелец или агент по разрешению, только чтение | не начато |
| R3 | Evidence `compatibility`, `rollback`, `candidateReview`, `transitionOrder` (§2–§4, §9) и `iam` (Troubleshooter или owner-approved-alternative) для `<RELEASE_SHA>` | владелец | не начато |
| R4 | Approval JSON scope `functions`, все 67 `PATCH`, TTL ≤ 1 ч, digest передан отдельно | владелец | не начато |
| R5 | Approval JSON scope `hosting` после PASS Functions | владелец | не начато |
| R6 | Отдельное разрешение на Production deploy | владелец | не получено |

## 11. Процедура B4 · создание `kaspi_manual` через панель

Выполняется после R6 и PASS §7.2, отдельной задачей с отдельным разрешением. Прямые записи в Firestore и консоль не используются.

1. Владелец заранее готовит в приложении Kaspi Business статический QR получателя (PNG, JPEG или WebP, меньше 5 МБ), точное название получателя и идентификатор (до 128 символов, станет `merchantKey`). Реальные реквизиты в документацию и чат не вносятся.
2. Активный LIVE-администратор входит на `carve.academy` заново, с TOTP. Свежий вход нужен, если сессии отзывались после `adminSessionsRevokedThrough`.
3. Панель администратора → раздел Kaspi → «Настройки Kaspi QR». Заполнить «Название получателя», «Идентификатор получателя», «Срок заявки на пополнение Wallet (минуты)» (не меньше 1 минуты; в Staging 30), «Изображение QR-кода». Проверить предпросмотр. Отметить «Я проверил, что QR-код принадлежит указанному получателю платежей.» → «Сохранить настройки Kaspi QR». «Сменить получателя платежей» не отмечать.
4. Ожидаемый результат: объект `kaspi-qr/{uid}/…` создан через `protectedImages`, `executeCanonicalCommand` HTTP 200, документ создан с `revision: 1` и `enabled: false`. Сохранение оплату не включает.
5. Владелец сканирует QR из предпросмотра телефоном и убеждается, что Kaspi показывает правильного получателя. Платёж не совершать.
6. Включить «Разрешить оплату через Kaspi QR» и подтвердить договорённость с владельцем ИП. Ожидается `revision: 2`, `enabled: true`.
7. В кабинете ученика (своя учётная запись владельца) открыть пополнение кошелька и убедиться, что показан актуальный QR. Заявку не отправлять. Иначе появится `payment_request` в Production, которую придётся закрывать.
8. Проверка только чтением: `kaspi_manual` существует, `enabled`, `revision`, `qrStoragePath` начинается с `kaspi-qr/`, `payment_requests` = 0, без 5xx.
9. Стоп-условия: ошибка сохранения (сохранить код ответа `protectedImages`), QR не декодируется или ведёт не к тому получателю. Тогда выключить оплату, если она включилась, и разбирать без повторов вслепую.

Первый реальный платёж и его сверку проводить отдельно, после решений D1, D2 и D4.

## 12. Решения владельца до первых клиентов

**D1 · Email гостям.** Email-провайдер не подключён (`unconfiguredEmailDeliveryAdapter`), `email_delivery_settings` в Production пусты. Гости не получат подтверждения брони, оплаты и отмены. Obligations копятся в `pending`. Push и SMS нет.
- Вариант (а): запуск без email. Администратор связывается с гостем по телефону из заявки. Нужно регламентировать, кто и в какой срок звонит после заявки, оплаты и отмены, и как контролировать накопление `pending`.
- Вариант (б): подключить провайдера отдельной задачей (адаптер, домен отправителя, SPF/DKIM, секрет, настройки). Это затронет Functions, Settings и, вероятно, Secrets.
- Нужно решение: (а) или (б), и для (а) — ответственный и SLA обратной связи.

**D2 · Отмена и возврат.** В коде реализовано:
- индивидуальное занятие, клиент отменяет за 24 часа и более до начала: прямая отмена с полным возвратом оплаченного (`INDIVIDUAL_BOOKING_CLIENT_CANCELLATION_WINDOW_MS`);
- меньше чем за 24 часа: заявка на отмену, администратор решает и задаёт сумму возврата от 0 до оплаченного;
- после начала: клиентская отмена отклоняется;
- возврат по оплате аккаунта идёт в Wallet. По гостевой оплате без аккаунта — внешний возврат: администратор переводит деньги в Kaspi и фиксирует ссылку (`require_refund` → `record_refund`);
- курсы: правила отмены Enrollment в этом срезе не сверялись.

Нужно решение: подтвердить окно 24 часа и полный возврат; правило для поздней отмены (процент или «на усмотрение администратора»); неявка; отмена по погоде или по вине школы; срок внешнего возврата гостям; политика для курсов. Текст для клиентов должен совпадать с поведением системы. Если не совпадает — отдельная задача на изменение.

**D4 · Каталог и цены.** Не проверено в Production:
- 8 курсов, из них 4 active и 1 archived в каноническом формате, 3 старого формата скрыты. Сверить даты CourseDay, цены в KZT, вместимость, инструктора и описание;
- тарифы индивидуальных занятий и доплату за дополнительного участника. Это конфигурация (`queryLessonPricingSettingsReadModel`), а не константа UI;
- `settings/starter_credit.amountKzt = 0`: подтвердить, что стартовый бонус не нужен;
- решить судьбу трёх курсов старого формата (оставить скрытыми или удалить отдельной задачей).

Нужно решение: владелец утверждает список курсов и цен; изменения вносятся через панель администратора отдельной задачей.

D3 (выручка инструкторов за курсы считается вручную) и App Check (P2) к запуску не блокируют.

## 13. План закрытия B2 без автоматического связывания

Факт 19.12: `linkedAccountId` есть у 1 из 3 Instructors (TEST-пара). У двух LIVE-инструкторов связи нет.

1. **Решение владельца:** какие LIVE-инструкторы ведут занятия через систему с первого запуска.
2. **Аккаунт:** каждый такой инструктор сам регистрируется на `carve.academy` (email или Google). Агент не создаёт учётные записи и не регистрирует их за инструктора.
3. **Сопоставление:** владелец передаёт пары «карточка инструктора → аккаунт» по защищённому каналу. В документацию попадают только идентификаторы, без email и телефонов.
4. **Проверка до связывания, только чтение по разрешению:** аккаунт активен и это LIVE, а не TEST. У аккаунта нет другого `instructorId`, у карточки нет другого `linkedAccountId`. Иначе команда вернёт `blocked_relationship`.
5. **Связывание:** администратор вручную, по одной паре, на экране управления идентичностями в панели администратора (`CanonicalIdentityManager`) выполняет штатную команду `link_account_instructor_catalog`. Скрипты, массовые операции и прямые записи в Firestore не используются.
6. **Приёмка на пару:** инструктор входит, видит своё расписание и не видит чужого. `queryInstructorOccupancyReadModels` и выручка показывают только его данные. Повторная привязка идемпотентна и не меняет данные.
7. **Откат:** `unlink_account_instructor_catalog`. Команда блокируется при будущих обязательствах; это защитный инвариант.
8. B2 закрывается, когда хотя бы один LIVE-инструктор проходит шаг 6. Отметку посещаемости и начисление выручки проверить на первом реальном или синтетическом согласованном занятии.

## Server impact этой задачи

Functions — NO. Hosting — NO. Firestore Rules — NO. Storage Rules — NO. Indexes — NO. Migration — NO. Settings — NO. Schedulers — NO. IAM — NO. Только чтение Production и документационные PR.

Выпуск CA-LAUNCH-03B по этому плану: Functions — все 67 (функциональное изменение `protectedImages`). Hosting — YES. Rules, Indexes, Migration, Schedulers и IAM — NO. Settings — YES только в отдельной процедуре B4.
