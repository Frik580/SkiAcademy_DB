# CA-SEC-07F — приёмка релиза

**CA-SEC-07F: DONE · CA-SEC-07G: DONE · Staging release `b55ed27f`: ACCEPTED · Production rollout: NOT AUTHORIZED** (решение владельца 12 декабря 2026, итог — CA-SEC-07G E14).

Инфраструктурная приёмка в `ski-school-staging` утверждена 9 декабря 2026 года. Функциональная приёмка завершена 12 декабря 2026 года.

## Инфраструктура — DONE

| Критерий | Статус | Доказательство |
| --- | --- | --- |
| Runtime Identity | PASS, 67/67 | Все 67 Functions используют `carve-functions-runtime`. |
| Build Identity | PASS, 67/67 | Все 67 Functions используют `carve-functions-build`. |
| Deploy Guard Live | PASS | Временный приватный canary прошёл CREATE и PATCH с явным builder. Временные Function и Cloud Run service удалены. |
| Effective IAM Checks | PASS | Ожидаемые разрешения и отказы build/runtime подтверждены для проверенных ресурсов, включая Firestore `(default)` с точным контекстом базы. |
| Editor Removal | PASS | Cloud Audit Logs подтвердил удаление одного безусловного членства Compute default в `roles/editor`. Остальные IAM bindings сохранены. |
| Контрольная сборка и наблюдение | PASS | Одна сборка через Deploy Guard завершилась `SUCCESS`. Подтверждены source generation, digest и runtime. За полные 30 минут новых IAM-ошибок, неожиданных HTTP 5xx или отказов доставки не выявлено. Штатный outbox вернул HTTP 200 и `failed=0`. |
| Production | Без изменений | Инфраструктурные операции выполнялись только в staging. |

## Функциональная приёмка релиза — OPEN

| Критерий | Статус | Условие приёмки |
| --- | --- | --- |
| `syncGuestBookingConfirmationWork` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `syncGuestEnrollmentConfirmationWork` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `syncGuestPaymentConfirmationWork` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `deliverDomainOutboxOnCreate` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `syncLessonBookingAttendanceOutcomeWork` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `syncCourseEnrollmentOutcomeWork` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `syncInstructorLessonRevenueBooking` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| `syncInstructorLessonRevenuePayment` | OPEN | Подтверждённая штатная Eventarc delivery на обслуживающую ревизию. |
| Остальной прикладной smoke staging | OPEN | Кабинет инструктора, заполненная история Wallet, история прогресса и изоляция доступа к данным Participant, расписание, Chat и SSE, положительные сценарии загрузки и чтения медиа и защищённых изображений под утверждёнными fixtures. |
| Cloud Build Protection вне Deploy Guard | OPEN · ограничение | Штатный staging workflow требует Deploy Guard и передаёт явный builder. Проектная политика для запусков вне Guard недоступна действующему оператору. Такой запуск может по-прежнему выбрать Compute default. Владелец принял ограниченный риск для инфраструктурной приёмки. |

Для открытых Eventarc проверок фиксировать trigger, ревизию, время, HTTP 2xx и trace или insert ID. Сопоставлять их с журналами отказов IAM и HTTP 5xx. Уже принятые HTTP-проверки, вход родителя, кабинет ученика, переключение Participant и пустое состояние Wallet остаются зачтёнными. Для незавершённых сценариев использовать утверждённые staging fixtures.

Phase 2 подтвердила клиентскую историю Wallet и завершила 30 минут наблюдения после его синтетического пополнения. Eventarc delivery 8/8 PASS, 33 штатных POST HTTP 204 приняты. Гостевые Booking и Enrollment оплачены внутренними Wallet, outcome work поставлен в очередь. DEF-07G-01 подтверждён: guest CourseEnrollment создаёт in-app obligation с guest recipient, а worker принимает в этом канале только Account. Chat, SSE и непрочитанное подтверждены в UI. 30 минут после текущего smoke завершены. Бизнес-результаты и отдельное окно после Attendance/revenue открыты. Runbook на 11 декабря добавлен в CA-SEC-07G. [CA-SEC-07G](ca-sec-07g-functional-release-acceptance.md)

11 декабря (CA-SEC-07G E9): под `staging-instructor` штатно записаны Course и Lesson Attendance `present` в `10:22:58Z` и `10:23:24Z`. Enrollment и Booking `completed` rev 4, оба outcome work `complete`. Instructor Revenue — один вклад 1 KZT, summary 1 KZT. Payment, Wallet и MonetaryEvent без изменений. 30 минут после последней записи (`10:23:36Z`–`10:53:36Z`) — PASS. Функциональная приёмка остаётся OPEN: guest routing (#241/#242) и карточка курса (#243) слиты в main, но не развёрнуты в staging. Также открыты funded-pending recovery, изменение Payment после completion, private TEST ветка protectedImages и клиентский Progress в UI.

CA-SEC-07G E10 (11 декабря):
- **PASS:** delivery 8/8, EV-05, EV-06, EV-07, AP-02, AP-05–AP-07, финансы и окна наблюдения.
- **FAIL:** EV-04 в работающем staging.
- **OPEN:** DEF-07G-02, UI-изоляция роли Instructor (AP-01), клиентский Progress (AP-03), regression smoke и финальное окно после деплоя.
- **PENDING:** проверка 12 декабря.
- **Предложено владельцу (принято 12 декабря, см. E11 ниже):** WAIVER для EV-01–EV-03 и EV-08 на основании 37 unit и 113 emulator тестов PASS; NOT APPLICABLE для TEST-ветки AP-08.
- **Следующий staging deployment:** 9 Functions через guarded `--function` и Hosting из чистого `b55ed27f`. Rules, indexes и migration не требуются.

CA-SEC-07G E11 (12 декабря) — решения владельца и pre-deployment приёмка:
- **LIVE PASS:** delivery 8/8, EV-05, EV-06, EV-07, AP-02, AP-05–AP-07, финансы, окна Wallet/E7/E9. Также read-only контроль 12 декабря после sweeps 06:00Z и 08:00Z: Booking и Enrollment `completed` rev 4, оба work закрыты, AdminIssue 0, Revenue 1 KZT, Payment, Wallet и MonetaryEvent без изменений, повторной обработки и ошибок нет.
- **AUTOMATED EVIDENCE ACCEPTED / WAIVER ACCEPTED:** EV-01–EV-03 (funded-pending recovery) и EV-08 (Payment после completion), по 37 unit и 113 emulator тестам E10. Это не LIVE SMOKE PASS.
- **NOT APPLICABLE:** AP-08, private TEST-ветка `protectedImages`.
- **AWAITING DEPLOY:** EV-04 / DEF-07G-01 (#241), course transfer recipient (#242), DEF-07G-02 (#243), regression smoke и финальное окно.
- **AP-03 — LIVE PASS:** под `staging-parent` у Alex Level 1, 0 XP, без оценок (без Progress-документа по контракту). Урок 11 декабря «Завершено», 1 ₸ оплачено. У Mia данных Alex нет, `/admin` перенаправляет в `/cabinet`.
- **AP-01 — LIVE PASS:** под `staging-instructor` workspace показывает 1 завершённое занятие («Присутствует»), курс и Revenue 1 ₸. `/admin` без админских панелей, итог `/instructor`, так как роль Account не `admin`. `/cabinet` — собственный клиентский кабинет без чужих данных. В меню только «Кабинет ученика» и «Панель инструктора». OBS-07G-06 (P3): подпись роли кратко показывает сноуборд до загрузки профиля.
- **OPEN OBSERVATIONS:** OBS-01 (P2), OBS-07G-04 (HTTP 503, причина не установлена), OBS-07G-05 (`MaxListenersExceededWarning`, P3), OBS-07G-06 (P3 UI), OBS-07G-03 (UX backlog).
- **Deployment scope подтверждён:** 9 Functions по runtime import-графу (type-only imports исключены), по одной через guarded `--function`. Hosting через `npm run deploy:staging` (`--only hosting`) из чистого `b55ed27f`. Rollback уточнён: точный путь — перевод трафика на записанные ревизии, redeploy из `4ea932cc`/`e25d072a` логически эквивалентен, Hosting clone version `81536d057fa724b4`.

CA-SEC-07G E12 (12 декабря) — controlled staging deployment `b55ed27f`:
- **Functions 9/9 DEPLOYED_AND_VERIFIED** через guarded `--function`, по одной, `deploy:verify` MATCH после каждой. Ревизии: `executecanonicalcommand-00060-mop`, `executeguestcanonicalcommand-00062-jel`, `querykaspipayments-00028-yaj`, `querylessonbookingreadmodels-00059-xoc`, `querycourseenrollmentreadmodels-00057-paf`, `scheduledexpireguestlessonreservations-00054-pej`, `scheduledexpireguestcoursereservations-00054-kug`, `scheduledresolvelessonbookingattendanceoutcomes-00054-yah`, `scheduledresolvecourseenrollmentoutcomes-00054-vej`. Остальные 58 Functions и 8 Eventarc ревизий без изменений, identities 67/67.
- **Hosting PASS:** version `81536d057fa724b4` → `222464ba454053b5`, `build-info.json` `b55ed27f`, `dirty=false`. Только `--only hosting`.
- **IAM, Rules, Indexes, Scheduler, Production — без изменений.** 0 ERROR и 5xx после deployment. Fixtures E9 без изменений.
- **R0 — LIVE PASS:** admin card курса показывает «11 Декабря 2026 · 10:00–11:00», DEF-07G-02 закрыт.
- **Открыто:** R1–R2 (fixtures по разрешению), R3 (automated evidence 192 unit и 23 emulator PASS ждёт решения владельца), финальное окно. Новое наблюдение OBS-07G-07 (P3): SPA-маршруты кешируются 1 час.

CA-SEC-07G E13 (12 декабря) — final regression smoke, **READY_TO_CLOSE**:
- **R1 — LIVE PASS:** guest Booking `booking_fbdf2ebe…` без оплаты, затем admin link к `staging-parent` / Alex. `guest_booking_linked` → `account / staging-parent`, `in_app`, delivered, не actor `staging-admin`.
- **R2 — LIVE PASS · DEF-07G-01 CLOSED:** Course B `course_cded2c0a…` с одним Course Day 27.12 и guest Enrollment `enrollment_eaa7…`. Obligations не созданы, новых dead letter и `INVALID_RECIPIENT` нет.
- **R3 — WAIVER + AUTOMATED EVIDENCE:** 192 unit, 23 emulator, 31 authorization и 1 worker regression PASS. Course C и финансовые операции не выполнялись.
- **Целостность E9–E12, deployment consistency, IAM, Rules, Indexes, Scheduler, Production — без изменений.** Новых финансовых эффектов нет.
- **Финальное окно `13:21:54Z`–`13:51:54Z` — PASS:** 0 ERROR, 0 5xx, 0 4xx, 0 PERMISSION_DENIED, Eventarc 204, новых dead letter 0.
- Новое наблюдение OBS-07G-08 (P3): «undefinedЛ» в карточке synthetic Instructor. Не проверялось: `guest_course_enrollment_confirmed` после оплаты (вне объёма).

CA-SEC-07G E14 (12 декабря) — final closure:
- **R1 self-service `link_guest_booking_to_account` (#241) — WAIVER + AUTOMATED EVIDENCE ACCEPTED.** На `b55ed27f`: 2/2 целевых тестов и 120/120 в 3 файлах. Проверены recipient `{account, linkAccountId}` / in_app, отказ без proof, `forbidden` для другого actor, idempotent replay, отсутствие денежных эффектов. Не LIVE SMOKE PASS, UI отсутствует. Уточнено: admin link адресовал Account и до #241.
- **R1 expiration — LIVE PASS (read-only):** `expire_guest_reservation` от scheduler на `-00054-pej` в `14:08:10Z`, Booking `cancelled / reservation_expired`. Outbox, MonetaryEvent и AdminIssue 0, Payment без изменений, ошибок 0.
- **Открытых обязательных критериев нет.** Backlog: OBS-01, OBS-07G-03…08 и отсутствующий self-service link UI.
- **Статусы:** CA-SEC-07F DONE, CA-SEC-07G DONE, staging release ACCEPTED.

Production rollout NOT AUTHORIZED.
