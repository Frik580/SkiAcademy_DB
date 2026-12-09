# CA-SEC-07F — приёмка релиза

Инфраструктурная приёмка в `ski-school-staging` утверждена 9 декабря 2026 года. Функциональная приёмка релиза открыта.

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
