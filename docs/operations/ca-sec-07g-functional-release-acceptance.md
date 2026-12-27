# CA-SEC-07G — функциональная приёмка staging

**CA-SEC-07G: DONE (E14) · Staging release `b55ed27f`: ACCEPTED · Production rollout: NOT AUTHORIZED**

Актуальный статус — разделы [E11](#e11--12-декабря--финальная-pre-deployment-приёмка), [E12](#e12--12-декабря--controlled-staging-deployment-241243) , [E13](#e13--12-декабря--final-regression-smoke-и-acceptance) и [E14](#e14--12-декабря--final-closure). Более ранние статусы ниже сохранены как история evidence.

Eventarc HTTP delivery подтверждена для восьми принятых ревизий. 11 декабря (E9) подтверждены Course и Lesson Attendance, оба outcome и Instructor Revenue 1 KZT. Остальные бизнес-результаты остаются открытыми. Гостевой course outbox дал INVALID_RECIPIENT, а завершённые Wallet и backend isolation checks сохранены ниже. Полное 30-минутное наблюдение после оставшихся сценариев открыто.

## Объём и baseline

Работа ограничена `ski-school-staging`. Принятые результаты CA-SEC-07F: runtime/build identities 67/67, live Deploy Guard, effective IAM, удаление Editor у Compute default, контрольная сборка, 30-минутное наблюдение и штатный HTTP outbox. Также зачтены опубликованные HTTP smoke, вход синтетического родителя, кабинет ученика, переключение Participant и пустое состояние Wallet. Это исторические результаты CA-SEC-07F. Восемь Eventarc-критериев и оставшийся прикладной smoke перенесены в CA-SEC-07G. [CA-SEC-07F](ca-sec-07f-release-acceptance.md)

## Preflight и provenance

- Старт `2026-12-09T12:14:21Z`. Начальное рабочее дерево чистое. Локальный `main`, tracking ref `origin/main` и живой GitHub ref совпали с merge SHA PR #240 `19f31a6bae4a92b02bcaf018c54cf9320cf59170`. Из него создана локальная ветка `test/ca-sec-07g-functional-acceptance`. [PR #240](https://github.com/Frik580/SkiAcademy_DB/pull/240)
- GitHub CLI подтвердил оператора `Frik580`. gcloud подтвердил действующего оператора из локальной конфигурации и default `ski-school-staging`. Адрес частного аккаунта опущен в Git. Firebase CLI с явным `--project ski-school-staging` вернул staging. Репозиторный Firebase alias `default` указывает на production. Во всех облачных диагностических запросах задан staging явно. Git использовал `schannel`, Firebase CLI использовал Node с `--use-system-ca`.
- Подтверждено чтение Cloud Functions Gen 2, Eventarc, Cloud Run, Cloud Logging, Cloud Scheduler и точечных Firestore-данных fixture. Наблюдались 67 Gen 2 Functions. Для восьми целей использованы Cloud Functions v2, Eventarc v1, Cloud Run v2 и запросы Cloud Logging.
- У всех восьми целей label Functions и обслуживающей Cloud Run revision содержит чистый SHA `e25d072a18e4db83dc70dc5a0e3be6dabf19a019`, предок текущего HEAD. Сохранился исходный Wave 3 SHA из предыдущей приёмки. Декабрьская миграция build identity пересобрала pinned source. Между этим SHA и HEAD внутри `functions/src` изменены только два теста. Более поздний merge PR #240 добавил Deploy Guard и сопутствующие изменения в репозиторий. Разница SHA сама по себе не требует выкладки. Hosting `build-info.json` отдельно вернул `891652566419358803fd49bdf649d3b5f6766ed3`, `dirty=false`, staging, сборка `2026-11-29T17:40:58.898Z`. [Контракт provenance](../deployment-provenance.md) · [Hosting provenance](https://ski-school-staging.web.app/build-info.json)

## Eventarc inventory и evidence

Eventarc расположен в `eur3`. Источник всех восьми триггеров — Firestore `(default)`, namespace `(default)`. Для outbox тип `google.cloud.firestore.document.v1.created`, для остальных — `google.cloud.firestore.document.v1.written`. Eventarc destination каждой строки — одноимённая Gen 2 Function в `us-central1`. Её Cloud Run service указан префиксом serving revision и получает 100% трафика. Runtime и Eventarc trigger identity у всех восьми — `carve-functions-runtime@ski-school-staging.iam.gserviceaccount.com`. [Exports и paths](../../functions/src/index.ts) · [Eventarc](https://console.cloud.google.com/eventarc/triggers?project=ski-school-staging) · [Cloud Run](https://console.cloud.google.com/run?project=ski-school-staging)

| Function                                 | Eventarc trigger                                | Serving revision                                   | Создана / Function update UTC, 8 декабря | Source generation  | Firestore path                      |
| ---------------------------------------- | ----------------------------------------------- | -------------------------------------------------- | ---------------------------------------- | ------------------ | ----------------------------------- |
| `syncGuestBookingConfirmationWork`       | `syncguestbookingconfirmationwork-076077`       | `syncguestbookingconfirmationwork-00039-woy`       | 10:01:04 / 10:02:18                      | `1796724033171675` | `bookings/{bookingId}`              |
| `syncGuestEnrollmentConfirmationWork`    | `syncguestenrollmentconfirmationwork-452233`    | `syncguestenrollmentconfirmationwork-00039-suj`    | 10:06:10 / 10:06:25                      | `1796724334684969` | `course_enrollments/{enrollmentId}` |
| `syncGuestPaymentConfirmationWork`       | `syncguestpaymentconfirmationwork-517334`       | `syncguestpaymentconfirmationwork-00039-diy`       | 10:06:29 / 10:06:42                      | `1796724338541252` | `payments/{paymentId}`              |
| `deliverDomainOutboxOnCreate`            | `deliverdomainoutboxoncreate-682739`            | `deliverdomainoutboxoncreate-00048-kul`            | 09:58:49 / 09:59:01                      | `1796723889760844` | `domain_outbox/{outboxId}`          |
| `syncLessonBookingAttendanceOutcomeWork` | `synclessonbookingattendanceoutcomework-276865` | `synclessonbookingattendanceoutcomework-00053-qet` | 09:59:10 / 09:59:24                      | `1796723899456382` | `bookings/{bookingId}`              |
| `syncCourseEnrollmentOutcomeWork`        | `synccourseenrollmentoutcomework-165324`        | `synccourseenrollmentoutcomework-00055-wis`        | 09:53:15 / 09:53:27                      | `1796723554365789` | `course_enrollments/{enrollmentId}` |
| `syncInstructorLessonRevenueBooking`     | `syncinstructorlessonrevenuebooking-757508`     | `syncinstructorlessonrevenuebooking-00032-kux`     | 10:06:22 / 10:06:38                      | `1796724341902306` | `bookings/{bookingId}`              |
| `syncInstructorLessonRevenuePayment`     | `syncinstructorlessonrevenuepayment-850669`     | `syncinstructorlessonrevenuepayment-00032-pev`     | 09:53:07 / 09:53:27                      | `1796723550124371` | `payments/{paymentId}`              |

**E1** — запрос на восемь точных `resource.labels.revision_name` выше с `resource.type="cloud_run_revision"` и `timestamp>="2026-12-08T09:53:07Z"`. Cloud Logging API вернул 32 записи, без следующей страницы. На каждой ревизии по четыре записи: суммарно 16 `cloudaudit.googleapis.com/system_event` и 16 `run.googleapis.com/varlog/system`. Записей HTTP requests и прикладных outcome не найдено. Исторические POST на старых ревизиях из оценки исключены. HTTP-статус, event ID и trace доставки на принятые ревизии отсутствуют. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

**E2 · Phase 2.** Повторный запрос по восьми точным ревизиям с `timestamp>"2026-12-09T12:28:35Z"` до `12:38:32.469Z` вернул 0 записей. Контрольный запрос по восьми Cloud Run service names, включая любые ревизии, до `12:39:40.222Z` также вернул 0 записей. Cloud Run подтвердил 100% трафика на восьми ревизиях из таблицы. Для каждой строки HTTP 2xx, event ID/trace/insertId, наблюдаемый business outcome, IAM в ходе доставки и retry/dedup остаются без подтверждения. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging) · [Cloud Run](https://console.cloud.google.com/run?project=ski-school-staging)

Ожидаемый бизнес-результат для всех строк ещё не наблюдался. Штатные операции ниже требуют одобренных объектов и identities. Для guest work проверяются eligibility, изменение reconciliation work и отсутствие дублей. Для revenue сверяются авторитетные Booking и Payment, сумма KZT, Instructor и ровно один вклад на Booking. [Guest work](../../functions/src/canonical/guestConfirmation/guestConfirmationWork.ts) · [Outbox](../../functions/src/canonical/auditOutbox/firestoreOutboxDeliveryStore.ts) · [Lesson work](../../functions/src/canonical/bookings/bookingAttendanceOutcomeWorkSync.ts) · [Course work](../../functions/src/canonical/courses/courseEnrollmentOutcomeWorkSync.ts) · [Revenue](../../functions/src/canonical/readModels/instructorLessonRevenueProjection.ts)

| ID    | Function                                 | Штатная операция и проверка результата                                                                                                                 | Fixture и ограничения                                                                                                              | Delivery / outcome     | Verdict |
| ----- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------- |
| EV-01 | `syncGuestBookingConfirmationWork`       | Гостевой lesson booking через продуктовый flow. Сопоставить eligible Booking с `guest_confirmation_reconciliation_work` и проверить отсутствие дублей. | Guest, слот и безопасные получатели не подтверждены. Возможны reservation и уведомления.                                           | E1/E2 / не подтверждён | BLOCKED |
| EV-02 | `syncGuestEnrollmentConfirmationWork`    | Гостевая запись на курс через продуктовый flow. Сверить Participant, enrollment и reconciliation work.                                                 | Guest и Course не подтверждены. Возможны резервирование места и уведомления.                                                       | E1/E2 / не подтверждён | BLOCKED |
| EV-03 | `syncGuestPaymentConfirmationWork`       | Штатное внутреннее подтверждение, которое изменяет Payment гостевой услуги. Сверить Payment и reconciliation work.                                     | Безопасный внутренний Payment, guest и транспорт уведомлений не подтверждены. Live providers исключены.                            | E1/E2 / не подтверждён | BLOCKED |
| EV-04 | `deliverDomainOutboxOnCreate`            | Штатная canonical command, создающая `domain_outbox`. Сверить конечный статус записи и отсутствие повторного side effect.                              | Безопасный сценарий с проверенной доставкой только синтетическим получателям не подтверждён.                                       | E1/E2 / не подтверждён | BLOCKED |
| EV-05 | `syncLessonBookingAttendanceOutcomeWork` | Штатные отметка и, где применимо, финализация Attendance по lesson Booking. Сверить факт Participant и состояние work.                                 | Согласованные Booking и Instructor отсутствуют среди найденных fixtures. Изменение Attendance может затронуть lifecycle и расчёты. | E1/E2 / не подтверждён | BLOCKED |
| EV-06 | `syncCourseEnrollmentOutcomeWork`        | Штатное изменение enrollment/attendance через course flow. Сверить work для Enrollment по правилам lifecycle.                                          | Согласованные Course, Enrollment и Instructor отсутствуют среди найденных fixtures. Возможны изменения lifecycle и расчётов.       | E1/E2 / не подтверждён | BLOCKED |
| EV-07 | `syncInstructorLessonRevenueBooking`     | Штатное изменение Booking с завершённым уроком и валидным Payment. Сверить вклад и агрегат Instructor.                                                 | Согласованные Booking, Instructor и внутренний Payment не подтверждены.                                                            | E1/E2 / не подтверждён | BLOCKED |
| EV-08 | `syncInstructorLessonRevenuePayment`     | Штатное изменение безопасного внутреннего Payment для lesson Booking. Сверить изменение вклада, отсутствие второго начисления и scope.                 | Согласованные Booking, Instructor и внутренний Payment не подтверждены. Live providers исключены.                                  | E1/E2 / не подтверждён | BLOCKED |

## Application smoke и fixtures

В Phase 1 в Firestore найден `staging_fixture_manifests/carve_academy_staging_v2`. Документ v1 вернул 404. Репозиторная схема v2 описывает `staging-parent`, внутреннего fixture-актёра `staging-admin` и трёх Participants в LIVE в физически отдельном staging. Она не создаёт Instructor, Course, CourseDay или Storage-объекты. Для внутреннего актёра штатный продуктовый сценарий приёмки не утверждён. У текущей сессии нет подтверждённого fixture-входа. Предыдущая сессия синтетического родителя была завершена. Новый Test Session не требуется. [Staging fixtures](../staging-fixtures.md)

| ID    | Сценарий            | Fixture                                              | Ожидаемый результат                                       | Наблюдение                                                                                                                                                                       | Verdict |
| ----- | ------------------- | ---------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| AP-01 | Кабинет инструктора | Выделенный LIVE Instructor                           | Вход, занятия, курсы, revenue и scoped isolation          | Backend отдельного Instructor видит свой Booking и Course, сторонний Account получает 403. UI ранее проверен под synthetic admin. Выручка ждёт завершения урока.                 | PARTIAL |
| AP-02 | Wallet с историей   | staging-parent                                       | Canonical KZT Wallet, история, Account scope              | Admin UI, Firestore и parent UI подтвердили баланс 1 KZT и один wallet_credit. Переключение Participants сохранило историю Account. Межаккаунтный scope прошёл backend-проверку. | PASS    |
| AP-03 | Progress            | LIVE Account и self Participants                     | Уровень, история, achievements и Participant scope        | Backend принял собственный Participant и отказал для чужого synthetic Participant. Заполненная история открыта.                                                                  | PARTIAL |
| AP-04 | Schedule            | Изолированные Lesson и Course Day                    | Расписание обеих ролей, read models, часовой пояс и scope | Планер и Course Day показывают 10:00–11:00, отдельный урок 12:00–13:00. Карточка курса показывает другое время (DEF-07G-02).                                                     | PARTIAL |
| AP-05 | Chat                | Изолированный Lesson Booking                         | История, сообщение, unread и изоляция                     | Отправка и история подтверждены. Родитель получил сообщение и увидел сброс unread после прочтения. Стороннему Account отказано.                                                  | PASS    |
| AP-06 | SSE                 | Изолированный Chat                                   | Event stream, UI sync, reconnect и scope                  | Сообщение появилось без перезагрузки. HTTP 200 до и после reconnect, сторонний scope HTTP 403.                                                                                   | PASS    |
| AP-07 | Media uploads       | Синтетические Participant, Chat, Course и Instructor | Upload/read и wrong-scope auth                            | Аватар, Chat attachment, Course cover и Instructor photo загружены штатно и прочитаны. Проверенные чужие операции отклонены.                                                     | PASS    |
| AP-08 | Protected images    | Публичный LIVE avatar и private Chat attachment      | Scoped proxy, public LIVE контракт и ожидаемые отказы     | LIVE GET и scoped Chat proxy GET успешны, чужому Account private GET отказан. Приватная ветка protectedImages требует TEST scope, вне согласованного LIVE smoke.                 | PARTIAL |

`AUTHENTICATED WORKFLOW: NOT VERIFIED` для открытых сценариев CA-SEC-07G. A–G и inventory Phase 2 приведены ниже.

## Phase 2 — подготовка безопасных fixtures

Разрешение владельца на создание минимального синтетического набора в staging получено. Для штатного входа в этой сессии нет подтверждённых fixture credentials или авторизованной вкладки. Облачный операторский доступ использован для чтения. Продуктовые операции ожидают подтверждения соответствующих ролей, безопасных побочных эффектов и способа сохранения или очистки.

### Уточнения владельца и проверка штатных путей

Владелец подтвердил доступные synthetic identities: `staging-admin` и `staging-parent`. Полный `staging:seed` и `staging:reset` исключены. Отдельная штатная `record_manual_wallet_funding` разрешена только для проверенного synthetic Account. Команда создаёт canonical KZT Wallet credit и MonetaryEvent, её audit plan не содержит outbox obligations. Подтверждение начального состояния и запись через админский UI ожидают входа.

Cloud Functions повторно подтвердил `commit_sha=e25d072a18e4db83dc70dc5a0e3be6dabf19a019`, `commit_dirty=false` для восьми Eventarc destinations. `queryEmailDeliverySettingsReadModel` (`queryemaildeliverysettingsreadmodel-00052-tak`) и `executeCanonicalCommand` (`executecanonicalcommand-00059-hog`) имеют чистый SHA `4ea932cc6f396756294afc073841874c98c60f02`. Проверены исходники адаптера на обоих SHA: `unconfiguredEmailDeliveryAdapter.isConfigured()` возвращает `false`. Путь guest confirmation создаёт email obligation, а outbox worker использует неподключённый адаптер. Для фактической проверки остаются штатный read model, выбранный lifecycle path и подтверждение изоляции всех получателей. Критерий доставки EV-04 требует обработки obligation с ожидаемым статусом и без внешней отправки.

Для guest Payment штатный вариант — связать guest Booking/Enrollment с Participant синтетического родителя и применить его внутренний Wallet через `pay_service_from_wallet_as_administrator`. Команда проверяет связанный активный Account и canonical Payment, а внутренний Wallet даёт основную денежную provenance. Применимость к выбранному fixture и наблюдаемый outcome остаются открытыми. Учёт наличных и банковского перевода требует факта получения денег. Для smoke этот путь исключён вместе с Kaspi QR и операциями внешнего провайдера. [ADR-0003](../adr/0003-payment-accounting-source.md) · [ADR-0007](../adr/0007-guest-identity-payment-and-confirmation.md) · [Finance commands](../../functions/src/canonical/finance/financeCommands.ts)

### CA-SEC-07G Functional Acceptance Fixtures

| Категория                                   | Подтверждённый состав и состояние                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Найденные и сохранённые reusable fixtures   | Активный manifest v2, v1 отсутствует. В manifest два Auth UID и 18 Firestore paths: по три activity logs, idempotency records, participant management records, active ownership records, Participants и users. Три Participant и три user-документа доступны точечным чтением в LIVE без Test Session. В Auth manifest указаны синтетические parent и внутренний fixture-admin. Прикладной вход ими в Phase 2 не проверен. |
| Wallet и финансовый аудит                   | Wallet fixture существует в KZT. История не найдена в E1. Текущий v2 план ожидает 21 путь, включая результаты canonical wallet funding. В облачном manifest 18 путей, нет пути MonetaryEvent и четвёртой пары activity/idempotency. Seed и reset сверяют точный состав до мутаций. Seed также меняет пароли обоих fixture Auth users.                                                                                      |
| Минимальный следующий набор                 | Переиспользовать parent и двух управляемых Participants. Подтвердить штатный synthetic admin, подготовить один Instructor с изолированными связями и один посторонний Account с Participant. Переиспользовать один Lesson Booking для attendance/revenue, один Course с минимальными Course Days и одним Enrollment, один Chat для SSE и attachment. Для медиа использовать по одному объекту на обязательный путь.        |
| Создано, изменено, очищено до первого smoke | 0 Auth identities, 0 business records, 0 media, 0 cleanup. Пустой Storage ownership v2 подтверждён. Новых финансовых audit records и временных объектов нет. Сохранены существующие fixtures и агрегаты доказательств.                                                                                                                                                                                                     |

Источник контракта владения и ограничений CLI: [Staging fixtures](../staging-fixtures.md) · [Manifest и seed guards](../../functions/src/staging/stagingFixturesCli.ts) · [Определение v2](../../functions/src/staging/stagingFixtureDefinitions.ts).

### Матрица штатных операций

| Сценарий                    | Минимальная операция и критерии                                                                                                                                                                                                                                                             | Результат Phase 2                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A · Guest lesson booking    | Создать guest Booking по доступному synthetic Instructor slot. EV-01 проверяет guest reconciliation work. EV-04 применим при создании подходящего outbox obligation. EV-05 реагирует на релевантную запись Booking. EV-07 положительно подтверждается после completion и валидного Payment. | BLOCKED · Instructor/slot и безопасный guest flow не подтверждены.                                            |
| B · Safe internal payment   | Проверить guest Payment и применение canonical Wallet в KZT. EV-03 читает guest-атрибуцию Payment, EV-08 синхронизирует revenue связанного Booking. Ручное пополнение Wallet имеет отдельный контракт и само по себе не создаёт такой Payment.                                              | PARTIAL · AP-02 пройден для admin и parent. Guest Payment, replay и межаккаунтный scope открыты.              |
| C · Lesson attendance       | Отметить фактическую Attendance по Lesson Booking, пройти штатную финализацию. Проверить EV-05 по записи Booking, Progress, feedback, homework и применимые achievements.                                                                                                                   | BLOCKED · нет пары synthetic Instructor/Booking с допустимым lifecycle.                                       |
| D · Guest course enrollment | Один открытый synthetic Course с Course Days и guest Enrollment. EV-02 проверяет guest work, EV-06 проверяет lifecycle/Attendance work от Enrollment write. Сверить расписание и Participant scope.                                                                                         | BLOCKED · Course, Course Day и безопасный guest flow не подтверждены.                                         |
| E · Instructor cabinet      | Использовать того же Instructor и записи A–D, сверить расписание, lessons, courses, revenue и изоляцию роли.                                                                                                                                                                                | PARTIAL · связанный LIVE кабинет и read models подтверждены. Изоляция отдельной Instructor role открыта.      |
| F · Chat и SSE              | Один synthetic Chat с разрешённым отношением и двумя сессиями. Проверить историю, отправку и получение, unread, UI sync, reconnect/fallback и изоляцию.                                                                                                                                     | BLOCKED · нет подтверждённой пары synthetic actors и безопасного маршрута уведомлений для Chat.               |
| G · Media                   | Добавить к F небольшое вложение. Загрузить по одному Participant avatar, Course cover и Instructor image. Проверить чтение владельцем, защищённый proxy и ожидаемый отказ в другом scope.                                                                                                   | BLOCKED · нет авторизованных актёров, изолированных Course/Instructor и подтверждённого cleanup для объектов. |

Для A–G initial state ограничен read-only inventory выше. Canonical before/after, связанные доставки, UI и scoped security checks ждут штатных операций. Для fixture-каталога нужно проверить, что synthetic Instructor и Course исключены из последующей config promotion. Допустимый cleanup согласуется до каждой новой операции. Финансовая история сохраняется. [Exports](../../functions/src/index.ts) · [Staging fixtures и promotion](../staging-fixtures.md)

## Security regression

| Check                                                                      | Result                | Evidence                                                                                                                   |
| -------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Account и Participant management, Instructor identity, LIVE/TEST isolation | BLOCKED               | Нужны утверждённые scoped identities и данные. Ранее зачтено переключение разрешённых Participants                         |
| Guest ownership proof, canonical command authorization и idempotency       | BLOCKED               | Подходящие fixtures и безопасные штатные операции не подтверждены                                                          |
| Read models, Wallet и Chat isolation                                       | BLOCKED               | Прямое административное чтение fixture Wallet не подтверждает прикладные границы                                           |
| Protected media и отсутствие privilege escalation в проверяемых flows      | BLOCKED               | Сохраняются ранее принятые публичные/неавторизованные smoke. Авторизованные и wrong-scope проверки ожидают fixtures        |
| Runtime и Eventarc identity для восьми целей                               | PASS для конфигурации | Functions, Eventarc и serving revisions согласованы. Достаточность фактических прав подтверждается после штатных сценариев |

Локальная regression-проверка Phase 2: 56/56 тестов для fixture и пяти семейств Eventarc-обработчиков, 74/74 для guest ownership, LIVE/TEST execution/read scopes, worker scope, Attendance authorization и media policy. В обоих запусках Firestore egress attempts = 0. Локальные результаты учтены отдельно от авторизованных staging проверок ниже.

## Cloud Logging и наблюдение

Диагностическое окно CA-SEC-07G — `2026-12-09T12:14:21Z`–`2026-12-09T12:28:35Z`, **14 минут 14 секунд**. В явном временном диапазоне запрос к Cloud Run, Functions, Eventarc, Pub/Sub, Scheduler, Firestore и Storage по severity ERROR+, HTTP 5xx, permission-denied, quota exceeded, retry, timeout и outbox вернул 0 совпадений, без следующей страницы. Это диагностический срез. В нём не было контролируемых событий и не проверялись их business outcomes. Негативные прикладные проверки не выполнялись. Отсутствие retry loops, зависших work records и ошибок Storage в обязательных сценариях ещё не подтверждено. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

До начала окна плановый outbox на `scheduleddeliverdomainoutbox-00049-lom` вернул HTTP 200 в `12:04:15Z` (insertId `6b1943dc000a90b808317bda`). Результат в `12:04:44Z` — `failed=0, scanned=0` (insertId `6b1943dc000a01d71ddb68d3`). Это штатная Scheduler-цепочка. EV-04 остаётся открытым. Отдельная предшествующая ошибка описана ниже.

**OBS-01 · P2 monitoring.** В окне `2026-12-09T10:00:00Z`–`12:39:40.222Z` Cloud Run показал один HTTP 504 (59.9999 с) и пять следующих HTTP 200 (5.10–29.09 с). Последний 200 в `12:34:13.531226Z`, insertId `6b194aca000debcf2a585045`, итог обработчика `6b194aca000d7f695e915564`. Между запуском нового instance и startup probe прошло около 57 с. Итог обработчика 504 записан в `10:04:16.616991Z`, примерно через 9 с после probe. Это время до итогового лога. Отдельная метрика handler execution duration не измерена. У всех шести итогов `scanned=claimed=sent=retryScheduled=deadLetter=failed=0`. В этих циклах нет признаков IAM failures, повторной отправки или связи с Runtime Identity.

Точечный read-only срез Firestore в `12:41:58Z` с пределом 100 записей на статус: 11 `pending`, 0 `leased`, 2 `dead_letter`. Проекция с пределом 50 показала 11 старых transactional email-записей с 29 октября по 1 декабря без сохранённого `nextAttemptAt` и счётчика попыток, а также два terminal in-app dead letters от 2 и 13 ноября с одной попыткой каждый. Документ `email_delivery_settings/email` вернул 404. По коду recovery исключает email, если флаг отсутствует. Эти записи предшествуют HTTP 504. После 504 повторяемость и бизнес-ущерб не наблюдались. Доказательств для отдельного дефекта по этому таймауту нет. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging) · [Outbox recovery](../../functions/src/canonical/auditOutbox/outboxDeliveryWorker.ts)

**Post-smoke observation: OPEN (BLK-03).** Диагностическое окно Phase 1 завершилось до контролируемых операций. Отсчёт после Wallet credit приведён в разделе авторизованного smoke ниже.

## Дефекты и блокеры

| ID     | Статус                     | Доказательство и условие закрытия                                                                                                                                                                                           |
| ------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OBS-01 | P2 · monitoring            | Один HTTP 504 и пять HTTP 200 после него. Срез backlog и startup приведён выше.                                                                                                                                             |
| BLK-01 | OPEN для business outcomes | E5 подтверждает HTTP delivery 8/8. Бизнес-результаты открыты. Зафиксирован отказ guest course outbox INVALID_RECIPIENT.                                                                                                     |
| BLK-02 | OPEN                       | Владелец разрешил синтетические fixtures. Staging v2 имеет 18 путей против 21 в текущем плане. Требуются безопасный доступ к scoped synthetic Accounts, штатный путь для оставшихся fixtures и подтверждённые side effects. |
| BLK-03 | OPEN                       | После последней контролируемой операции и разрешённой очистки нужно завершить 30 минут наблюдения.                                                                                                                          |

OBS-01 evidence: Cloud Run trace `2df9c3b206475b5d4fe8e6c7b517766c`, запрос `6b192799000ddd1e82e7bf71`, startup probe `6b1927970001cab3db1767d9`, Scheduler `1anohutf1vs94s`, результат обработчика `6b1927a000096a1f74d1611b`. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

## Fixture cleanup и инфраструктура

Для EV-01–EV-08 новых объектов нет. Для AP-02 сохранён отдельный финансовый audit trail, описанный в разделе авторизованного smoke. В отчёте сохранены только ссылки, безопасные идентификаторы и агрегаты запросов. Raw logs и чувствительные данные в Git не добавлены.

Production deployment/mutations, staging deployment, IAM, Service Accounts, Eventarc и Cloud Build policy mutations — **NOT EXECUTED**. Cloud Run, Firestore rules/indexes, Storage rules и расписания не изменялись. Security guards — **PRESERVED**. Real external payments и real customer notifications — **NOT EXECUTED**.

## Остаточный риск

**Cloud Build Protection — OPEN · ACCEPTED RESIDUAL RISK.** Штатный staging deployment проходит через Deploy Guard с явным Build Service Account. Оператору недоступен проектный enforcement для запусков вне Guard, поэтому такой запуск потенциально выберет Compute default. Принятие владельцем относится к инфраструктурной приёмке staging. Для Production rollout это отдельное решение. [CA-SEC-07F](ca-sec-07f-release-acceptance.md)

### Авторизованный smoke · 9 декабря

- **Admin и email read model — PASS.** Владелец вошёл в staging как `staging-admin`, canonical Account имеет LIVE scope и роль admin. В разделе «Система → Email-уведомления» штатный read model показал «НЕ НАСТРОЕН» и отключённую внешнюю отправку. Настройки не менялись. Проверенный guest lesson audit создаёт email obligation при подаче и при подтверждении. Admin linking создаёт in-app obligation для конкретного связанного Account. Outbox worker на проверенном SHA использует внутреннюю in-app запись и неподключённый email adapter. Для активного guest smoke остаются точные target fixture, синтетический GuestContact и проверка принадлежности каждого получателя.
- **Scenario B / AP-02 — PARTIAL.** Finance UI показал у `staging-parent` начальный баланс 0 KZT, Wallet revision 11, event revision 0 и пустую canonical историю. В `12:52:03.666Z` подтверждено одно внутреннее пополнение 1 KZT через `record_manual_wallet_funding`. Серверный read model и точечное чтение Firestore подтвердили 1 KZT, revision 12, event revision 1, один `wallet_credit` с `sourceKind=admin_adjustment` и `walletBalanceDelta=1`. Событие `a535f49410cf03d0f2930203226d68ffeab2c3455c5b514ac16e0296fb8c518a`, correlation `correlation_6fc3330f384c4a22a1a06656e1aa8ad7`. Cloud Run POST HTTP 200, insertId `6b194ef5000b5fcceccaaf8d`, trace `99e9312b99480dc8d7eadb0e1c86d6c9`. Это Wallet credit без Payment write или outbox obligation. Guest Payment, клиентская история, Account isolation и повтор того же command intent в staging открыты. Новое пополнение ради повторной проверки не выполнялось.
- **Scenario E / AP-01 и AP-04 — PARTIAL.** У `staging-admin` найдена связанная LIVE запись Instructor. Его штатный кабинет загрузил 8 индивидуальных занятий, один назначенный курс с двумя Course Days и KZT revenue. Изоляция роли не подтверждена учёткой с отдельной ролью Instructor. В ограниченном read-only запросе найдено 9 Booking, ни один не состоял только из Participants v2. Их принадлежность к разрешённому набору не подтверждена, поэтому существующие занятия, курс и исторические записи оставлены без изменений. Для гостевого сценария требуется отдельно проверенный слот или новый изолированный fixture с допустимым cleanup.
- **E3.** Повторный запрос восьми Cloud Run destinations с `12:39:40.222Z` до `12:55:52.171Z` вернул 0 записей. Wallet credit не меняет источники восьми триггеров. Доставка и business outcomes остаются 0/8. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

**Fixture inventory после smoke.** Переиспользованы synthetic admin, parent, Wallet и связанная LIVE Instructor запись для чтения. Создан один `MonetaryEvent` и штатный activity/idempotency audit команды, изменён Wallet state. Финансовая история и служебные audit records сохранены. Fixture manifest, Booking, Course, Chat и Storage не менялись. Очистка не выполнялась.

**Post-smoke observation после Wallet credit, начальный срез E3.** Точка отсчёта после Wallet credit — `12:52:04Z`. Полное окно для всей приёмки считается после последней контролируемой операции и разрешённой очистки. До запроса E3 прошло около 3 минут 48 секунд. E3 проверяет только восемь destinations. Итоговое 30-минутное окно приведено ниже.

### Клиентский Wallet и проверки роли · 9 декабря

- **AP-02 · PASS для баланса и истории.** В LIVE кабинете `staging-parent` баланс в навигации составил 1 ₸. «Профиль → История операций в кошельке» отобразил одну строку «Пополнение кошелька», +1 ₸. При переключении Staging Parent → Alex Staging → Mia Staging история Account сохранилась. Firestore подтвердил ровно один `monetary_events` для `walletAccountId=staging-parent` в ограниченном запросе с пределом 100. `queryAccountWalletHistory` вернула HTTP 200 на `queryaccountwallethistory-00034-lob` в `13:21:02.011456Z`, insertId `6b1955c0000672e81a3e85d8`. При одном событии пагинация не применялась. Guest Payment, staging replay и межаккаунтный Wallet scope остаются открытыми.
- **Security · PASS для route guards.** Сессия `staging-parent` не показала ссылки на Admin и Instructor. Обе штатные защищённые страницы `/admin` и `/instructor` перенаправили в `/cabinet` без отображения рабочих панелей. Прямой backend authorization другого Account, Instructor isolation и wrong-scope Media/Chat не проверялись.
- **Media · BLOCKED.** У штатного Participant avatar UI проверен upload по фиксированному Storage path и последующее обновление профиля. В данном flow не подтверждён штатный способ очистить объект при частичном сбое. Manifest v2 не владеет Storage-объектами. Загрузки не выполнялись.

### 30 минут после Wallet smoke · PASS в пределах выполненной операции

Окно `2026-12-09T12:52:04Z`–`2026-12-09T13:22:04Z`, **30 минут**. Cloud Logging проверен после конца окна. Фильтр по Run/Functions, Eventarc, Pub/Sub, Scheduler, Firestore и Storage вернул 0 совпадений по unexpected IAM/HTTP 5xx, permission errors, delivery failures и outbox retry/failure. Записей по восьми Eventarc destinations — 0. Плановый outbox вернул HTTP 200, insertId `6b1951d10009da070396020a`. Обработчик зафиксировал `scanned=claimed=sent=retryScheduled=deadLetter=failed=0`, insertId `6b1951d100097f135a9ba5c9`. Read-only срез после окна снова показал 11 pending, 0 leased и 2 dead letters. У `staging-parent` подтверждена одна денежная запись, а Wallet команда не создаёт Eventarc work. Фактические delivery, scoped Storage и состояние work для оставшихся сценариев этим окном не покрыты. **BLK-03 остаётся OPEN** для полного релизного smoke. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

## Продолжение · изолированные LIVE fixtures и backend authorization

**E4.** Перед активными операциями запрос Cloud Logging с `2026-12-09T13:22:04Z` до `13:37:15.782Z` по восьми Eventarc destinations вернул 0 записей. После provisioning и avatar smoke за `13:37:15.782Z`–`13:43:08.430Z` снова 0 записей. Account, Participant и avatar commands не изменяли Firestore sources восьми триггеров. Delivery и business outcomes остаются **0/8**. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

### Инвентарь сохранённых fixtures

| Fixture                       | Canonical IDs и назначение                                                                                                                                                                  | Ограничения                                                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staging-instructor`          | Auth UID и Account ID `staging-instructor`. Self Participant `99abd1d567c3ae5823f3907778206ad2b4ac8e1016cab98c3ea970984cd1b364`. Активный отдельный LIVE Account, роль `user`.              | В v2 отсутствовал. Instructor catalog profile, связь и слот ожидают синтетической admin-сессии. До link Account не имеет Instructor прав.                                                                                             |
| `ca-sec-07g-isolation`        | Auth UID и Account ID `ca-sec-07g-isolation`. Self Participant `5ec166b749013a962e12919e55042274dfedd58bf48025a219583f3d4b552eff`. Активный LIVE Account, роль `user`.                      | Используется для позитивных и негативных scoped проверок. Administrator role не назначалась.                                                                                                                                          |
| Аватар `ca-sec-07g-isolation` | `participant-avatars/5ec166b749013a962e12919e55042274dfedd58bf48025a219583f3d4b552eff/avatar.jpg`, generation `1796823734845987`, 645 B JPEG. Ссылка подтверждена в Participant revision 2. | Новый объект на ранее пустом пути. Допускается публичное чтение по LIVE-контракту. Для отдельной согласованной очистки сначала убрать ссылку штатной командой владельца, затем удалить только эту generation штатным Storage tooling. |

Обе Auth identities созданы по существующему verified-email fixture pattern без отправки писем. Клиент создал профиль через Firestore Rules с собственным Firebase ID token. Штатная `provision_self_participant` активировала canonical Account и создала ownership. Пароли хранятся вне Git под Windows DPAPI. Manifest v2 и его ownership paths не изменялись. Fixtures сохранены. При будущем выводе из эксплуатации использовать штатный lifecycle Account и точечный Auth disable после сверки идентичности. Данные audit и финансовая история сохраняются. Instructor, Course, слоты и Chat на этом шаге не создавались. [Fixture definitions](../../functions/src/staging/stagingFixtureDefinitions.ts) · [Staging fixture policy](../staging-fixtures.md)

### Backend isolation и media

| Проверка                                              | Фактический результат                                                                                                                                                                                                                                                                                  | Статус                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| Wallet history обычной роли                           | `queryAccountWalletHistory` под `ca-sec-07g-isolation`: HTTP 200, 0 операций. Firestore point read существующего `users/staging-parent/wallet/state`: HTTP 403 `PERMISSION_DENIED`.                                                                                                                    | PASS                               |
| Participant ownership и progress                      | `queryParticipantProgressReadModels`: собственный Participant HTTP 200, 1 item. Существующий self Participant синтетического родителя HTTP 403 `PERMISSION_DENIED`. История Attendance и achievements остаётся открытой.                                                                               | PASS для scope                     |
| Роли backend                                          | Валидный запрос `queryEmailDeliverySettingsReadModel` и `instructor_hot` в `queryLessonBookingReadModels` вернули HTTP 403 `PERMISSION_DENIED`. `account_hot` HTTP 200, 0 items. Доступ к конкретному чужому Booking ещё не проверен.                                                                  | PASS для role guards               |
| LIVE Participant avatar                               | Штатный `protectedImages` upload владельцем HTTP 201, insertId `6b195ab700031505e271c3f1`. Публичный Storage GET HTTP 200, совпали size и content type. `update_participant_profile` завершилась успешно. Попытка записи второго синтетического Account HTTP 403, insertId `6b195ab2000cc74259528f2b`. | PASS для upload/read и write guard |
| Protected images                                      | Авторизованный GET через proxy для публичного LIVE path вернул ожидаемый HTTP 403, insertId `6b195abc0002e36f95e7d01b`. Позитивный private image в согласованном LIVE scope пока не найден.                                                                                                            | PARTIAL                            |
| Chat, SSE, attachment, Course cover, Instructor image | Требуются связанный Instructor, соответствующие synthetic resources и штатный новый Chat.                                                                                                                                                                                                              | BLOCKED                            |

Прежнее наблюдение Wallet сохранено. После подготовки Account и avatar предварительное новое окно начинается с последней активной операции в `13:42Z`. Финальное окно после Instructor/Course, Eventarc и Chat ещё не началось. Ожидаемые HTTP 403 выше учтены как security denials.

## E5 · синтетические Instructor, Course, гостевые заявки и Chat

### Fixture inventory и продуктовый результат

| Entity                     | Canonical ID / состояние                                                                                                                                                                                              | Допустимое использование и cleanup                                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructor                 | `699714d5dbfbd18332b422925e1ac27fa8e35a067138bb08651c4d63b8e6b6f0`, двусторонняя связь с LIVE `staging-instructor`. Роль Account остаётся `user`. Лыжи, 1 KZT/ч.                                                      | Стандартные расписание и Booking flows. Для вывода из эксплуатации снять с витрины и использовать штатный unlink/delete после проверки активных услуг.                                              |
| Course                     | `course_e94a1461837b4abd8f0fe6cbf014c1c6`, LIVE active, 1 KZT, вместимость 2. День `course_day_e94a1461837b4abd8f0fe6cbf014c1c6_1` на 11 декабря 2026, 10:00–11:00 Asia/Almaty.                                       | Оставлен для smoke. Архивировать штатной командой только по завершении связанных проверок. В форму курса подставлено существующее синтетическое staging-изображение. Отдельный upload cover открыт. |
| Lesson Booking             | `booking_c4f5c5a35e4b412d9d07b687e7541539`, 11 декабря 12:00–13:00, отдельный свободный час штатного расписания синтетического Instructor. `guest`, связан с Alex Staging / `staging-parent`, confirmed rev 3.        | Slot не требовал изменения общих настроек. Сохранить для Attendance и revenue после наступления штатного окна.                                                                                      |
| Lesson Payment             | `a4b93782d4ea41c02a2bcf00fe3ccf40ed9997ede6e9b254edf6d4f83d29517f`, paid, retained 1 KZT, outstanding 0, payer `staging-parent`. Wallet rev 13, баланс 0 KZT.                                                         | `pay_service_from_wallet_as_administrator` через штатный UI. External settlement не использован. Сохранить денежную историю.                                                                        |
| CourseEnrollment и Payment | `enrollment_e214be1014904a25915978a33dc1a240` связан с self Participant `ca-sec-07g-isolation`, pending rev 2. Payment `abb6f5a37e4176ac3a486074226fecd6da2f8cb97a47e16cdc9642e34d1b7e39`, unpaid, outstanding 1 KZT. | Для пополнения синтетического Wallet открыта штатная повторная аутентификация. Firestore подтвердил, что Wallet ещё отсутствует. До оплаты следить за reservation expiry.                           |
| Chat                       | Тред штатно привязан к Lesson Booking. Сообщение `ca-sec-07g-lesson-smoke` от `staging-instructor`, 644 B JPEG `chat/booking_c4f5c5a35e4b412d9d07b687e7541539/ca-sec-07g-lesson.jpg`.                                 | Сохранено для повторного smoke. При согласованном выводе использовать штатные операции Chat и точечную очистку принадлежащего fixture объекта.                                                      |

GuestContact использует синтетические адреса и номер из диапазона для вымышленных номеров. Оператор не вызывал SMS, внешнюю отправку, Kaspi или банковские команды. Гостевые proof credentials сохранены под Windows DPAPI вне Git. Synthetic Instructor и Course не входят в владение v2 manifest. При любой будущей reviewed promotion исключать эти точные IDs. Promotion не выполнялась.

### Eventarc delivery и business outcomes

До provisioning в этой фазе естественных доставок не было. После двух гостевых операций, привязок и Lesson Wallet payment Cloud Logging зарегистрировал POST HTTP 204 по всем восьми ожидаемым destinations и принятым serving revisions. Срез с `13:52:00Z` по операции связи курса содержит 28 запросов. Идентификаторы ниже относятся к запросам в наблюдавшемся срезе. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

| EV    | Доставка HTTP 204 · число · пример insertId | Business outcome                                                                                                                                                                                                                                                     |
| ----- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EV-01 | 3 · `6b195da6000781ce35ac53f5`              | PARTIAL. Guest Booking прошёл pending → confirmed. Reconciliation work отсутствует, что соответствует eligibility для unpaid и уже confirmed. Отдельный funded-pending recovery не воспроизводился.                                                                  |
| EV-02 | 2 · `6b195dfd000d71d0ce6ad641`              | PARTIAL. Guest Enrollment pending и unpaid, work отсутствует согласно eligibility. Оплата курса ожидает повторной admin-аутентификации.                                                                                                                              |
| EV-03 | 5 · `6b195dfd00084d819170104e`              | PARTIAL. Lesson Payment fully funded и Booking confirmed в штатной транзакции. Отдельный reconciliation work для confirmed отсутствует. Course Payment пока unpaid.                                                                                                  |
| EV-04 | 5 · `6b195dfe000508cec82a49a4`              | **FAIL для guest course created.** Два in-app link obligations delivered с одной попыткой каждый. Guest lesson email obligations остались pending при отключённом provider. Guest course created obligation попал в dead_letter с `INVALID_RECIPIENT`, одна попытка. |
| EV-05 | 3 · `6b195da60006513efedb5d0c`              | PARTIAL. `booking_attendance_outcome_work` существует, pending, source confirmed. Фактическое посещение и финализация ожидают дату урока.                                                                                                                            |
| EV-06 | 2 · `6b195dfd000b1a4e38b081df`              | PARTIAL. Work отсутствует для unpaid pending Enrollment. Обработка подтверждённого Enrollment не проверена.                                                                                                                                                          |
| EV-07 | 3 · `6b195da600049920580ebe65`              | PARTIAL. Contribution rev Booking 3, retained 0 ожидаемо до completion. Ненулевой вклад не проверен.                                                                                                                                                                 |
| EV-08 | 5 · `6b195dfc000b7defb351400b`              | PARTIAL. Payment retained 1 KZT, revenue contribution остаётся 0 до completion. Итоговое начисление не проверено.                                                                                                                                                    |

**DEF-07G-01 · guest course in-app delivery.** `course_enrollment_created` записана на guest recipient без Account. Outbox `c486b971330ccad7769d180cee1b00453558d70d049184d0c549ca1d3d8a8b2d` завершён как `dead_letter / INVALID_RECIPIENT`. Handler log insertId `6b195d3a00013e010a758586`, одна попытка. Canonical Enrollment создан. Уведомление о последующей привязке отдельному synthetic Account доставлено. Отказ классифицирован как бизнес-дефект delivery, изменение кода не выполнялось.

**DEF-07G-02 · время в карточке каталога.** Для fixture курса карточка в admin catalogue показывает 09:00–13:00. Детали, планер и canonical Course Day согласованы на 10:00–11:00 Asia/Almaty. Не менять данные ради маскировки расхождения.

### Дополнительный application smoke

- **Instructor и Booking scope.** Непривилегированный `staging-instructor` получил HTTP 200 для `instructor_hot` с точным Booking. `ca-sec-07g-isolation` получил штатный HTTP 200 без чужого Booking для `account_hot` и HTTP 403 на прямом Firestore GET целевого Booking. Revenue до завершения 0 KZT.
- **Chat.** Под назначенным Instructor история доступна, исходно без сообщений. Под сторонней синтетической учёткой HTTP 403. Отправлено одно сообщение, затем HTTP 200 с тем же message ID. Canonical запись создана в `14:00:20.038Z`. Получение в кабинете родителя и unread state остаются открытыми.
- **SSE.** После первого клиентского timeout в 12 с подтверждены HTTP 200 `text/event-stream` с данным сообщением, HTTP 403 для сторонней учётки и повторное HTTP 200 с сообщением после reconnect. Позитивный сценарий «открытый UI получателя обновился при отправке» ещё не выполнен.
- **Protected Chat attachment.** Chunk HTTP 204, finalize HTTP 201. У Instructor чтение HTTP 200, 644 B. Сторонний Account получил HTTP 403. Участник-получатель, Course cover и Instructor image остаются открытыми.
- **Observation.** Предыдущее 30-минутное окно Wallet действительно для того этапа. Последняя подтверждённая продуктовая запись этого этапа `14:00:20.038Z`. Финальное 30-минутное окно остаётся открытым. В промежуточном фильтре по выбранным destinations не найдено HTTP 5xx или IAM failures. Бизнес-дефект outbox зафиксирован отдельно. OBS-01 остаётся P2 monitoring.

### E6 · завершение внутренней оплаты курса и catalog media

- **Course Wallet и Enrollment.** После штатной повторной аутентификации создан один `wallet_credit` +1 KZT (`795e463177b7b7c260976e8466ecf23edf1ede76629abd7c9d1722a44bbcd9a3`). Через `pay_service_from_wallet_as_administrator` выполнен один `course_charge` −1 KZT (`55c540d97c183353c6bea87f641c384875566947d0e196243f7a9aab9c1f2b46`). Canonical Wallet `ca-sec-07g-isolation` имеет баланс 0, revision 2 и event revision 2. Enrollment confirmed rev 3 в `14:04:55Z`. Payment paid, retained 1 KZT, outstanding 0, payer `ca-sec-07g-isolation`. Provider calls отсутствуют.
- **EV-02/EV-03.** После оплаты повторно подтверждён HTTP 204 на принятых ревизиях, соответственно insertIds `6b196009000734ae7b17b735` и `6b19600900066a9ee71ab538`. Reconciliation work отсутствует для уже confirmed. Восстановление отдельно возникшего funded-pending состояния не проверялось.
- **EV-06.** CourseEnrollment outcome callback HTTP 204, insertId `6b19600a000bfd2795c4912f`. В Firestore `course_enrollment_outcome_work/enrollment_e214be1014904a25915978a33dc1a240` имеет `pending` и `sourceEnrollmentRevision=3`. Due `2026-12-12T06:00:00Z` (11:00 Asia/Almaty). Фактическое Attendance и финальный outcome открыты.
- **Guest ownership proof.** В штатном `guest_single` валидный proof синтетического урока вернул HTTP 200 и одну запись. Для обоих endpoints запрос без proof вернул HTTP 400 `INVALID_ARGUMENT`. Для уже привязанного курса исходный guest proof вернул HTTP 200 с пустым списком, что соответствует проверке unlinked guest. Владелец `ca-sec-07g-isolation` получил HTTP 200 с точным Enrollment через обычный `account_hot`.
- **AP-07 · PASS.** Штатный UI загрузил и сохранил обложку `courses/course_e94a1461837b4abd8f0fe6cbf014c1c6.webp` (582 B, generation `1796825218508027`) и фото `instructors/699714d5dbfbd18332b422925e1ac27fa8e35a067138bb08651c4d63b8e6b6f0.jpg` (1698 B, generation `1796825312163055`). Firestore refs совпали, оба публичных LIVE GET вернули 200. Два backend-запроса записи от ordinary Account получили 403, insertIds `6b19610600003451e90f7af9` и `6b196109000849fce1095352`. После smoke объекты оставлены в staging. При согласованной очистке сначала снять ссылки штатными командами, затем удалить только указанные generations.
- **Cloud Logging.** Срез E5/E6 подтвердил 33 штатных Eventarc POST HTTP 204 по восьми ожидаемым destinations. Срез с `14:03:00Z` по `14:10:45Z` в наблюдавшихся Run services показал только два ожидаемых 403 проверки media write. DEF-07G-01 сохраняется. Wallet observation из предыдущего этапа остаётся зачтённым отдельно. Последняя подтверждённая продуктовая запись этого этапа — сохранение Instructor image ref в `14:08:39Z`. Финальное окно после последней операции всей приёмки ещё открыто.

### E7 · Chat получателя и наблюдение после последней записи

В кабинете `staging-parent` открыт Chat подтверждённого synthetic Booking для Alex Staging. Первое сообщение и JPEG отображены. Изображение загрузилось полностью, natural size 24×24. Штатная команда Instructor записала `ca-sec-07g-live-recipient` в `14:14:33Z`. Оно появилось в открытом диалоге без перезагрузки. Затем сообщение `ca-sec-07g-unread-recipient` поступило при закрытом диалоге. На карточке урока появился индикатор «Новые сообщения». После открытия диалога, загрузки текста и закрытия индикатор исчез. Обе команды HTTP 200, sender `staging-instructor`. К backend SSE предыдущего этапа добавлено фактическое обновление UI получателя. **AP-05 и AP-06 — PASS.**

Оба синтетических сообщения сохранены в thread. Последняя запись подтверждена Firestore в `2026-12-09T14:15:41.216625Z`. Окно E7 после записи прошло с `14:15:42Z` до `14:45:42Z`. Fixture Booking подтверждён на 11 декабря, 12:00–13:00 Asia/Almaty. Его pending work due 11 декабря в 13:00. Pending work курса due 12 декабря в 11:00. Это будущие сроки lifecycle, поэтому они ещё не считаются зависшими. После будущих Attendance/revenue операций требуется новое финальное наблюдение.

**E7 · PASS для выполненных операций.** Полное окно `2026-12-09T14:15:42Z`–`14:45:42Z` проверено после завершения и повторно 10 декабря. Cloud Logging показал 0 совпадений по unexpected IAM / HTTP 5xx / Eventarc delivery failure / outbox retry / Storage permission errors. В восьми destinations за окно новых POST нет. Плановый outbox вернул HTTP 200 в Cloud Run (insertId `6b1966ea000550be86692be3`) и Scheduler (insertId `17ukw36f1map6c`). Итог обработчика `scanned=claimed=sent=failed=retryScheduled=deadLetter=0` (insertId `6b1966ea00047c08fe582745`). В следующем пассивном срезе подтверждены ещё 16 циклов recovery с HTTP 200 на обеих поверхностях. OBS-01 остаётся P2 monitoring.

Точечная проверка 10 декабря подтвердила ровно три ожидаемых сообщения в synthetic Chat и по два MonetaryEvent у `staging-parent` и `ca-sec-07g-isolation`. В `domain_outbox` 14 `pending`, 0 `leased` и 3 `dead_letter` в bounded агрегатах. Известный `INVALID_RECIPIENT` из E5 возник до окна и по-прежнему открыт. Обе outcome work записи `pending` с 0 попыток и будущими due. Это свидетельство для текущего этапа. BLK-03 остаётся OPEN до нового окна после оставшихся активных сценариев. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ski-school-staging)

**Дополнительный Instructor scope · PASS на backend.** `queryInstructorCourseAssignmentReadModels` под `staging-instructor` вернул HTTP 200 и ровно один целевой курс. Тот же валидный запрос под `ca-sec-07g-isolation` вернул HTTP 403 `PERMISSION_DENIED`. AP-01 остаётся PARTIAL до проверки отдельного Instructor UI и итоговой Revenue. Для AP-08 проверены private LIVE Chat media и ожидаемые отказы. Позитивная приватная ветка `protectedImages` по исходникам требует разрешённого TEST scope и membership, поэтому в согласованном LIVE smoke она остаётся открытой.

Локальные проверки Chat/media: 4 test files, 21/21 PASS, 0 Firestore egress attempts.

## E8 · расследование outbox и критерии закрытия

### DEF-07G-01 · точная причина INVALID_RECIPIENT

Подтверждён несовместимый маршрут в deployed canonical pipeline. `create_course_enrollments` на SHA `4ea932cc6f396756294afc073841874c98c60f02` создаёт transactional LIVE obligation `course_enrollment_created/v1` с `channel=in_app` и, для guest flow, `recipient.kind=guest` и `recipient.id=guestSubjectId`. Canonical документ `domain_outbox/c486b971330ccad7769d180cee1b00453558d70d049184d0c549ca1d3d8a8b2d` содержит эту комбинацию. Обработчик на SHA `e25d072a18e4db83dc70dc5a0e3be6dabf19a019` для in-app требует `recipient.kind=account`. `dispatchSend` возвращает permanent `INVALID_RECIPIENT` до чтения GuestContact или записи notification. Шаблон зарегистрирован в in-app каталоге, дедуплицируемый notification doc для этой obligation отсутствует. Outbox подтвердил `dead_letter` после одной попытки, при этом Eventarc POST был принят. [Creator](../../functions/src/canonical/courses/courseEnrollmentAudit.ts) · [Dispatcher](../../functions/src/canonical/auditOutbox/outboxDeliveryWorker.ts) · [Template](../../functions/src/canonical/auditOutbox/outboxMessageCatalog.ts)

Оба canonical GuestContact существуют, имеют правильный subject и LIVE scope. Контакты совпали с заранее выбранными синтетическими адресами и номером. Привязка и оплата курса не превращают первоначального адресата в Account. После linking отдельные `guest_course_enrollment_linked` и `guest_booking_linked` используют `account / in_app`, у обоих найдены соответствующие notification docs. Guest confirmation email использует ключ `renderInputs.courseEnrollmentId` для чтения canonical контакта. Первоначальное in-app obligation несёт `renderInputs.enrollmentId`. Это различие не вызывает наблюдаемый отказ, поскольку email routing туда не вызывается. Отдельные `guest_booking_pending`, `guest_booking_confirmed` и `guest_course_enrollment_confirmed` (outbox `c77db0bc7240eb28733a69b7dbdb9ec723242ee9a7b16294e82ebc82d40eee79`) имеют `guest / email` и ожидаемо pending без попыток при отсутствующем provider. [Contact lookup](../../functions/src/canonical/auditOutbox/firestoreOutboxDeliveryStore.ts) · [Guest confirmation](../../functions/src/canonical/guestConfirmation/guestPaymentConfirmationAudit.ts)

Read-only equality query `templateId=course_enrollment_created` с пределом 18 вернул 5 сохранённых LIVE obligations. Все 3 guest/in-app дали `INVALID_RECIPIENT` (2 ноября, 13 ноября и 9 декабря), обе account/in-app доставлены. Дополнительная ограниченная проекция `recipient.kind=guest` с пределом 40 вернула 17 объектов. 14 email остались pending, единственные 3 guest/in-app — те же dead letters. Это **подтверждённый дефект маршрутизации guest flow**. Отклонение несовместимого адресата самим worker ожидаемо. Синтетические реквизиты и отключённый email provider не определяют этот результат. Данные, шаблоны, routing и исходники в расследовании не изменялись.

### Актуальный срез приёмки

**Eventarc delivery 8/8 PASS, 33 штатных POST HTTP 204 приняты и сохранены по E5/E6.** Срез относится только к полной транспортной доставке. Для следующего раунда собирать новые доказательства только по изменённым бизнес-состояниям.

| Критерий              | Состояние и оставшееся доказательство                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EV-01–EV-03           | Обычные guest flow и оба Payment подтверждены. Отсутствие reconciliation work после атомарного confirmed ожидаемо. Ветка восстановления отдельно возникшего funded-pending состояния открыта. Безопасный штатный способ создать именно это расхождение не установлен.                                                                                                                                                                                       |
| EV-04                 | FAIL, DEF-07G-01. Два link notification успешны. Требуются согласованное исправление routing гостевого create и доказательство через новый штатный flow.                                                                                                                                                                                                                                                                                                    |
| EV-05 / EV-06         | **PASS 11 декабря (E9).** Attendance `present`, Booking и Enrollment `completed` rev 4, оба work `complete` / `lifecycle_ineligible`. Исторический текст: оба outcome work созданы и были pending до дедлайнов.                                                                                                                                                                                                                                            |
| EV-07 / EV-08         | **EV-07 PASS 11 декабря (E9):** вклад 1 KZT, summary 1 KZT rev 2, `unavailableCount 0`. EV-08 для изменения Payment после completion остаётся открытым. Исторический текст: вклад Booking до завершения 0 KZT. После completion проверить 1 KZT в contribution и scoped summary. Payment-trigger delivery уже принята. Специфическое изменение Payment после completion остаётся открытым, если штатная операция не меняет Payment. Дополнительную финансовую мутацию ради проверки не создавать.                                                                                                                                       |
| AP-01 / AP-03 / AP-04 | Отдельный Instructor backend scope подтверждён. Остались UI выделенного Instructor, итоговая Revenue и история Progress по фактической Attendance. Для расписания остаётся DEF-07G-02 с расхождением карточки Course.                                                                                                                                                                                                                                       |
| AP-02 / AP-05–AP-07   | PASS. Paid isolation Wallet дополнительно вернул только `event:55c540d97c183353c6bea87f641c384875566947d0e196243f7a9aab9c1f2b46` (−1 KZT course payment) и `event:795e463177b7b7c260976e8466ecf23edf1ede76629abd7c9d1722a44bbcd9a3` (+1 KZT top-up), HTTP 200. Межаккаунтный Wallet denial и Participant isolation доказаны backend-проверками. Аватар, Chat attachment, Course cover и Instructor photo имеют подтверждённые upload/read и scoped denials. |
| AP-08                 | PARTIAL. Публичный LIVE-контракт и приватный Chat attachment подтверждены. Позитивный приватный GET отдельного `protectedImages` требует TEST membership. Никаких новых TEST Sessions в этом smoke.                                                                                                                                                                                                                                                         |
| BLK-03                | Окна Wallet и E7 зачтены. После будущих активных Attendance/revenue операций нужно новое 30-минутное окно.                                                                                                                                                                                                                                                                                                                                                  |

Новый read-only baseline Revenue. `staging-instructor` читает свой scoped summary с HTTP 200, retained 0 KZT, unavailableCount 0, revision 1. `ca-sec-07g-isolation` получил HTTP 403 на тот же summary. Эти проверки закрывают границу доступа к Revenue, итоговое начисление остаётся открытым.

### Runbook на 11 декабря 2026 · Asia/Almaty (UTC+05:00)

Работать только в `ski-school-staging`, scope LIVE, с выделенным `staging-instructor` и командным admin UI при необходимости. Сверить exact IDs E5/E6, права, текущие revisions и участников. Снимок от 10 декабря: Booking/Enrollment confirmed rev 3, обе Attendance записи отсутствуют. Обе оплаты paid, price/paid/retained 1 KZT, refunded/outstanding 0, Payment rev 3 и event rev 1. Оба Wallet имеют баланс 0 и event rev 2. Wallet rev 13 у родителя и 2 у изолированной учётки. При несовпадении состояния перечитать authority и выяснить причину перед командой.

| Когда                                        | Действие и доказательство                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **11:00 или позже (06:00 UTC)**              | После Course Day 10:00–11:00 открыть назначенный день `course_day_e94a1461837b4abd8f0fe6cbf014c1c6_1` в Instructor workspace. Подтвердить Enrollment `enrollment_e214be1014904a25915978a33dc1a240` и его self Participant. Отметить только фактически проверенный статус через `record_course_day_attendance`. При необходимости штатный Admin путь через «Операции → Детали записи → Посещаемость» с причиной и актуальной ревизией. Сверить `attendance/7bfeb67947d05edf3983a546b9baa2ded4f61f4c4ead718b010d640c293a4375`.                                                                                                                                               |
| **После Course Attendance**                  | Сверить participant-scoped count и Enrollment outcome. При одном дне и полном фактическом `present` ожидается `completed`. Если после обновления остался confirmed и UI разрешает «Разрешить исход», штатный admin `resolve_attendance_outcome` с актуальной ревизией. При missing сохранять неизвестный статус. Проверить `course_enrollment_outcome_work/<enrollmentId>` и новый callback EV-06. Автоматический срок pending записи — **12 декабря, 11:00 (06:00 UTC)**.                                                                                                                                                                                                 |
| **13:00 или позже (08:00 UTC)**              | После Lesson 12:00–13:00 открыть Booking `booking_c4f5c5a35e4b412d9d07b687e7541539` для `staging-participant-alex`, occurrence `4273e0e00cf47d7705068defac01bab3207ac525e83f885a46fa85a6cc17fc95`. Проверить frozen service party. Через Instructor UI записать фактический Attendance (`record_booking_attendance`). Штатный admin вариант «Операции → Детали урока → Посещаемость» сохраняет `finalize_booking_attendance` с ревизией и причиной. Выбрать один путь, чтобы не дублировать команду. Сверить `attendance/23751c498c0395810c3d1890f8276b88fe556f0e7bc5a748275c07485f1c6cc7`.                                                                                |
| **После Lesson Attendance**                  | Для индивидуального занятия с подтверждённым `present` ожидается `completed`. Для иного факта принимать разрешённый исход по canonical policy, missing не преобразовывать в `absent`. Текущий work due **11 декабря, 13:00**. Проверить новый callback EV-05, `booking_attendance_outcome_work/<bookingId>` и actual lifecycle. При отсутствии итогового перехода сверить свежий work и AdminIssue, подождать ближайший штатный 5-минутный цикл в пределах его фактического `dueAt`. Проверить Progress обеих Participants по фактам. Feedback, homework и achievements подтверждать только если соответствующее действие действительно состоялось или положено по policy. |
| **После terminal outcomes**                  | Для EV-07 сверить `instructor_lesson_revenue_contributions/<bookingId>` и `instructor_lesson_revenue/live/instructors/699714d5dbfbd18332b422925e1ac27fa8e35a067138bb08651c4d63b8e6b6f0`. При completed и unchanged valid Payment ожидается один вклад 1 KZT, aggregate +1 KZT, `unavailableCount=0`, ревизии соответствуют authority. Course Payment не должен увеличивать lesson revenue. Если Payment реально изменён штатной операцией, проверить новый EV-08 и итоговое начисление.                                                                                                                                                                                    |
| **Перед наблюдением**                        | Повторно прочитать оба Payments, Wallet и `monetary_events` по двум walletAccountId. Для обычного разрешения outcome без финансовых side effects ожидать те же 1 KZT retained на Payment, Wallet 0 и по два события: credit и один charge. Проверить Payment subject/ID, scope и payer, отсутствие новой дебетовой, refund и duplicate записи. Не выполнять компенсирующих записей ради smoke.                                                                                                                                                                                                                                                                             |
| **Сразу после последней фактической записи** | Зафиксировать authoritative UTC commit time и отсчитать полные 30 минут. Проверить Cloud Run, Eventarc, Pub/Sub, Scheduler, Firestore и Storage по 5xx, unexpected IAM/permission denials, retry/dead letter, зависшим work и дубликатам. По новым callback сохранить service, serving revision, HTTP status и Event ID/trace/insertId. Сверить повторно canonical состояния и контрольные суммы. Известный DEF-07G-01 и ожидаемые security denials фиксировать отдельно.                                                                                                                                                                                                  |

Instructor window продолжается до 12 декабря 11:00 для курса и 13:00 для урока. Даже при просрочке использовать штатное действие и свежую ревизию, если оно разрешено. Не менять часы, интервалы, work или lifecycle guards. [Course attendance policy](../../packages/shared-domain/src/canonical/courseEnrollmentAttendancePolicy.ts) · [Lesson attendance policy](../../packages/shared-domain/src/canonical/bookingAttendancePolicy.ts) · [Revenue projection](../../functions/src/canonical/readModels/instructorLessonRevenueProjection.ts)

## E9 · 11 декабря · Attendance, outcomes и Instructor Revenue

Старт `2026-12-11T10:02:43Z`. Git: ветка `test/ca-sec-07g-functional-acceptance`, HEAD `25105c06`, дерево чистое, без merge/rebase. Все восемь Eventarc destinations обслуживаются теми же ревизиями из таблицы выше со 100% трафика. Повторная проверка delivery 8/8 не выполнялась. `executeCanonicalCommand` — `executecanonicalcommand-00059-hog`. Hosting `build-info.json` по-прежнему `891652566419358803fd49bdf649d3b5f6766ed3` от 29 ноября. В `origin/main` слиты #241, #242 и #243 (`b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22`, 10 декабря 15:00Z). В staging они не развёрнуты.

**Baseline до операций.** Read-only срез в `10:05Z` совпал со снимком 10 декабря. Booking и Enrollment в статусе confirmed rev 3. Обе Attendance отсутствуют (404, по bookingId и enrollmentId 0). Оба Payment paid, retained 1 KZT, outstanding 0, rev 3. Оба Wallet: баланс 0 KZT, event rev 2 (rev 13 и 2). `monetary_events` по 2 на Wallet. Revenue contribution 0 KZT (`paymentRevision 0`), summary 0 KZT rev 1. Outbox в bounded срезе: 14 pending, 0 leased, 3 dead_letter. AdminIssues по Booking, Enrollment, Course и occurrence: 0.

**Автоматическая обработка урока до Attendance.** Штатный sweep `scheduledresolvelessonbookingattendanceoutcomes-00053-jic` в `08:03:01Z` вернул HTTP 200 (insertId `6b1bae3a000377f82295034a`). Итог обработчика (`6b1bae3a0003747a9c4a917a`): `outcomeDeadlineCandidates=1`, `resolved=0`, `issuesOpened=0`. Без Attendance Booking остался confirmed, статус посещения неизвестен. Work перешёл на `deadlineId=instructor_window`, `workRevision 3`, due `2026-12-12T08:00:00Z`. Это соответствует политике: missing не превращается в `absent`.

Обе операции выполнил владелец под `staging-instructor` в штатном Instructor workspace, фактический статус `present` подтверждён владельцем для synthetic fixtures. Каждая команда выполнена один раз, admin-путь не использовался.

| ID | Timestamp UTC | Fixture | Function / revision · evidence | Correlation | Expected | Actual | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CA-01 | `10:22:58.664Z` | `attendance/7bfeb679…4375`, Enrollment `enrollment_e214be1014904a25915978a33dc1a240`, Participant `5ec166b7…2eff` | `record_course_day_attendance` · `executecanonicalcommand-00059-hog` HTTP 200, insertId `6b1bcf04000bb90921bda2fc`, command `c4c333f6…bab35`, activity `416b2370…44ee` | `correlation_1ffc81c33bc24789853f7de72885ec3a` | Один `present` по Course Day, один день → Enrollment `completed` | Attendance `present` rev 1, `recordedBy` Instructor `699714d5…b6f0`. Enrollment `completed` rev 4, `attendanceSummary` 1/1 present, 0 absent | PASS |
| CA-02 | `10:23:06.745Z` | `course_enrollment_outcome_work/enrollment_e214…a240` | EV-06 `synccourseenrollmentoutcomework-00055-wis` HTTP 204, insertId `6b1bcf0b00038035fff65d43`. EV-02 `…-00039-suj` HTTP 204, `6b1bcf0d0007ca823884f2e6` | та же | Work закрывается после terminal lifecycle без ускорения | `complete`, `completedReason=lifecycle_ineligible`, workRevision 2. Срок 12 декабря 11:00 больше не нужен | PASS |
| LA-01 | `10:23:24.616Z` | `attendance/23751c49…c6c7`, Booking `booking_c4f5c5a35e4b412d9d07b687e7541539`, Participant `staging-participant-alex` | `record_booking_attendance` · `executecanonicalcommand-00059-hog` HTTP 200, insertId `6b1bcf1e0004b521fbff3b11`, command `b6498d41…fdc53`, activity `2b99a944…46eb` | `correlation_39b29b48512947d7bd9062e732a75089` | `present` для frozen service party → Booking `completed` | Attendance `present` rev 1. Booking `completed` rev 4, frozen party без изменений, UI «Завершено» | PASS |
| LA-02 | `10:23:32.219Z` | `booking_attendance_outcome_work/booking_c4f5…1539` | EV-05 `…-00053-qet` HTTP 204, `6b1bcf250006c092751aa50e`. EV-01 `…-00039-woy` HTTP 204, `6b1bcf2500093dc9f9fe7a25` | та же | Work закрыт после terminal lifecycle, без AdminIssue | `complete`, `lifecycle_ineligible`, workRevision 4, source rev 4. AdminIssues 0 | PASS |
| RV-01 | `10:23:35.476Z` | `instructor_lesson_revenue_contributions/booking_c4f5…1539` и summary Instructor `699714d5…b6f0` | EV-07 `syncinstructorlessonrevenuebooking-00032-kux` HTTP 204, `6b1bcf2700089587680eaec4` | — | Один вклад 1 KZT, aggregate +1 | Contribution retained 1, `bookingRevision 4`, `paymentRevision 3`, `unavailableCount 0`. Summary retained 1, rev 2. UI Instructor: «Выручка за проведённые занятия 1 ₸», 1 завершено | PASS |

**Идемпотентность и отсутствие дублей.** На каждый trigger пришёл ровно один POST HTTP 204 после соответствующей записи. У `staging-instructor` за 11 декабря ровно две activity logs (bounded запрос, предел 50), у обеих `outboxIds`, `monetaryEventIds` и `adminIssueIds` пусты. По commandId обеих команд в `domain_outbox` 0 записей. Bounded outbox не изменился: 14 / 0 / 3. EV-03 и EV-08 не вызывались, так как Payment не менялся. Это ожидаемо.

**Финансовая согласованность.** После операций оба Payment остались без изменений: rev 3, event rev 1, paid, retained 1, refunded/outstanding/written-off 0, payer и subject прежние. Wallet `staging-parent` rev 13 и `ca-sec-07g-isolation` rev 2 — баланс 0, event rev 2. `monetary_events` по-прежнему по 2 на Wallet (credit и один charge), новых debit/refund нет. Course Payment не увеличил lesson revenue. Учёт выручки курса в canonical contract Instructor Lesson Revenue не предусмотрен, Course Payment сохраняет retained 1 KZT. Финансовые данные вручную не изменялись.

**Progress.** `participant_progress` и `participant_progress_events` для обоих Participants отсутствуют до и после операций. По коду projection меняется только явными командами уровня/оценки, Attendance его не записывает. Оценка, рекомендации, homework и achievements не выполнялись. Instructor UI показывает Alex Staging с «1 занятий», Ур. 1. Смешения Participants нет: курс записан на `5ec166b7…`, урок на `staging-participant-alex`. Браузерная проверка истории Progress в кабинете родителя и изолированной учётки не выполнялась. **AUTHENTICATED WORKFLOW: NOT VERIFIED** для клиентского Progress.

**OBS-07G-03 · Instructor roster после completion.** После CA-01 карточка Course Day у Instructor показывает «Участников: 0, Присутствует: 0» и «Редактирование посещаемости недоступно». Причина: `isInstructorActiveRosterEnrollment` включает только `confirmed` и `pending_cancellation`. Canonical Attendance сохранена, данные корректны. Это наблюдение UX для владельца продукта, а не дефект данных. Код не изменялся.

### E9 · 30 минут после последней записи · PASS для E9

Последняя фактическая запись — revenue projection, Firestore `updateTime` `2026-12-11T10:23:35.475687Z`. Окно `10:23:36Z`–`10:53:36Z`, **30 минут**, проверено после завершения в `10:54:11Z`. Cloud Logging по всем ресурсам staging: 0 записей с severity ERROR+, HTTP ≥ 400, `PERMISSION_DENIED`, protoPayload code 7, retry/dead_letter/failed. Pub/Sub, Eventarc и Scheduler WARNING+: 0. В восьми Eventarc destinations новых POST нет, повторной обработки нет. Плановый outbox `scheduleddeliverdomainoutbox-00049-lom` HTTP 200 (insertId `6b1bd1a6000b2ecc98cbcde2`), итог `scanned=claimed=sent=retryScheduled=deadLetter=failed=0` (`6b1bd1a6000a75b80f27a284`). Холодный старт на 10:34 прошёл штатно. Lesson и Course sweeps — по 6 запусков HTTP 200 с 0 кандидатами. Последние итоги: `6b1bd60f0001a848a08a5869` и `6b1bd52000011c91e5e7afd9`. После окна повторный read-only срез подтвердил: Booking и Enrollment `completed` rev 4, summary 1 KZT rev 2, оба Payment rev 3 retained 1, оба Wallet 0 KZT, outbox 14 / 0 / 3. Дублирования revenue и outcome work нет. Ожидаемых negative-test denials в окне не было. Транзиентный HTTP 503 `/api/img` при загрузке главной страницы до операций (повтор 200) в окно не входит, повторов не обнаружено.

## E10 · 11 декабря · оставшиеся критерии и подготовка релиза

### Сводка статусов

Принятые результаты E1–E9 сохранены и повторно не проверялись: delivery 8/8, обе Attendance, оба outcome, Revenue 1 KZT, финансовая согласованность, окно `10:23:36Z`–`10:53:36Z`. Предложения ниже не являются решением. Перевод в PASS/WAIVED выполняет владелец.

| Статус | Критерии |
| --- | --- |
| **PASS** | Eventarc delivery 8/8 (33 HTTP 204). EV-05, EV-06, EV-07 по business outcome. AP-02, AP-05, AP-06, AP-07. Финансовая согласованность E9. Наблюдения: Wallet, E7 и E9 |
| **FAIL** | EV-04 / DEF-07G-01 в работающем staging. Исправление #241 слито в main, но не развёрнуто |
| **OPEN** | DEF-07G-02 (#243 слит, не развёрнут). AP-01: UI-изоляция роли Instructor. AP-03: клиентский Progress в UI. Regression smoke и финальное окно после деплоя |
| **PENDING** | Read-only проверка 12 декабря после штатных sweeps около 06:00Z и 08:00Z |
| **NOT APPLICABLE — proposed** | AP-08, позитивная private-ветка `protectedImages` в TEST: вне LIVE scope этой приёмки, новые TEST Sessions запрещены |
| **WAIVER — proposed** | EV-01–EV-03: funded-pending recovery. EV-08: изменение Payment после completion. Альтернативное доказательство — automated tests ниже |
| **Observation** | OBS-01 (P2), OBS-07G-03, OBS-07G-04 (HTTP 503) |

### UI acceptance AP-01 и AP-03

- **AP-01 · PARTIAL.** Под `staging-instructor` в E9 штатный workspace показал 1 занятие «Завершено» с посещаемостью «Присутствует», назначенный курс 2026-12-11 10:00 и «Выручка за проведённые занятия 1 ₸». Backend scope проверен ранее (403 для чужой учётки). Осталась UI-изоляция роли: штатные `/admin` и `/cabinet` под `staging-instructor`. Сессия Instructor в браузерной панели к началу E10 завершена (кнопка «Войти»). Пароли агент не вводит.
- **AP-03 · OPEN.** По контракту `participant_progress` создаётся только явными командами уровня и оценки. Attendance не пишет Progress, поэтому отсутствие документа у обоих Participants — **не дефект**. Искусственные оценки не создавались. Для PASS требуется вход владельца под `staging-parent`. Затем в кабинете проверить для Alex Staging: уровень, историю занятий с завершённым уроком 11 декабря, пустое или ожидаемое состояние achievements. При переключении на Mia Staging не должно быть данных Alex. До этого действует **AUTHENTICATED WORKFLOW: NOT VERIFIED**. Backend-запрос эту проверку не заменяет.

### Альтернативное automated evidence

Запуск 11 декабря, локально на ветке `test/ca-sec-07g-functional-acceptance` (`25105c06`), `functions/src` логически совпадает с обслуживаемым кодом (см. release scope ниже). Unit: `node scripts/runVitest.mjs --config functions/vitest.config.ts` для трёх файлов — **3/3 files, 37/37 PASS**, Firestore egress 0. Emulator: `npx firebase emulators:exec --project demo-ski-school-e2e --only auth,firestore,storage` для четырёх файлов — **4/4 files, 113/113 PASS**, egress 0.

| Критерий | Файл и тесты | Проверяемые invariants | Ограничения и что не подтверждено без live |
| --- | --- | --- | --- |
| EV-01–EV-03 funded-pending recovery | `functions/src/canonical/guestConfirmation/guestConfirmationWork.emulator.test.ts`: «queues new full funding and cancelled paid bookings; completion stays out of the due query», «keeps a funded pending subject scheduled until a factual time boundary», «recovers expired leases after a crash following command commit without duplicate financial effects», «coalesces concurrent and duplicate events without resetting completed work», «allows only one concurrent worker to claim a payment», «keeps TEST scoped financial state out of the LIVE reconciliation queue». `guestConfirmationReconciliationSweep.emulator.test.ts`: «selects and reconciles a funded guest lesson mismatch and stays idempotent», «selects and reconciles a funded guest course-enrollment mismatch», «records a funded pending guest course enrollment past reservation expiry as a lifecycle mismatch», «does not reconcile an already consistent confirmed guest Payment». Плюс unit: `guestConfirmationWork.test.ts`, `guestConfirmationReconciliationSweep.test.ts` | Funded pending ставится в очередь и восстанавливается штатной командой. Единственный claim и lease recovery. Без повторного финансового эффекта. Consistent confirmed не трогается. Bounded discovery. LIVE/TEST изоляция | Emulator, а не staging IAM/Eventarc/Scheduler. Состояние сидируется напрямую — именно этого нельзя делать в staging. Не подтверждены: реальная гонка оплаты и confirm на deployed ревизии, Scheduler-цикл reconciliation с ненулевыми кандидатами, наблюдаемость AdminIssue в UI |
| EV-08 Payment после completion | `functions/src/canonical/readModels/instructorLessonRevenue.emulator.test.ts`: «uses latest Payment revision for refund/correction even when an older event arrives later», «withholds incomplete money and recovers after Payment restoration; ignores courses», «sums unique bookings, survives concurrent duplicate hot/history events and reordered keys», «moves one contribution atomically on reassignment, status correction, and deletion», «isolates live and product_test, each session, and scope-mismatched Payments». Unit `instructorLessonRevenueProjection.test.ts` (3) | Вклад пересчитывается по последней ревизии Payment. Устаревшее событие не откатывает вклад. Один вклад на Booking. Курсы исключены. Scope-изоляция | Payment-trigger delivery на staging уже принята (EV-08, 5 × HTTP 204), а revenue после completion подтверждён (RV-01). Не подтверждены: живой refund или correction после completion и его доставка на `…-00032-pev`. Создавать финансовую мутацию ради этого запрещено |
| AP-08 private TEST `protectedImages` | `functions/src/chat/chatMedia.emulator.test.ts`: «enforces active TEST session, membership, scope and namespace for canonical Bookings». Тест проверяет `handleProtectedImages` на `test-sessions/<id>/misc/private-image.jpg`: POST 201 / GET 200 для члена сессии, 403 для GET и POST чужого актёра, отказ admin в чужом scope, отказ после `status: locked` | Позитивное чтение только при активной сессии и membership. Namespace совпадает с сессией. Блокировка сессии закрывает доступ | Не подтверждены deployed `protectedImages` (`5ddf1eea`) в TEST scope и реальный Storage bucket staging. Новые TEST Sessions запрещены |

### OBS-07G-04 · HTTP 503 при загрузке страницы

Браузер записал в консоль одну ошибку `503 (Service Unavailable)` около `10:07Z` при загрузке `/instructor`. URL ресурса в сообщении консоли отсутствует, а сетевой журнал панели после перезагрузки не сохранился. Единственный запрос `/api/img` за `09:30Z`–`10:30Z`, дошедший до Cloud Run (`optimizeimage-00054-seb`, SHA `5ddf1eea…`), вернул **HTTP 200** за 10.46 с. Запрос: `beginners.jpg`, `w=960`, insertId `6b1bcb520007a9a3d61fcfca`, trace `fa1eea6320308b134f3aab3a01977c95`. Это был холодный старт: instance в `10:07:03.73Z`, startup probe в `10:07:13.74Z`. В момент первого чтения журнала запрос ещё был в ожидании. С 4 декабря у `optimizeimage` нет записей 5xx и ERROR. Глобальный поиск 503 за `10:00Z`–`10:30Z` дал 0 записей. Журналы Hosting edge в Cloud Logging не экспортируются. **Связь 503 с `/api/img` не подтверждена, причина не установлена, повторов нет.** Отдельно отмечен `MaxListenersExceededWarning` (11 listeners на PassThrough) в том же instance, insertIds `6b1bcb520006b9811b24cf16` и `6b1bcb520006bd3778c9fe11`. Это P3-наблюдение без ошибок ответа. Конфигурация не изменялась: `maxScale=10`, min instances не заданы, timeout 60 с, concurrency 4.

### OBS-07G-03 · Instructor roster завершённого курса

После completion активный roster не включает completed enrollments: `isInstructorActiveRosterEnrollment` пропускает только `confirmed` и `pending_cancellation`. Поэтому карточка Course Day у Instructor показывает «Участников: 0, Присутствует: 0, Не отмечено: 0» и «Редактирование посещаемости недоступно». Canonical Attendance и Enrollment корректны. **Предлагаемое будущее UX-улучшение:** показывать историческую посещаемость завершённого Course Day в режиме чтения. В текущей приёмке код не изменялся. Решение принимает владелец продукта, это отдельный backlog item.

### Release scope следующего staging deployment

**Provenance.** Обслуживаемые SHA — коммиты PR-веток до squash-merge, они не являются предками `main`. Формулировка Preflight «предок текущего HEAD» уточняется: предком является **логически эквивалентный** squash-merge. В Functions сейчас 41 на `4ea932cc`, 21 на `e25d072a` и 5 на `5ddf1eea`, все `dirty=false`. Сравнение runtime-исходников (`functions/src`, `packages/shared-domain/src` без тестов, `functions/package*.json`) с `19f31a6b`:

- `e25d072a` — без различий;
- `4ea932cc` — только `...stagingHttpCanaryRuntime` в `index.ts`;
- `5ddf1eea` — `chatMessagesStream.ts` и runtime options в `index.ts`. Эти 5 Functions (`protectedImages`, `queryLessonPricingSettingsReadModel`, `bookingChatMedia`, `revokeOwnAdministratorSessions`, `optimizeImage`) вне scope #241–#243.

Актуальный `origin/main` — `b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22`. Rules, indexes, `functions/package*.json` и rewrites Hosting с `19f31a6b` не менялись.

- **Functions — YES, 9.** Изменённые runtime-модули #241/#242: `bookingCancellationAudit`, `bookingCancellationCommands`, `guestBookingAudit`, `guestBookingCommands`, `courseEnrollmentAudit`, `courseEnrollmentLifecycleAudit`, `courseEnrollmentLifecycleCommands`. Транзитивно от экспортов `functions/src/index.ts` их достигают: `executeCanonicalCommand`, `executeGuestCanonicalCommand`, `queryKaspiPayments`, `queryLessonBookingReadModels`, `queryCourseEnrollmentReadModels`, `scheduledExpireGuestLessonReservations`, `scheduledExpireGuestCourseReservations`, `scheduledResolveLessonBookingAttendanceOutcomes`, `scheduledResolveCourseEnrollmentOutcomes`. Восемь Eventarc destinations не затронуты.
- **Hosting — YES.** Текущий `891652566…` → `b55ed27f`. Фронтенд-дельта ограничена #243: четыре файла `src/features/admin/components/courses/*`, `src/lib/i18n/contentTranslation.ts` и `courseDates.ts`. `firebase.json` и `package.json` изменились только добавлением predeploy guard.
- **Firestore Rules / Indexes / Storage Rules — NO. Migration — NO.** Три исторических guest/in-app dead letters остаются историей, backfill не планируется. **Settings — NO. Schedulers — NO** (расписание не меняется, перевыкладывается код четырёх scheduled Functions).

**Deploy Guard.** Запуск из отдельного чистого checkout `origin/main` (`b55ed27f`), не из этой ветки: она без #241–#243 и с незакоммиченными отчётами, а `CARVE_RELEASE=1` блокирует dirty tree. Functions: по одной на запуск, `node --use-system-ca scripts/stagingFunctionsDeploy.cjs --function <Id>` для каждой из 9. Guard проверяет identities всего fleet, итоговый план должен содержать ровно одну Function, удаление и пересоздание заблокированы. После каждой: `npm run deploy:verify -- --environment staging --functions-only --function <Id>`. Hosting: `npm run deploy:staging` (build staging и deploy hosting), затем `npm run deploy:verify -- --environment staging`. Порядок: Functions, затем Hosting. Hosting #243 от backend не зависит.

**Rollback (уточнён в E11, см. «Rollback plan»).** До деплоя записать текущие serving revisions 9 Functions и текущую Hosting release/version ID staging. Functions: повторный guarded deploy тех же 9 Function IDs из чистого checkout `19f31a6b`, логически эквивалентного текущему. Аварийный перевод трафика Cloud Run на прежнюю ревизию — изменение конфигурации, только по отдельному разрешению и с последующим guarded redeploy. Hosting: штатный rollback на записанную предыдущую версию в Firebase Hosting (console или `hosting:clone` предыдущей версии в `live`) по отдельному разрешению. Повторная проверка `deploy:verify`.

### Regression smoke plan после деплоя

1. **Provenance:** 9 Functions с `commit_sha=b55ed27f…`, `dirty=false`. Новые serving revisions на 100% трафика, identities `carve-functions-build` и `carve-functions-runtime`. Остальные 58 и 8 Eventarc ревизий без изменений. Hosting `build-info.json` = `b55ed27f…`, `dirty=false`.
2. **DEF-07G-02:** в admin catalogue карточка `course_e94a1461837b4abd8f0fe6cbf014c1c6` показывает 10:00–11:00 Asia/Almaty, совпадая с Course Day и планером.
3. **DEF-07G-01 (#241):** новая guest-запись на будущий курс не создаёт `course_enrollment_created` с `recipient.kind=guest`. Ожидается 0 таких obligations и 0 новых dead letter. После внутренней оплаты — `guest_course_enrollment_confirmed` / `guest` / `email`, pending без attempts при отключённом provider. Внешняя отправка не выполняется. **Предусловие:** Course Day fixture уже прошёл, поэтому нужен будущий синтетический Course Day или Course. Это создание fixture и отдельное решение владельца.
4. **#242 course transfer recipient:** покрыт автоматическими тестами `courseEnrollmentLifecycleCommands.test.ts` и `adminGuestCourseEnrollmentLinkCommands.test.ts`. Live-проверка требует второго синтетического курса для transfer — по решению владельца.
5. **Отсутствие регрессий:** штатные sweeps (lesson, course, guest expiry) с HTTP 200 и 0 ошибок. Fixtures E9 остаются `completed` rev 4, Revenue 1 KZT, финансы без изменений.
6. **Eventarc:** операции шага 3 должны дать HTTP 204 на `syncGuestEnrollmentConfirmationWork`, `syncCourseEnrollmentOutcomeWork`, `syncGuestPaymentConfirmationWork`, `syncInstructorLessonRevenuePayment` и `deliverDomainOutboxOnCreate` (если создаётся obligation) на неизменённых ревизиях. Записать insertId и trace.
7. **Финальное наблюдение:** 30 минут от серверного времени последней записи smoke. Критерии те же, что в E9, плюс отсутствие 5xx и ошибок Cloud Build/deploy на 9 новых ревизиях.

### Проверки 12 декабря · read-only

После `06:05Z` (11:05 Алматы) и после `08:05Z` (13:05 Алматы) прочитать точечно, sweeps вручную не запускать:

- `bookings/booking_c4f5c5a35e4b412d9d07b687e7541539` — `completed` rev 4;
- `course_enrollments/enrollment_e214be1014904a25915978a33dc1a240` — `completed` rev 4;
- оба outcome work — `complete`, workRevision 4 и 2;
- AdminIssues по `subjectRef.bookingId`, `subjectRef.enrollmentId` и occurrence — 0;
- contribution и summary — 1 KZT, rev 2;
- оба Payment — rev 3, retained 1;
- оба Wallet — 0 KZT, event rev 2;
- `monetary_events` — по 2 на Wallet;
- итоги `scheduledresolve*` — `resolved=0`, `issuesOpened=0`, `processed=0`.

## E11 · 12 декабря · финальная pre-deployment приёмка

Старт `2026-12-12T10:55Z`. Ветка `test/ca-sec-07g-functional-acceptance`, HEAD `25105c06`. `origin/main` = `b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22`. Все облачные действия E11 только read-only в `ski-school-staging`. Не выполнялись: deployment, IAM, финансовые операции, Test Sessions, seed/reset, ручные sweeps и изменения кода.

### Решения владельца по критериям

| Критерий | Решение владельца 12 декабря | Evidence и ограничения |
| --- | --- | --- |
| EV-01–EV-03 · funded-pending recovery | **WAIVER ACCEPTED · AUTOMATED EVIDENCE ACCEPTED** | Тесты и результаты из таблицы E10 «Альтернативное automated evidence»: unit 3 files 37/37 PASS, emulator 4 files 113/113 PASS, Firestore egress 0, коммит `25105c06`. Live-доставка и обычные guest flows EV-01–EV-03 подтверждены в E5/E6/E9. Live не подтверждены: гонка оплаты и confirm на deployed ревизии, цикл reconciliation с ненулевыми кандидатами, AdminIssue в UI. **Не LIVE SMOKE PASS.** |
| EV-08 · изменение Payment после completion | **WAIVER ACCEPTED · AUTOMATED EVIDENCE ACCEPTED** | Те же запуски E10: `instructorLessonRevenue.emulator.test.ts` (5 тестов) и `instructorLessonRevenueProjection.test.ts` (3 теста). В live подтверждены Payment-trigger delivery 5 × HTTP 204 и вклад после completion (RV-01). Refund/correction после completion на `syncinstructorlessonrevenuepayment-00032-pev` в live не выполнялись. **Не LIVE SMOKE PASS.** |
| AP-08 · позитивная private TEST-ветка `protectedImages` | **NOT APPLICABLE TO LIVE ACCEPTANCE** | LIVE-контракт, private Chat attachment и scoped denials — PASS (E5/E7). TEST-ветка покрыта `chatMedia.emulator.test.ts` и в staging не проверялась. Новые TEST Sessions не создавались. |

Security coverage не ослаблена: перечисленные исключения не меняют guards, rules и тесты.

### Классификация статусов

| Класс | Критерии |
| --- | --- |
| **LIVE PASS** | Eventarc configuration 8/8 и delivery 8/8 (33 HTTP 204). EV-05, EV-06, EV-07 по business outcome (CA-01, CA-02, LA-01, LA-02, RV-01). AP-02, AP-05, AP-06, AP-07. Финансовая согласованность E9. Окна наблюдения Wallet, E7, E9. Контроль 12 декабря (ниже). Route guards родителя, backend role и scope checks |
| **AUTOMATED EVIDENCE ACCEPTED** | EV-01–EV-03 funded-pending recovery. EV-08 Payment после completion |
| **WAIVER ACCEPTED** | Те же EV-01–EV-03 и EV-08, только в части перечисленных live-ограничений |
| **NOT APPLICABLE** | AP-08: private TEST-ветка `protectedImages` |
| **AWAITING DEPLOY** | EV-04 / DEF-07G-01 (#241), course transfer recipient (#242), DEF-07G-02 (#243). Regression smoke и финальное 30-минутное окно после deployment |
| **LIVE PASS · UI 12 декабря** | AP-01: Instructor UI и role isolation. AP-03: клиентский Progress. Подробности ниже |
| **OPEN OBSERVATIONS** | OBS-01 (P2 monitoring), OBS-07G-04 (HTTP 503), OBS-07G-05 (`MaxListenersExceededWarning`, P3), OBS-07G-06 (UI-метка роли при загрузке, P3), OBS-07G-03 (UX backlog) |

### AP-03 · клиентский Progress · LIVE PASS

Владелец вошёл под `staging-parent` около `11:10Z`. Проверка в штатном кабинете, только чтение: оценки, Progress records и другие записи не создавались.

| Проверка | Наблюдение | Результат |
| --- | --- | --- |
| Уровень Alex Staging | «Главная» и «Обучение → Развитие»: Level 1 «Начинающий», 0 XP, «До следующего уровня осталось 80 XP». Все 15 упражнений «Нет оценки», кольца навыков 0% | PASS. Соответствует контракту: `participant_progress` создаётся только явной оценкой уровня, без неё документ отсутствует (E9) |
| История урока 11 декабря | «Мои занятия → Прошедшие» для Alex: «CA-SEC-07G Staging Instructor», «Лыжи · 1 час», Alex Staging, 2026-12-11 12:00, «1 ₸ · Оплачено», статус «Завершено». В деталях: «Пока нет рекомендаций по этому занятию», доступен «Оставить отзыв» | PASS |
| Фактическая посещаемость | Клиентская карточка и детали показывают lifecycle «Завершено». Отдельной метки Attendance в клиентских компонентах занятий нет: в `src/features/student-cabinet` Attendance упоминается только в комментарии `studentHistory.ts`. Canonical `present` подтверждён в E9 | PASS по контракту. Явная метка посещаемости интерфейсом ученика не предусмотрена |
| Переключение Alex / Mia | `aria-pressed` подтверждает активного участника. У Mia: Level 1, 0 XP, в «Прошедших» — «У вас пока нет запланированных тренировок», без Alex и даты 2026-12-11 | PASS |
| Смешивание данных | Урок и данные Alex не видны у Mia и Staging Parent. Заголовки разделов подписаны выбранным участником | PASS |
| Несанкционированный доступ | Прямой `/admin` под `staging-parent` перенаправил в `/cabinet` без админских панелей. Ранее PASS: `/instructor` → `/cabinet` (9 декабря), backend-отказ для чужого Participant | PASS |

После полной перезагрузки страницы активным участником снова становится Staging Parent. Это поведение выбора по умолчанию, данные не смешиваются.

### AP-01 · Instructor UI и role isolation · LIVE PASS

Владелец вошёл под `staging-instructor` (Account role `user`, связан с Instructor `699714d5…b6f0`). Проверка только на чтение, Attendance и уровни не менялись.

**Role access contract по коду.** `RouteGate`: для `/admin` требуется `userProfile.role === 'admin'`, иначе redirect на fallback `/`. `/instructor` требует `isInstructorWorkspaceUser`, иначе ведёт на `/cabinet`. `/cabinet` открыт любому авторизованному пользователю. Navbar показывает Instructor workspace user «Кабинет ученика» и «Панель инструктора». [RouteGate](../../src/features/shell/RouteGate.tsx) · [Routes](../../src/app/routes/AppRoutes.tsx) · [Navbar](../../src/app/components/Navbar.tsx)

| Проверка | Наблюдение | Результат |
| --- | --- | --- |
| Instructor workspace `/instructor` | «Лыжный инструктор». Всего занятий 1, завершено 1, неявка 0. «Выручка за проведённые занятия 1 ₸». Назначенный курс 2026-12-11 10:00–11:00 Asia/Almaty. Урок 2026-12-11 12:00 «Завершено», Alex Staging, «Посещаемость: Присутствует». «Ученики и их уровни (1)»: Alex Staging, 1 занятие, Ур. 1 | PASS. Revenue и Attendance совпадают с authority E9 и контролем 12 декабря |
| `/admin` | Админские панели не отрисованы, маркеров «Операции», «Финансы», «Система», «Email-уведомления», «Пользователи» нет. Итоговый маршрут `/instructor` через fallback `/` | PASS. Account role не `admin`, доступ запрещён |
| `/cabinet` | Собственный клиентский кабинет Account: «Добрый день, CA-SEC-07G», Level 1, 0 XP. Переключателя участников нет, данных Alex, Mia, Staging Parent и `ca-sec-07g-isolation` нет | PASS. Доступ предусмотрен контрактом для любого авторизованного Account и ограничен собственными данными |
| Навигация | Пункты «Кабинет ученика» и «Панель инструктора», ссылок на Admin нет | PASS |
| Административные данные | Ранее backend: `queryEmailDeliverySettingsReadModel` HTTP 403 для обычной роли, чужой scope HTTP 403 (E5/E7) | PASS |

**OBS-07G-06 · P3 UI.** При полной загрузке `/instructor` подпись роли около секунды показывала «Инструктор по сноуборду». После загрузки профиля она сменилась на корректную «Лыжный инструктор». Данные не затронуты, это кратковременное значение по умолчанию. Код не изменялся.

### Контроль 12 декабря · read-only · PASS

Проверено в `10:55Z`–`11:06Z`, после обоих штатных сроков 06:00Z (11:00 Алматы) и 08:00Z (13:00 Алматы). Sweeps вручную не запускались.

| Проверка | Результат |
| --- | --- |
| Booking `booking_c4f5…1539` | `lifecycle.status=completed`, revision 4, `updateTime 2026-12-11T10:23:26.245983Z` |
| Enrollment `enrollment_e214…a240` | `completed`, revision 4, `updateTime 2026-12-11T10:23:00.704975Z`, `attendanceSummary.projectionRevision 1` |
| Outcome work | Lesson `complete` / `lifecycle_ineligible`, workRevision 4, source rev 4. Course `complete` / `lifecycle_ineligible`, workRevision 2. Последние записи 11 декабря |
| AdminIssue | 0 по `subjectRef.bookingId` и 0 по `subjectRef.enrollmentId` |
| Instructor Revenue | Contribution retained 1, bookingRevision 4, paymentRevision 3, `unavailableCount 0`. Summary retained 1 KZT, revision 2. Без изменений с `10:23:35.475687Z` 11 декабря |
| Payment | Оба paid, revision 3, eventRevision 1, price/paid/settled/retained 1 KZT, refunded/outstanding/written-off 0. Последние записи 9 декабря |
| Wallet | `staging-parent`: 0 KZT, rev 13, event rev 2. `ca-sec-07g-isolation`: 0 KZT, rev 2, event rev 2. Без изменений с 9 декабря |
| Monetary Events | По 2 на каждый Wallet, все от 9 декабря. Новых и дубликатов нет |
| Sweeps | С `2026-12-11T10:53:36Z` по `2026-12-12T10:50Z`: course 288 и lesson 287 запусков. Все счётчики, кроме `pages=1`, равны 0. В том числе `resolved`, `issuesOpened`, `processed`, `candidateDocsRead`. Около 06:00Z: insertIds `6b1ce399000034eab8647bc7` (lesson) и `6b1ce3d30007705639c6d2f8` (course). Около 08:00Z: `6b1cffbd000a12caff6d5551` и `6b1cfff9000c0353bfe7326d`. HTTP 200 у всех 54 запросов в окне `05:55Z`–`08:10Z` |
| Повторная обработка | 0 POST на восемь Eventarc destinations с конца окна E9 до `10:55Z` |
| Ошибки | 0 записей с severity ERROR+ или HTTP ≥ 500 и 0 `PERMISSION_DENIED` по проекту за тот же период |

Повторная обработка завершённых объектов отсутствует. **Контроль 12 декабря — LIVE PASS.**

### Уточнённый deployment scope

**Live inventory (read-only).** 67 Gen 2 Functions, все `dirty=false`: 41 на `4ea932cc`, 21 на `e25d072a`, 5 на `5ddf1eea`. Hosting live release `1795974109165000`, version `81536d057fa724b4` (FINALIZED, 90 files) от 29 ноября 17:41:49Z. `build-info.json`: `891652566419358803fd49bdf649d3b5f6766ed3`, `dirty=false`.

**Полный runtime diff до `b55ed27f`.** Учтены `functions/src` и `packages/shared-domain/src` без тестов, `functions/package*.json`, `functions/tsconfig.json`, `packages/shared-domain/package.json`.

| Из обслуживаемого SHA | Различия runtime-кода |
| --- | --- |
| `e25d072a` | 7 модулей #241/#242: `bookingCancellationAudit`, `bookingCancellationCommands`, `guestBookingAudit`, `guestBookingCommands`, `courseEnrollmentAudit`, `courseEnrollmentLifecycleAudit`, `courseEnrollmentLifecycleCommands`. `index.ts` без различий |
| `4ea932cc` | Те же 7 модулей. В `index.ts` добавлен `...stagingHttpCanaryRuntime` в опции Eventarc, scheduled и `clientSignal` Functions. Сами Functions на `4ea932cc` — callables, у них `CANONICAL_CALLABLE_OPTIONS` уже содержит этот spread |
| `5ddf1eea` | Те же 7 модулей, `chatMessagesStream.ts` и runtime options в `index.ts`. Пять Functions на этом SHA не входят в scope |
| `19f31a6b` (HEAD-база) | Только те же 7 модулей |

`shared-domain`, зависимости и `stagingHttpCanaryRuntime.ts` идентичны во всех четырёх SHA. Secrets: у `GUEST_ACTION_TOKEN_SECRET` единственная версия 1 (enabled), которая и закреплена в ревизиях. Functions `.env.*` отсутствуют.

**Достаточность 9 Functions — подтверждена.** Обратный обход runtime import-графа на дереве `b55ed27f` от 7 изменённых модулей до экспортов `index.ts` дал ровно 9 Functions плана E10. Type-only imports стираются при компиляции, поэтому в граф не входят. При ошибочном учёте type-only imports через `import type { CommandHandlerMap }` в `financeCorrectionCommands.ts` в список попали бы ещё `syncGuest*ConfirmationWork` (3) и `scheduledReconcileGuestConfirmationMismatches`. Runtime-зависимости у них нет, поэтому перевыкладка не требуется. Каждый контейнер загружает весь `lib/index.js`, но изменённый код исполняют только handlers этих 9 Functions.

| Function | Сейчас: SHA · serving revision · image digest | Runtime options (live = source `b55ed27f`) |
| --- | --- | --- |
| `executeCanonicalCommand` | `4ea932cc` · `executecanonicalcommand-00059-hog` · `sha256:3edf896a6b74…` | 256Mi, CPU 1, timeout 60 s, max 20, concurrency 80, `GUEST_ACTION_TOKEN_SECRET:1` |
| `executeGuestCanonicalCommand` | `4ea932cc` · `executeguestcanonicalcommand-00061-wis` · `sha256:dcc3acf53235…` | как выше |
| `queryKaspiPayments` | `4ea932cc` · `querykaspipayments-00027-luh` · `sha256:67c15764ecee…` | как выше |
| `queryLessonBookingReadModels` | `4ea932cc` · `querylessonbookingreadmodels-00058-sox` · `sha256:debf6a8ee8a6…` | как выше |
| `queryCourseEnrollmentReadModels` | `4ea932cc` · `querycourseenrollmentreadmodels-00056-vak` · `sha256:5ad21a2d1efb…` | как выше |
| `scheduledExpireGuestLessonReservations` | `e25d072a` · `…-00053-zuj` · `sha256:9ea99337d5d8…` | 256Mi, `gcf_gen1` (0.1666 CPU), timeout 60 s, max 1, concurrency 1, без secrets. Scheduler every 5 minutes UTC |
| `scheduledExpireGuestCourseReservations` | `e25d072a` · `…-00053-fit` · `sha256:6a9059345035…` | как выше |
| `scheduledResolveLessonBookingAttendanceOutcomes` | `e25d072a` · `…-00053-jic` · `sha256:38d77b197074…` | как выше |
| `scheduledResolveCourseEnrollmentOutcomes` | `e25d072a` · `…-00053-how` · `sha256:8ae264b9dd7e…` | как выше |

У всех 9 runtime `carve-functions-runtime`, 100% трафика на serving revision, ingress ALLOW_ALL. Опции в source `b55ed27f` совпадают с live. Изменятся label `commit_sha`, build, image и номер ревизии. Cloud Scheduler jobs четырёх scheduled Functions будут переприменены с тем же расписанием.

**Остальные 58 Functions обновлять не нужно.** У них нет runtime-различий в достижимом коде. Отличия `index.ts` на `4ea932cc`/`5ddf1eea` касаются только spread `serviceAccount`, а effective runtime уже `carve-functions-runtime` (CA-SEC-07F 67/67). `chatMessagesStream` вне #241–#243.

**Deploy Guard и partial deployment.** `scripts/stagingFunctionsDeploy.cjs --function <Id>` принимает ровно один Function ID и запускает `firebase deploy --project ski-school-staging --only functions:<Id>`. Guard проверяет полноту live inventory и build/runtime identity каждой затронутой Function. План должен содержать ровно выбранную Function, иначе отказ `Firebase plan exceeds the selected Function`. Delete и delete-and-recreate блокируются, CREATE существующей Function запрещён. Predeploy `check:staging-functions-deploy` отклоняет запуск без guarded env. `npm run deploy:functions:staging` без `--function` выкладывает весь codebase и в этом релизе не используется. Для 9 Functions — 9 последовательных guarded запусков, после каждого `deploy:verify --functions-only --function <Id>`.

**Hosting-only mechanism.** `npm run deploy:staging` → `runReleaseCommand.mjs hosting:staging` → `npm run build:staging && firebase deploy --project staging --only hosting` с `CARVE_RELEASE=1`. После этого выполняется verification только Hosting (`--environment staging`, без Functions mode). `firebase.json` не содержит predeploy для Hosting. Functions predeploy, Firestore/Storage rules и indexes при `--only hosting` не выполняются и не выкладываются. Rewrite `/api/img` ссылается на существующую `optimizeImage` (`5ddf1eea`) и не меняет её. **Незапланированного обновления Functions, Rules или других компонентов `npm run deploy:staging` не запускает.** Дельта Hosting `891652566 → b55ed27f`: шесть frontend-файлов #243, а также по строке в `firebase.json` (functions predeploy guard) и `package.json`. Предусловия: чистый checkout `b55ed27f` и gitignored `.env.staging`, скопированный в этот checkout. `CARVE_RELEASE=1` отклоняет dirty tree, а ignored-файл чистоту дерева не нарушает.

**Server impact (план).** Functions — 9 перечисленных выше. Hosting — YES. Firestore Rules, Indexes, Storage Rules — NO. Migration — NO. Settings — NO. Schedulers — расписание без изменений, переприменяются 4 jobs (`firebase-schedule-scheduledExpireGuestLessonReservations`, `…ExpireGuestCourseReservations`, `…ResolveLessonBookingAttendanceOutcomes`, `…ResolveCourseEnrollmentOutcomes`, все `us-central1`).

### Rollback plan

Уточняет rollback E10. Перед deployment повторно зафиксировать таблицу выше (revision, image digest, runtime options, labels) и Hosting version.

1. **Functions, точное восстановление.** Для каждой выложенной Function перевести 100% трафика Cloud Run service на записанную прежнюю ревизию (`gcloud run services update-traffic <service> --to-revisions=<revision>=100 --region us-central1 --project ski-school-staging`). Ревизия неизменяема: тот же image digest, env, secret version 1, service account и лимиты. Это изменение конфигурации Cloud Run, выполняется только по отдельному разрешению. Cloud Functions продолжит показывать новую ревизию и `commit_sha=b55ed27f`, поэтому `deploy:verify` вернёт расхождение provenance. Состояние временное, его закрывает шаг 2.
2. **Functions, устойчивое восстановление.** Guarded redeploy тех же Function IDs из чистого checkout. Для 5 callables прежний источник `4ea932cc`, для 4 scheduled — `e25d072a`. Runtime-код обоих совпадает с `19f31a6b`. Runtime options из source совпадают с live (таблица выше). **Это логически эквивалентное, но не побайтовое восстановление:** меняются build, image digest, номер ревизии и label `commit_sha`. Redeploy из `19f31a6b` не считать точным восстановлением без сверки опций после выкладки. Каждая Function восстанавливается своим `--function`.
3. **Hosting.** `firebase hosting:clone ski-school-staging:@81536d057fa724b4 ski-school-staging:live --project ski-school-staging` или Rollback в Firebase console на version `81536d057fa724b4`. Это точное восстановление файлов и конфигурации Hosting. Затем `deploy:verify -- --environment staging`, ожидается `build-info.json` с `891652566…`.
4. **Данные.** Миграции и backfill нет. Записи, созданные новым кодом до rollback, остаются каноническими и не удаляются.

Каждый шаг выполняется только по отдельному разрешению владельца.

### Regression fixtures · предложение, не создавались

Email provider staging в состоянии «НЕ НАСТРОЕН» (E1–E9, `email_delivery_settings/email` 404). Перед стартом это повторно подтверждается read-only. Guest email obligations остаются pending без внешней отправки. Реальные платежи и провайдеры исключены.

| Шаг | Проверка | Fixtures | Штатные команды | Деньги и cleanup |
| --- | --- | --- | --- | --- |
| R0 · #243 | Admin course card `course_e94a1461837b4abd8f0fe6cbf014c1c6` показывает 10:00–11:00 Asia/Almaty, как Course Day и планер | Переиспользовать существующий курс, read-only в UI | — | Нет |
| R1 · #241 lesson link | Новый guest lesson Booking. После self-service link родителем obligation `guest_booking_linked` имеет `account / in_app` с recipient `staging-parent` и статус delivered | 1 guest Booking на будущий свободный слот synthetic Instructor `699714d5…`. Переиспользовать synthetic GuestContact E5 и Participant Alex | `create_guest_booking_request` через `executeGuestCanonicalCommand`, затем `link_guest_booking_to_account` от `staging-parent` | Без оплаты. Неоплаченная pending reservation истекает штатным `scheduledExpireGuestLessonReservations`, что заодно проверяет его новую ревизию |
| R2 · #241 course create | Guest `create_course_enrollments` не создаёт `course_enrollment_created` с `recipient.kind=guest`. Ожидается 0 таких obligations и 0 новых dead letter | Новый Course B: 1 будущий Course Day, capacity 2, 1 KZT, тот же synthetic Instructor | `provision_canonical_course`, `create_course_day`, при необходимости `add_course_roster_instructor`. Guest `create_course_enrollments`, затем `link_guest_course_enrollment_to_account` от `ca-sec-07g-isolation` | На этом шаге без оплаты |
| R3 · #242 transfer | `transfer_course_enrollment` от `staging-admin` создаёт `course_enrollment_transferred` с recipient — управляющий Account (`ca-sec-07g-isolation`), а не admin | Course C с 1 будущим Course Day. Transfer требует confirmed Enrollment и оба курса до старта. Существующий курс e94a не подходит: старт 11 декабря прошёл | `provision_canonical_course`, `create_course_day`, `record_manual_wallet_funding` (+1 KZT synthetic), `pay_service_from_wallet_as_administrator`, `transfer_course_enrollment` | Одна внутренняя пара credit/charge 1 KZT на synthetic Wallet, без провайдеров. Финансовая история сохраняется. После smoke Course B/C архивируются `archive_course` по отдельному согласованию |

Минимальный новый состав: 1 guest Booking и 2 Course с 1 Course Day каждый, 1 guest Enrollment. При оплате добавляются 1 Wallet credit и 1 charge по 1 KZT. Если владелец не разрешает финансовую пару, R3 закрывается automated evidence: `courseEnrollmentLifecycleCommands.test.ts` и `adminGuestCourseEnrollmentLinkCommands.test.ts`. Все IDs нового набора исключаются из config promotion. Ни один fixture не создан.

### Operational observations

- **OBS-07G-04 · HTTP 503 — OPEN.** Причина не установлена. Связь с `/api/img` не подтверждена, повторов в доступных журналах нет. С конца окна E9 до `2026-12-12T10:55Z` по проекту 0 записей HTTP ≥ 500. Конфигурация не изменялась.
- **OBS-07G-05 · `MaxListenersExceededWarning` — P3.** `optimizeimage-00054-seb`, insertIds `6b1bcb520006b9811b24cf16` и `6b1bcb520006bd3778c9fe11`. Без ошибок ответа. В рамках CA-SEC-07G не исправляется.
- **OBS-07G-03 · историческая посещаемость завершённого Course Day — future UX improvement.** Отдельный backlog item. Код не изменялся.
- **OBS-07G-06 · P3 UI.** Подпись роли Instructor при загрузке (см. AP-01). Код не изменялся.
- **OBS-01 · P2 monitoring** — без изменений.

## E12 · 12 декабря · controlled staging deployment #241–#243

Разрешение владельца 12 декабря: deployment только в `ski-school-staging`, release SHA `b55ed27f`. Production rollout и IAM mutations — NOT AUTHORIZED. Принятый baseline E9–E11 повторно не проверялся, кроме перечисленных ниже read-only сверок.

### Preflight

- Ветка приёмки `test/ca-sec-07g-functional-acceptance`, дерево чистое. На месте коммиты отчётов `73296840` и `2af7a2a9` (AP-01/AP-03). `origin/main` = `b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22`. Merge и rebase ветки приёмки не выполнялись.
- Deployment выполнен из отдельного detached `git worktree` на `b55ed27f`. Зависимости установлены через `npm ci` (корень и `functions`). Gitignored `.env.staging` скопирован без вывода значений. `git status --porcelain` перед каждым запуском и после всех операций пуст. Firebase CLI 15.34.1 совпадает с `CLI_VERSION` guard. Guard unit tests 9/9 PASS. Тестовая сборка Functions дала `commitSha b55ed27f…`, `dirty=false`.
- **Baseline `11:3xZ` (до первой мутации), drift — нет.** 67/67 Functions ACTIVE, `nodejs22`. Runtime `carve-functions-runtime` 67/67, build `carve-functions-build` 67/67. SHA 41 × `4ea932cc`, 21 × `e25d072a`, 5 × `5ddf1eea`, все `dirty=false`. У каждого service 100% трафика на serving revision, совпадающую с latest ready. Image digests записаны для всех 67. Восемь Eventarc destinations на принятых ревизиях, trigger identity `carve-functions-runtime`. Hosting `81536d057fa724b4`. Ревизии и SHA совпали со снимком E11. Для post-check сохранены: IAM staging (etag `BwZiJJvx3is=`, 29 bindings) и production (etag `BwZbS4OkajI=`), Firestore/Storage rules releases, composite indexes (staging 73, production 69), 7 Cloud Scheduler jobs.

### Functions deployment · 9/9 PASS

Механизм: `node --use-system-ca scripts/stagingFunctionsDeploy.cjs --function <Id>`, последовательно, по одной Function. После каждой: guard «Staging identities verified: 1 deployments; 0 unchanged configurations», `npm run deploy:verify -- --environment staging --functions-only --function <Id>` (MATCH `b55ed27f`, `dirty=false`). Затем сверка: state, label SHA, новая ревизия, 100% трафика, runtime/build identity, runtime options против baseline, `nodejs22`. Каждая следующая Function запускалась только после PASS предыдущей.

| # | Function | Прежняя ревизия · SHA | Новая ревизия · digest | Function update UTC | Verification |
| --- | --- | --- | --- | --- | --- |
| 1 | `executeCanonicalCommand` | `executecanonicalcommand-00059-hog` · `4ea932cc` | `executecanonicalcommand-00060-mop` · `sha256:b85a04a724e1…` | `11:52:54Z` | PASS |
| 2 | `executeGuestCanonicalCommand` | `executeguestcanonicalcommand-00061-wis` · `4ea932cc` | `executeguestcanonicalcommand-00062-jel` · `sha256:c0a5fa234c4a…` | `11:56:46Z` | PASS |
| 3 | `queryKaspiPayments` | `querykaspipayments-00027-luh` · `4ea932cc` | `querykaspipayments-00028-yaj` · `sha256:12f05f9877d1…` | `11:59:34Z` | PASS |
| 4 | `queryLessonBookingReadModels` | `querylessonbookingreadmodels-00058-sox` · `4ea932cc` | `querylessonbookingreadmodels-00059-xoc` · `sha256:37d81f01ed0f…` | `12:02:30Z` | PASS |
| 5 | `queryCourseEnrollmentReadModels` | `querycourseenrollmentreadmodels-00056-vak` · `4ea932cc` | `querycourseenrollmentreadmodels-00057-paf` · `sha256:c4b06196cf3e…` | `12:05:36Z` | PASS |
| 6 | `scheduledExpireGuestLessonReservations` | `…-00053-zuj` · `e25d072a` | `scheduledexpireguestlessonreservations-00054-pej` · `sha256:1abc530aeb31…` | `12:08:33Z` | PASS |
| 7 | `scheduledExpireGuestCourseReservations` | `…-00053-fit` · `e25d072a` | `scheduledexpireguestcoursereservations-00054-kug` · `sha256:7aafede07509…` | `12:11:38Z` | PASS |
| 8 | `scheduledResolveLessonBookingAttendanceOutcomes` | `…-00053-jic` · `e25d072a` | `scheduledresolvelessonbookingattendanceoutcomes-00054-yah` · `sha256:4fe8bf609080…` | `12:14:31Z` | PASS |
| 9 | `scheduledResolveCourseEnrollmentOutcomes` | `…-00053-how` · `e25d072a` | `scheduledresolvecourseenrollmentoutcomes-00054-vej` · `sha256:0ef146b13d49…` | `12:17:38Z` | PASS |

Прежние image digests для rollback приведены в таблице E11. Runtime options не изменились: callables 256Mi / CPU 1 / 60 s / max 20 / concurrency 80 / `GUEST_ACTION_TOKEN_SECRET:1`; scheduled 256Mi / 0.1666 CPU / 60 s / max 1 / concurrency 1.

**Сетевой инцидент до первой мутации.** Первые два запуска `executeCanonicalCommand` (`11:41Z`, `11:43Z`) завершились ошибкой запроса Firebase CLI к Google API: на рабочей станции не работает IPv6. Сбой произошёл до применения плана. Ревизия осталась `-00059-hog`, `updateTime` 8 декабря не изменился. Повтор выполнен тем же guarded механизмом с `NODE_OPTIONS=--dns-result-order=ipv4first`. Guard не обходился, план не менялся.

### Hosting deployment · PASS

Scope перед запуском перепроверен: `hosting:staging` = `npm run build:staging && firebase deploy --project staging --only hosting`. В `firebase.json` нет predeploy и target для Hosting. Лог содержит только `deploying hosting`. Запуск из того же чистого checkout в `12:18:38Z`–`12:19:52Z`, rc 0.

- Release `1797077989087000` (`12:19:49Z`), version `222464ba454053b5` FINALIZED. Прежняя version `81536d057fa724b4` сохранена для rollback.
- `build-info.json`: `b55ed27ffc4ffe8a0fb0f03a0648deb6400a6b22`, staging, `dirty=false`, build `12:19:08.154Z`. Встроенный `deploy:verify`: Hosting MATCH.
- Entry `index-BLZV8aRV.js` и `index-OjSdtGDp.css`: HTTP 200, `text/javascript` / `text/css`. `/cabinet` HTTP 200 `text/html`.
- Браузер под сохранённой сессией `staging-instructor` на новой сборке: авторизация сохранена, workspace показывает «Лыжный инструктор», 1 завершено, «Посещаемость: Присутствует», Revenue 1 ₸. 33 assets HTTP 200 без MIME и console errors.

**OBS-07G-07 · P3 config — DONE / PRODUCTION_VERIFIED 27.12.2026.** На момент этого выпуска (12 декабря) `no-cache` в `firebase.json` применялся только к `/index.html`. Для `/` и SPA-маршрутов (`/instructor`, `/admin`) Hosting отдавал `Cache-Control: max-age=3600`. Открытая до deployment вкладка продолжила работу на прежнем `index-DlxBUhus.js` из кеша браузера. Этот URL на новой версии отдаёт `text/html` через SPA rewrite. Клиент с HTML старше deployment до часа может получить ошибку загрузки lazy chunk, пока не перезагрузит страницу. Конфигурация заголовков в том релизе не менялась.

**27.12.2026 — исправлено в [PR 289](https://github.com/Frik580/SkiAcademy_DB/pull/289), коммит `89c823cc21cfe57bb8e149b8d6410af64f583531`, выпущено на Staging и Production.**

- **Правила.** `no-cache, no-store, must-revalidate` получают `/`, `/index.html`, `/cabinet`, `/cabinet/**`, `/admin`, `/instructor`, `/email-verified` — все production-маршруты `AppRoutes.tsx`. Годовой immutable-кеш `/assets/**`, запрет для `/build-info.json`, `/api/img`, заголовки безопасности, `/__/*` и rewrites не изменены.
- **Почему `regex`, а не `source`.** Superstatic (Hosting-эмулятор) пропускает URL и `source` через `glob-slash`, то есть через `path.normalize`. На Windows оба получают обратные слэши, в glob это экранирование, и правило с `source` молча не совпадает. Поэтому на Windows не действовали `/index.html`, `/build-info.json` и `/assets/**`; на Linux и в реальном Hosting `source` работает. Все правила `Cache-Control` переведены на `regex` с `[\\/]`, как уже сделано для заголовков безопасности. Новые правила headers в `firebase.json` писать так же.
- **Порядок.** По [документации Firebase](https://firebase.google.com/docs/hosting/full-config) headers сопоставляются с исходным URL до rewrites. Правила `Cache-Control` не пересекаются, поэтому порядок между ними не важен.
- **Локальные проверки (Windows).** Обязательные unit-тесты 80/80, остальные тесты, читающие `firebase.json`, 221/221, `npm run test:hosting-security` 2/2, Firestore egress 0, `tsc` PASS. Регрессионный unit-тест прогоняет матчер Superstatic с путями posix и win32 и на прежней конфигурации падает. Замечание независимого ревью (`staticMedia.test.tsx` искал правило по `source`) устранено. CI на `89c823cc` — [PASS](https://github.com/Frik580/SkiAcademy_DB/actions/runs/52124288660).

| Приёмка 27.12.2026 | Staging | Production |
| --- | --- | --- |
| `build-info.json` | `89c823cc`, `dirty=false`, сборка `14:41:31.714Z` | `89c823cc`, `dirty=false`, сборка `14:56:39.221Z`, одинаково на `ski-school-8f3ca.web.app`, `carveacademy.web.app` и `carve.academy` |
| `deploy:verify`, только Hosting | MATCH | MATCH на обоих сайтах, `Production Hosting Sync: PASS` |
| Семь HTML-маршрутов и `/build-info.json` | 200, `no-cache, no-store, must-revalidate` | то же на всех трёх адресах |
| `/assets/media/about-dd5122440b-640.webp` | 200, `public, max-age=31536000, immutable` | то же на всех трёх адресах |
| Заголовки безопасности | сохранены | сохранены |

- **Кто проверял Production.** Владелец через curl в 20:05 по Алматы (`15:05Z`), затем повторно read-only в `15:06Z` на всех трёх адресах.
- **Область выпуска Production — только Hosting.** Журнал `20261227T145354Z-89c823cc`: старт `14:54:58Z`, итог `DEPLOYED_AND_VERIFIED` в `15:04:17Z`, наблюдение 5 минут PASS, новых ошибок 0. Hosting versions: `ski-school-8f3ca` `9b2e46073c1beaa9` → `a5de7753cffe4c81`, `carveacademy` `fef66fc656e0e8c6` → `32be14c354608b56`. До выпуска оба сайта были на `65990627`. Functions, Rules, индексы, Scheduler и IAM не менялись.
- **Первая попытка** (`20261227T144852Z-89c823cc`) остановлена до выпуска: проверка CI «Functions emulator suite» ещё выполнялась и завершилась успешно в `14:49:53Z`. Ничего не выпускалось.

Остаточные риски не устранялись, изменения — только по отдельному согласованию:

- Отсутствующий файл в `/assets/**` по-прежнему возвращает HTML с HTTP 200 и годовым immutable-кешем через SPA fallback. Подтверждено на Production.
- Неизвестные URL (например, `/courses`) получают HTML с `max-age=3600`, как раньше. Действующих маршрутов среди них нет: клиент перенаправляет на `/`.
- HTML, закешированный до выпуска, может использоваться до истечения прежнего срока, то есть до часа.
- Уже открытые вкладки не обновляются автоматически.

### Post-deployment verification · PASS

| Проверка | Результат |
| --- | --- |
| Functions fleet | 67/67 ACTIVE. Изменились ровно 9 целевых Functions, остальные 58 без изменений (SHA, ревизия, digest, трафик, identity, options, trigger, `updateTime`). Итог по SHA: 9 × `b55ed27f`, 36 × `4ea932cc`, 17 × `e25d072a`, 5 × `5ddf1eea` |
| Eventarc | Восемь destinations на принятых ревизиях `-00039-woy`, `-00039-suj`, `-00039-diy`, `-00048-kul`, `-00053-qet`, `-00055-wis`, `-00032-kux`, `-00032-pev`, 100% трафика |
| Identity | Runtime `carve-functions-runtime` 67/67, build `carve-functions-build` 67/67 |
| IAM | Staging и production: policy bindings и etag без изменений. Firebase CLI выводил «generating the service identity» для Pub/Sub и Eventarc. Policy после этого не изменилась |
| Rules и Indexes | Firestore и Storage rules releases без изменений. Composite indexes 73/69 и field overrides совпадают с baseline |
| Scheduler | 7 jobs: расписание, timezone, state, target, OIDC identity, retry и deadline совпадают по hash. Новые ревизии 4 scheduled Functions уже ответили HTTP 200 |
| Production | Functions (55), Hosting `11beb5df338530da`, IAM, rules, scheduler и indexes без изменений |
| Ошибки | С `11:50Z` по проекту 0 записей с severity ERROR+ и HTTP ≥ 500 |

**Fixtures CA-SEC-07G после deployment, read-only — PASS.** Booking и Enrollment `completed` rev 4, `updateTime` 11 декабря. Lesson work `complete` rev 4, course work `complete` rev 2. Contribution и summary 1 KZT, summary rev 2. Оба Payment paid rev 3, retained 1. Оба Wallet 0 KZT (rev 13 / 2, event rev 2). MonetaryEvent по 2 на Wallet, все от 9 декабря. AdminIssue 0. Новые ревизии не изменили завершённые объекты.

### Regression smoke

**R0 · #243 admin course card — LIVE PASS · DEF-07G-02 закрыт.** Владелец вошёл под `staging-admin` около `12:40Z`. Admin UI загружен на новой сборке (`index-BLZV8aRV.js`): «Продукт → Управление базой курсов → Каталог курсов → Активные». Карточка `course_e94a1461837b4abd8f0fe6cbf014c1c6` отрисована как «CA-SEC-07G Staging Ski Course», «11 Декабря 2026 · 10:00–11:00 · CA-SEC-07G Staging Instructor», «1 ₸ · 1/2», «Активный». Это совпадает с ожидаемым значением, Course Day и планером. До deployment отображалось 09:00–13:00. Расписание и данные курса не изменялись. Остальные три активные карточки (групповые курсы с диапазонами дат) отрисованы без ошибок.

**R1–R2 · готовность подтверждена, fixtures не создавались.** Новый код guest routing обслуживается ревизиями `executeGuestCanonicalCommand-00062-jel` и `executeCanonicalCommand-00060-mop`. Expiry sweep для неоплаченной guest reservation в R1 обслуживает `-00054-pej`. `email_delivery_settings/email` по-прежнему 404, внешняя email-отправка не настроена. Состав и команды R1/R2 — по плану E11.

**R3 · #242 — automated evidence, ожидает согласования владельца.** Запуск на release checkout `b55ed27f` в `12:2xZ`:

- Unit: `node scripts/runVitest.mjs --config functions/vitest.config.ts` для `courseEnrollmentLifecycleCommands.test.ts`, `adminGuestCourseEnrollmentLinkCommands.test.ts`, `courseEnrollmentCommands.test.ts`, `bookingCancellationCommands.test.ts`, `guestBookingCommands.test.ts`, `outboxDeliveryWorker.test.ts` — **6/6 files, 192/192 PASS**, Firestore egress 0.
- Исправленный маршрут #242 покрыт явными кейсами. В `courseEnrollmentLifecycleCommands.test.ts`, describe «course enrollment lifecycle notification recipient ownership», 5/5:
  - «routes an administrator transfer to the managing account, not the administrator actor»;
  - «routes an administrator transfer of a dependent to the parent_guardian account»;
  - «routes an administrator transfer to the current manager when it differs from the payer»;
  - «keeps parent_guardian client cancellation addressed to the authorized managing account»;
  - «rejects an administrator acting through the client cancellation command».

  В `adminGuestCourseEnrollmentLinkCommands.test.ts`, describe «guest course enrollment transfer notification recipients», 2/2:
  - «does not address an unlinked guest transfer to the administrator or an aggregate id»;
  - «addresses a linked guest dependent transfer to the current managing account».
- Emulator: `firebase emulators:exec --project demo-ski-school-e2e --only auth,firestore` для `courseEnrollmentLifecycleCommands.emulator.test.ts` — **1/1 file, 23/23 PASS**, egress 0. В transaction test добавлена проверка, что `domain_outbox` `course_enrollment_transferred` имеет `recipient {kind: account, id: <managing account>}` и `channel in_app`.
- Ограничения: Firestore emulator, а не staging IAM, Eventarc и worker. Живая доставка `course_enrollment_transferred` на deployed ревизии не наблюдалась. **R3 не закрыт до решения владельца.**

### Rollback readiness

Rollback не требуется и не выполнялся. Точные идентификаторы: прежние ревизии и digests 9 Functions (таблица E11 и колонка «Прежняя ревизия» выше), прежняя Hosting version `81536d057fa724b4`. Процедура — раздел E11 «Rollback plan», только по отдельному разрешению.

## E13 · 12 декабря · final regression smoke и acceptance

Решения владельца 12 декабря. Приняты: deployment `b55ed27f` DEPLOYED_AND_VERIFIED, Functions 9/9, identities 67/67, Hosting `222464ba454053b5`, R0 LIVE PASS, DEF-07G-02 CLOSED. Разрешено только в staging: одна guest Booking без оплаты (R1), один Course B с одним будущим Course Day и одна guest Enrollment (R2). Для R3 разрешено закрытие через WAIVER + AUTOMATED EVIDENCE без Course C и финансовых операций. Повторный deployment, IAM, финансовые мутации, TEST Sessions, seed/reset, ручные правки Firestore и внешние email не выполнялись.

Все новые объекты созданы штатным UI через canonical callables на развёрнутых ревизиях. Синтетические данные: имена «CA-SEC-07G Regression …», телефон `+12025550107` из вымышленного диапазона 555, адреса `ca-sec-07g-regression-lesson@carveacademy.local` и `ca-sec-07g-regression-course@carveacademy.local`. Email provider в staging не настроен, поэтому email obligations остаются pending без внешней отправки. Данные реальных клиентов не использовались.

### R2 · guest Course Enrollment routing (#241) · LIVE PASS

| Шаг | Fixture | Actor · команда | Commit UTC · correlation | Ожидание | Факт и evidence | Ревизия | Итог |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R2.1 Course B | `course_cded2c0a078e47c8b6dd20ead2520269` «CA-SEC-07G Regression Course B», 1 KZT, capacity 2, roster synthetic Instructor `699714d5…` | `staging-admin` · `apply_canonical_course_provisioning_manifest` (admin UI «Продукт → Добавить курс»), command `4b48b0bf…` | `12:48:52.313Z` · `correlation_07c68b171a354c25abe1d6f534b9730d` | Course и один будущий Course Day | Course rev 1 `active`, LIVE, `startAt` 27.12 05:00Z. Course Day `courses/…/days/course_day_cded2c0a078e47c8b6dd20ead2520269_1` создан тем же commit, Asia/Almaty, 10:00–11:00. В audit: outbox 0, MonetaryEvent 0, AdminIssue 0. Публичный каталог и admin UI показали «27 Декабря 2026 · 10:00–11:00» | `executecanonicalcommand-00060-mop` | PASS |
| R2.2 guest Enrollment | `enrollment_eaa7b66bde4d4f748ed3d0b65c833f34`, guest subject `ac490c98…`, Participant `94dd4dd6…`, Payment `bc69e67f…` | Guest (signed out) · `create_course_enrollments` из публичного каталога, command `bee95d52…`, source `guest_callable` | `13:02:30.932Z` · `correlation_727db145c0884c808c6230a2b5e9a6e6` | Enrollment `pending` и неоплаченный Payment. Нет `course_enrollment_created/v1` с guest/in_app recipient и нет новых dead letter | Enrollment rev 1 `pending`, reservation до 13.12 `13:02:23Z` (TTL 24 ч). Course rev 2, свободных мест 1/2. Payment rev 1 `unpaid`, price 1, outstanding 1, `eventRevision 0`. GuestContact `course_enrollment_enrollment_eaa7…` LIVE. **Audit `outboxIds: []`**: obligations не созданы вовсе. MonetaryEvent 0, AdminIssue 0. Eventarc 204: `syncguestenrollmentconfirmationwork-00039-suj`, `synccourseenrollmentoutcomework-00055-wis`, client signals | `executeguestcanonicalcommand-00062-jel` | PASS |

**DEF-07G-01 — CLOSED (LIVE).** На прежнем SHA `4ea932cc` этот flow создавал `course_enrollment_created/v1` с `recipient.kind=guest` и `channel=in_app`, что приводило к `dead_letter / INVALID_RECIPIENT` (E8). На `b55ed27f` guest create не создаёт ни одной obligation, новых dead letter и `INVALID_RECIPIENT` нет. Допустимых account/admin notifications этот шаг не порождает, поэтому их маршрутизация проверена в R1. Ветка `guest_course_enrollment_confirmed` требует оплаты и не проверялась. Это не LIVE PASS: проверка возможна только отдельным минимальным сценарием, если владелец его разрешит. Исторические dead letter не удалялись и не переобрабатывались. Guest link Enrollment в R2 не входил и не выполнялся.

### R1 · guest Booking routing (#241) · LIVE PASS

| Шаг | Fixture | Actor · команда | Commit UTC · correlation | Ожидание | Факт и evidence | Ревизия | Итог |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R1.1 guest Booking | `booking_fbdf2ebe09c6483899a2b7db1dae1202`, guest subject `27b260fd…`, guest Participant `652a54b6…`, Payment `a074ecf4…`, occurrence `cb6ac206…` | Guest (signed out) · `create_guest_booking_request` из карточки synthetic Instructor, command `b8daa632…`, source `guest_callable` | `13:05:44.885Z` · `correlation_def01b32c1d44c269ba81a8eb3e78019` | Booking `pending` без оплаты, guest obligation только email | Booking rev 1 `pending`, 26.12 07:00–08:00Z (12:00–13:00 Asia/Almaty), reservation до `14:05:42Z`. Payment rev 1 `unpaid`, 1 KZT. Одна obligation `5631da19…` `guest_booking_pending`, `{kind: guest}`, `email`, `pending`: provider не настроен, отправки нет. MonetaryEvent 0, AdminIssue 0. Eventarc 204: `syncguestbookingconfirmationwork-00039-woy`, `syncguestpaymentconfirmationwork-00039-diy`, `syncinstructorlessonrevenuebooking-00032-kux` (contribution 0 KZT), `syncinstructorlessonrevenuepayment-00032-pev`, `synclessonbookingattendanceoutcomework-00053-qet`, `deliverdomainoutboxoncreate-00048-kul` | `executeguestcanonicalcommand-00062-jel` | PASS |
| R1.2 link | Тот же Booking → Account `staging-parent`, Participant `staging-participant-alex` | `staging-admin` · `link_guest_booking_to_account_as_administrator` (admin «Детали записи → Гость → Привязать к клиенту», причина и подтверждение), command `9ed173ff…`, source `admin_callable`, capability `administrator` | `13:21:54.392Z` · `correlation_47a8c65f9e344d4b8d3a61c9be041e75` | Recipient — Account `staging-parent`, а не actor `staging-admin`. `account / in_app` delivered, без дублей и финансовых эффектов | Booking rev 2: party `staging-participant-alex`, `payerAccountId staging-parent`, по-прежнему `pending`. Payment rev 2 `unpaid`, paid 0, payer `staging-parent`. Obligation `843093d12cce99707c7976059614d2653351de3f93dc65118a2f9274a0e5a41b` `guest_booking_linked`, `{kind: account, id: staging-parent}`, `in_app`, `delivered` с первой попытки в `13:21:57.997Z`. Ровно один notification `cced6320…` с `userId=staging-parent`. С `12:40Z` других notifications нет, у `staging-admin` нет. MonetaryEvent 0, AdminIssue 0. Contribution R1 обновлена до booking rev 2, 0 KZT | `executecanonicalcommand-00060-mop` | PASS |

Self-service `link_guest_booking_to_account` реализован только на сервере. Клиентский UI не использует link credential из ответа `create_guest_booking_request`: в `src/` нет вызова команды, в браузере сохраняется только Booking ID. Штатный UI-путь привязки — административный, тот же, что в E5 (9 декабря, actor `staging-admin`). Proof-of-ownership guest credential не обходился: команда `link_guest_booking_to_account` не вызывалась. Административная команда проходит собственную admin authorization. *Уточнение E14:* административная привязка адресовала `account / in_app` и до #241 (E5, SHA `4ea932cc`). Исправление #241 для бронирований затрагивает только self-service `link_guest_booking_to_account`. R1.2 подтверждает admin-маршрут на deployed ревизии, но не self-service исправление. Последнее закрыто в E14 через WAIVER + AUTOMATED EVIDENCE. Неоплаченная бронь оставлена до штатного истечения в `14:05:42Z`, scheduler вручную не запускался.

### R3 · course transfer notification (#242) · WAIVER + AUTOMATED EVIDENCE ACCEPTED

Основание — решение владельца 12 декабря. Course C, Wallet funding и `transfer_course_enrollment` в staging не выполнялись. Это не LIVE SMOKE PASS. Все запуски выполнены на release checkout `b55ed27f`, Firestore egress 0.

| Требование владельца | Непосредственное покрытие | Результат |
| --- | --- | --- |
| Получатель — текущий управляющий Account участника | `courseEnrollmentLifecycleCommands.test.ts`: «routes an administrator transfer to the current manager when it differs from the payer», «routes an administrator transfer of a dependent to the parent_guardian account». `courseEnrollmentLifecycleCommands.emulator.test.ts`: transaction test проверяет `domain_outbox` `course_enrollment_transferred` = `recipient {kind: account, id: <managing account>}`, `channel in_app` | PASS |
| Нет маршрутизации администратору только потому, что он actor | «routes an administrator transfer to the managing account, not the administrator actor» | PASS |
| Unlinked guest не получает недопустимое in_app | `adminGuestCourseEnrollmentLinkCommands.test.ts`: «does not address an unlinked guest transfer to the administrator or an aggregate id» | PASS |
| Linked guest получает уведомление на корректный Account | «addresses a linked guest dependent transfer to the current managing account» | PASS |
| Worker validation не ослаблена | `outboxDeliveryWorker.test.ts`: «still dead-letters a guest recipient on the account-only in_app channel», 1/1 PASS отдельным запуском, тест входит в 192. Код `outboxDeliveryWorker.ts` между `19f31a6b` и `b55ed27f` не менялся (+22 строки только в тесте). In-app канал по-прежнему требует `recipient.kind=account`, иначе `INVALID_RECIPIENT` | PASS |
| Authorization сохранена | «rejects an administrator acting through the client cancellation command», «keeps parent_guardian client cancellation addressed to the authorized managing account». `resolveCallableAccountContext.test.ts`: «routes transfer_course_enrollment through trusted Admin authority» — role `user` получает `forbidden`, 31/31 PASS. Policy `transfer_course_enrollment: resource(admin)` | PASS |

Итог запусков: unit 6 files **192/192 PASS** (`courseEnrollmentLifecycleCommands`, `adminGuestCourseEnrollmentLinkCommands`, `courseEnrollmentCommands`, `bookingCancellationCommands`, `guestBookingCommands`, `outboxDeliveryWorker`). Emulator `courseEnrollmentLifecycleCommands.emulator.test.ts` **23/23 PASS**. Отдельно: `resolveCallableAccountContext.test.ts` 31/31 и worker regression 1/1. Ограничение: живая доставка `course_enrollment_transferred` на deployed ревизиях не наблюдалась. Эту часть покрывает принятый WAIVER.

### Целостность fixtures E9–E12 · PASS

Read-only после последней smoke-мутации, `13:2xZ`:

- Booking `booking_c4f5…` и Enrollment `enrollment_e214…` — `completed` rev 4, `updateTime` 11 декабря без изменений.
- Lesson и course outcome work — `complete`.
- Contribution E9 — 1 KZT, payment rev 3, booking rev 4, без изменений.
- Instructor summary — `retainedAmount 1`, `unavailableCount 0`. Ревизия 2 → 3 в `13:05:46.990Z`: тот же commit зарегистрировал новую нулевую contribution R1 (`retainedAmount 0`, `paymentRevision 0`). Это штатная проекция новой брони через `syncinstructorlessonrevenuebooking-00032-kux`, не повтор и не изменение суммы.
- Оба Payment — paid rev 3, retained 1. Оба Wallet — 0 KZT, rev 13 и 2, event rev 2.
- MonetaryEvent — по 2 на Wallet, те же IDs от 9 декабря.
- AdminIssue — 0.
- Новые финансовые эффекты: MonetaryEvent 0, оба новых Payment `unpaid` / paid 0, Wallet без изменений.

### Deployment consistency · PASS

Снимок после smoke сравнен с post-deploy снимком E12. Fleet 67 строк, 0 отличий: SHA, ревизии, digests, трафик, runtime и build identity, options и триггеры. 9 обновлённых Functions на `b55ed27f`, остальные 58 и Eventarc destinations без изменений. Hosting `222464ba454053b5`. IAM staging (etag `BwZiJJvx3is=`) и production, Firestore и Storage rules releases, Scheduler hash, composite и field indexes (staging 73, production 69) — без изменений. Production Functions 55 и Hosting `11beb5df338530da` без изменений.

### Финальное 30-минутное наблюдение

Последняя разрешённая smoke-мутация — commit R1.2 в `2026-12-12T13:21:54.392Z`. Окно: `13:21:54Z`–`13:51:54Z`.

Мутационный период `12:45:00Z`–`13:21:55Z` (Cloud Logging):

- ERROR+ 0, HTTP ≥ 500 0, HTTP 4xx 0, PERMISSION_DENIED 0, INVALID_RECIPIENT 0.
- Все Eventarc POST HTTP 204 на принятых ревизиях.
- Callables и scheduled Functions обслуживаются развёрнутыми ревизиями `b55ed27f` с HTTP 200.
- Итог outbox worker в `13:04Z` — нули.

**Окно `13:21:54Z`–`13:51:54Z` — PASS.** Проверено полное окно после его завершения (`13:52:30Z`), Cloud Logging и bounded read-only запросы `domain_outbox`.

| Проверка | Результат |
| --- | --- |
| ERROR+ / HTTP ≥ 500 | 0 / 0 |
| HTTP 4xx (включая ожидаемые authorization denials) | 0 |
| PERMISSION_DENIED | 0 |
| Eventarc delivery | 7 POST HTTP 204 от commit R1.2 на принятых ревизиях: `deliverdomainoutboxoncreate-00048-kul`, `syncguestbookingconfirmationwork-00039-woy`, `syncguestpaymentconfirmationwork-00039-diy`, `syncinstructorlessonrevenuebooking-00032-kux`, `syncinstructorlessonrevenuepayment-00032-pev`, `synclessonbookingattendanceoutcomework-00053-qet`, `syncclientnotificationsignal`. Ошибок доставки и повторных POST нет |
| Outbox | `guest_booking_linked` delivered с attempt 1. Итог worker `13:34Z`: scanned/claimed/sent/failed/retryScheduled/deadLetter = 0. `leased` 0, `retry_scheduled` 0. Из pending за 12 декабря только ожидаемый guest email `guest_booking_pending` (provider не настроен) |
| dead_letter / INVALID_RECIPIENT | Всего 3 dead letter, все исторические (2 ноября, 13 ноября, 9 декабря = DEF-07G-01). С deployment `11:50Z` новых 0. `INVALID_RECIPIENT` в логах 0 |
| Duplicate processing | Один notification на одну obligation, один POST на триггер, idempotency hits 0 |
| Scheduled sweeps | По 6 запусков HTTP 200 у `scheduledexpireguestlessonreservations-00054-pej`, `scheduledexpireguestcoursereservations-00054-kug`, `scheduledresolvelessonbookingattendanceoutcomes-00054-yah`, `scheduledresolvecourseenrollmentoutcomes-00054-vej`, `scheduledreconcileguestconfirmationmismatches`. Итоги: resolved 0, issuesOpened 0, processed 0, expired 0 (бронь R1 ещё в пределах hold) |
| Revenue / финансы | Summary 1 KZT; новых MonetaryEvent, оплат и Wallet-изменений нет |

Ошибок после deployment нет ни в окне, ни в мутационном периоде. Исторические dead letter E5 остаются неизменёнными. Штатное истечение брони R1 ожидается после `14:05:42Z` ближайшим sweep `-pej`. Это системный переход вне smoke-мутаций, в отчёте он не наблюдался.

**OBS-07G-08 · P3, fixture/UI.** Публичная карточка synthetic Instructor показывает «Лыжи • undefinedЛ»: у fixture не заполнен стаж, UI не обрабатывает отсутствие значения. Не исправлялось.

### Итоговая acceptance matrix CA-SEC-07G

| Критерий | Статус | Evidence |
| --- | --- | --- |
| Eventarc configuration и delivery 8/8 | LIVE PASS | E5/E6 (33 × 204), повторно E13 |
| EV-01–EV-03 обычные guest flows | LIVE PASS | E5/E6/E9, R1/R2 |
| EV-01–EV-03 funded-pending recovery | WAIVER + AUTOMATED EVIDENCE | E10/E11 |
| EV-04 / DEF-07G-01 guest course routing | LIVE PASS · CLOSED | R2 E13 |
| Guest Booking link routing (#241) | LIVE PASS | R1 E13 |
| EV-05 / EV-06 / EV-07 outcome и revenue | LIVE PASS | E9, контроль 12 декабря |
| EV-08 Payment после completion | WAIVER + AUTOMATED EVIDENCE | E10/E11 |
| Course transfer recipient (#242), R3 | WAIVER + AUTOMATED EVIDENCE | E13 R3 |
| AP-01 Instructor UI | LIVE PASS | E11 |
| AP-02, AP-05–AP-07 | LIVE PASS | E5–E7 |
| AP-03 Progress | LIVE PASS | E11 |
| AP-04 Schedule / DEF-07G-02, R0 | LIVE PASS · CLOSED | E12 R0 |
| AP-08 private TEST `protectedImages` | NOT APPLICABLE | Решение владельца E11 |
| Staging deployment #241–#243 | DEPLOYED_AND_VERIFIED | E12, consistency E13 |
| Финансовая целостность | LIVE PASS | E9, E12, E13 |
| BLK-03 финальное 30-минутное окно | LIVE PASS | `13:21:54Z`–`13:51:54Z` |
| Production / IAM | Без изменений, mutations нет | E12, E13 |
| `guest_course_enrollment_confirmed` после оплаты | NOT VERIFIED · вне согласованного объёма | Требует отдельного разрешения на внутренний платёж |

## E14 · 12 декабря · final closure

Решения владельца 12 декабря: результаты E13 приняты, включая R0–R2 в фактически проверенном объёме, R3 WAIVER + AUTOMATED EVIDENCE и финальное окно. `guest_course_enrollment_confirmed` после оплаты исключён из обязательного объёма. В E14 выполнялись только read-only проверки и локальные тесты на release checkout. Staging mutations, платежи, fixtures, deployment, IAM и изменения кода не выполнялись.

### R1 self-service `link_guest_booking_to_account` · WAIVER + AUTOMATED EVIDENCE ACCEPTED

Diff #241 (`19f31a6b..b55ed27f`) для бронирований: `buildLinkGuestBookingAuditPlan` получил `linkedAccountId`. Recipient `guest_booking_linked` изменён с `{kind: guest, id: bookingId}` на `{kind: account, id: linkedAccountId}`. Handler передаёт `actor.accountId` аутентифицированного владельца. Live в staging команда не вызывалась: клиентского UI нет, его реализация вне scope. Это не LIVE SMOKE PASS.

| Требование | Тест на `b55ed27f` | Результат |
| --- | --- | --- |
| Корректный recipient Account | `guestBookingCommands.test.ts` › «link_guest_booking_to_account command» › «links unmanaged guest participant without rewriting booking origin»: obligations `guest_booking_linked` равны ровно одной записи `{recipient: {kind: account, id: linkAccountId}, channel: in_app}` | PASS |
| Нет guest/in_app recipient | Тот же тест: точное равенство массива исключает вторую или guest-адресованную obligation. Worker: «still dead-letters a guest recipient on the account-only in_app channel» (E13) | PASS |
| Proof of ownership | «requires proof and rejects a reservation-status credential for an older Booking» → `unauthorized`. Основной тест использует только `linkCredential`, выданный private create, и проверяет, что повтор create после link возвращает `unauthorized`. Код: `assertGuestBookingLinkProof` проверяет purpose `link_guest_booking`, bookingId, guestSubjectId и срок. Emulator: `guestBookingCommands.emulator.test.ts` › «links with the signed guest proof and applies the link once» — без proof `unauthorized` | PASS |
| Authorization | Тот же тест: другой actor (administrator) с тем же proof → `forbidden`. `resolveCallableAccountContext.test.ts`: команда для любой роли идёт как `account_owner` / `client_callable`. Policy `link_guest_booking_to_account: resource(owner)` | PASS |
| Idempotency и отсутствие денег | Повтор link возвращает идентичный результат, итоговый snapshot не меняется. Payment `paidAmount`, `outstandingAmount`, `paymentStatus` и `eventRevision` неизменны, Wallet 18 000 без изменений, `monetary_events` пусты | PASS |

Запуски 12 декабря, release checkout `b55ed27f`, tree clean, Firestore egress 0:

- describe «link_guest_booking_to_account command» — 2/2 PASS;
- `guestBookingCommands.test.ts`, `resolveCallableAccountContext.test.ts`, `adminGuestBookingLinkCommands.test.ts` — 3 files, 120/120 PASS;
- emulator-тест «links with the signed guest proof and applies the link once» в E14 не запускался, приведён как дополнительное покрытие. Достаточность обеспечивают unit-тесты выше: каждое требование проверено отдельно.

### R1 expiration · LIVE PASS (read-only)

| Проверка | Факт |
| --- | --- |
| Booking `booking_fbdf2ebe…` | rev 3 `cancelled`, `reasonCode reservation_expired`, `cancelledAt 14:08:06.190Z`. Commit `14:08:10.751Z`, command `7bfc3cd2…`, correlation `048321995b48…` |
| Actor и источник | `expire_guest_reservation`, actor `system:system_guest_reservation_expiry`, source `scheduler`, capability `system`. Ручного запуска не было |
| Ревизия | `scheduledexpireguestlessonreservations-00054-pej` (`b55ed27f`), лог `14:08:11.106Z` «scanned 1 candidate(s)». Предыдущий запуск `14:03:05Z` — 0 (hold до `14:05:42Z`) |
| Уведомления | Audit `outboxIds: []`. Obligations R1 остаются те же 2: `guest_booking_pending` (guest email, pending, provider не настроен) и `guest_booking_linked` (delivered). Notifications после `13:22Z` — 0. У `staging-parent` один notification R1 |
| Финансы | MonetaryEvent 0, AdminIssue 0. Payment rev 2 `unpaid`, paid 0, outstanding 1, не изменялся. Contribution R1 — booking rev 3, 0 KZT. Summary 1 KZT rev 3 без изменений. Wallet `staging-parent` 0 KZT rev 13, MonetaryEvent 2 |
| Eventarc | 204 у `syncguestbookingconfirmationwork-00039-woy`, `syncinstructorlessonrevenuebooking-00032-kux`, `synclessonbookingattendanceoutcomework-00053-qet`, `syncclientactivitysignal` |
| Ошибки `13:51:55Z`–`14:21Z` | ERROR 0, 5xx 0, 4xx 0, PERMISSION_DENIED 0, INVALID_RECIPIENT 0. Новых dead letter 0 (всего 3 исторических). Outbox worker `14:04Z` — нули. Все scheduled запуски HTTP 200 |

Guest Enrollment R2 по-прежнему `pending` rev 1, hold до 13.12 `13:02:23Z`. Его штатное истечение — после закрытия, вне обязательного объёма.

### Итоговая acceptance matrix CA-SEC-07G

| Категория | Критерии |
| --- | --- |
| **LIVE PASS** | Eventarc configuration и delivery 8/8. EV-01–EV-03 обычные guest flows (E5/E6/E9, R1, R2). EV-04 / DEF-07G-01 guest course routing (R2). EV-05, EV-06, EV-07 outcome и revenue (E9). Admin guest Booking link routing (R1.2). R1 expiration (E14). AP-01, AP-02, AP-03, AP-05, AP-06, AP-07. AP-04 / DEF-07G-02, R0. Staging deployment 9/9 Functions и Hosting. Финансовая целостность E9–E14. Окна наблюдения Wallet, E7, E9 и финальное E13 (BLK-03). Контроль 12 декабря. Production и IAM без изменений |
| **WAIVER + AUTOMATED EVIDENCE ACCEPTED** | EV-01–EV-03 funded-pending recovery (E10/E11). EV-08 Payment после completion (E10/E11). R3 / #242 course transfer recipient (E13). R1 self-service `link_guest_booking_to_account` / #241 (E14) |
| **NOT APPLICABLE** | AP-08 private TEST-ветка `protectedImages` |
| **Вне согласованного scope** | `guest_course_enrollment_confirmed` после оплаты. Guest link Enrollment R2. Self-service link UI (не реализован, не входил в задачу). Штатное истечение guest Enrollment R2 |
| **Открытые обязательные критерии** | Нет |

DEF-07G-01 — CLOSED. DEF-07G-02 — CLOSED. Новых обязательных блокеров нет.

### Backlog наблюдений (вне CA-SEC-07G, не исправлялись)

| ID | Приоритет | Суть |
| --- | --- | --- |
| OBS-01 | P2 · monitoring | Один HTTP 504 и последующие медленные HTTP 200 (9 декабря), evidence в E1 |
| OBS-07G-03 | UX backlog | Roster Instructor завершённого курса показывает 0 участников |
| OBS-07G-04 | OPEN | Единичный HTTP 503 при загрузке страницы, причина не установлена |
| OBS-07G-05 | P3 | `MaxListenersExceededWarning` в `optimizeimage-00054-seb` |
| OBS-07G-06 | P3 UI | Метка роли «Инструктор по сноуборду» до загрузки профиля |
| OBS-07G-07 | **DONE / PRODUCTION_VERIFIED** 27.12.2026 | HTML действующих SPA-маршрутов больше не кешируется, `89c823cc` на Staging и Production. Детали и остаточные риски — в E12 |
| OBS-07G-08 | P3 fixture/UI | «Лыжи • undefinedЛ» в карточке synthetic Instructor без стажа |
| — | Product gap | Self-service link guest Booking/Enrollment есть на сервере, клиентский UI его не вызывает |

Остаточные риски: живая доставка `course_enrollment_transferred` и self-service link на deployed ревизиях не наблюдались (WAIVER). Funded-pending recovery и Payment после completion подтверждены только тестами (WAIVER). Fixtures E13 остаются в staging: Course B активен, Enrollment R2 pending до штатного истечения. Временный release worktree сохранён до решения владельца.

**Финальные статусы (разрешение владельца 12 декабря):** CA-SEC-07F — **DONE**. CA-SEC-07G — **DONE**. Staging release `b55ed27f` — **ACCEPTED**. Production rollout — **NOT AUTHORIZED**.

## Итог и следующие действия

**Состояние после E14:** CA-SEC-07G **DONE**, CA-SEC-07F **DONE**, staging release `b55ed27f` **ACCEPTED**. Обязательных открытых критериев нет. Production rollout **NOT AUTHORIZED**. Backlog наблюдений — раздел E14.

**Состояние после E13:** **READY_TO_CLOSE.** R0–R2 — LIVE PASS. R3 — WAIVER + AUTOMATED EVIDENCE по решению владельца. DEF-07G-01 и DEF-07G-02 закрыты. Новых критических дефектов нет. Финансовая целостность подтверждена, финальное окно `13:21:54Z`–`13:51:54Z` — PASS. Production не изменён, IAM mutations не выполнялись. Статус CA-SEC-07G DONE присваивает владелец. Открытые наблюдения без исправлений: OBS-01 (P2), OBS-07G-03, -04, -05, -06, -07, -08. Fixtures E13 оставлены в staging: Course B, guest Enrollment (hold до 13.12 `13:02Z`), Booking R1 (истечение после `14:05:42Z`). Production rollout NOT AUTHORIZED.

**Состояние после E12:** staging deployment #241–#243 — **DEPLOYED_AND_VERIFIED** (9/9 Functions, Hosting `222464ba454053b5`). CA-SEC-07G остаётся **OPEN**, не DONE. R0 — LIVE PASS (DEF-07G-02 закрыт). Открыто: R1–R2 (fixtures по отдельному разрешению), решение владельца по R3, финальное 30-минутное окно после последней мутации regression smoke. Observations OBS-01, OBS-07G-03, -04, -05, -06, -07 без исправлений.

**Состояние на 12 декабря (E11):** CA-SEC-07G **OPEN · AWAITING DEPLOY**, не DONE. Решения владельца приняты: WAIVER для EV-01–EV-03 и EV-08 с AUTOMATED EVIDENCE, NOT APPLICABLE для AP-08. Контроль 12 декабря — LIVE PASS. Deployment scope подтверждён: 9 Functions и Hosting, без Rules, indexes и migration. AP-01 и AP-03 — LIVE PASS. Rollback и regression fixtures подготовлены, но не выполнялись. Блокеры закрытия:

1. Staging deployment #241–#243 по отдельному разрешению.
2. Regression smoke R0–R3 после deployment. Fixtures создаются по отдельному разрешению.
3. Финальное 30-минутное наблюдение после последней записи regression smoke (BLK-03).

Нижеследующие абзацы — история до E11.

**Состояние на 11 декабря (E9):** CA-01, CA-02, LA-01, LA-02 и RV-01 — PASS. EV-05, EV-06 и EV-07 подтверждены по business outcome. 30-минутное наблюдение после E9 — PASS. Остаются: EV-04 / DEF-07G-01 (исправление в main, не развёрнуто), DEF-07G-02 (исправление #243 в main, не развёрнуто), funded-pending recovery EV-01–EV-03, изменение Payment после completion EV-08, private TEST ветка AP-08, клиентский Progress AP-03. Статус ниже относится к состоянию до E9.

**12 декабря.** Для fixtures больше нет pending outcome work: прежние сроки 11:00 (курс) и 13:00 (урок) сняты штатным закрытием work. Проверить read-only, что sweeps около `06:00Z` и `08:00Z` не меняют закрытые Booking/Enrollment, не создают AdminIssue и повторный revenue. Финальное 30-минутное окно открывать после следующего штатного действия: staging deployment #241–#243 по отдельному разрешению и regression smoke guest routing и карточки курса.

Функциональная приёмка **BLOCKED**. Eventarc configuration **8/8 PASS**, delivery **8/8 PASS · 33 HTTP 204**, business outcomes **0/8 PASS**, EV-04 имеет подтверждённый FAIL, application smoke **4/8 PASS** и 4 PARTIAL. Git delivery **NOT_READY_TO_COMMIT** для закрытия CA-SEC-07G. Production rollout **NOT AUTHORIZED**. Phase 2 завершила повторное чтение Cloud Logging и локальные regression checks. Admin Wallet, email read model и положительный доступ в Instructor cabinet подтверждены. Клиентская история Wallet и route guards родителя подтверждены. Подготовлены изолированный LIVE Instructor Account и отдельный Account для security checks. Instructor, Course, Lesson Booking и Chat созданы. Курс оплачен из синтетического Wallet. Chat, SSE и unread подтверждены в UI получателя. Для полного smoke остаются Attendance/revenue по времени занятия, отдельная private ветка protectedImages и финальное наблюдение после этих операций. После A–G требуется полное post-smoke окно. CA-SEC-07H не начат.
