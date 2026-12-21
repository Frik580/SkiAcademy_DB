# CA-LAUNCH-02 — Commercial Readiness

Дата: 2026-12-17, обновлено 2026-12-19. Production `ski-school-8f3ca`, сайт `https://carve.academy`. База: CA-SEC-07G DONE (staging `b55ed27f`), CA-SEC-07H DONE, CA-SEC-07I DONE, CA-LAUNCH-01 `CUSTOM_DOMAIN_VERIFIED`.

## COMMERCIAL_READINESS_VERDICT

**NOT_READY · B2 и B4 открыты. B1 закрыт по CA-LAUNCH-02B от 19.12, B3 закрыт по CA-LAUNCH-02A от 18.12. Выпуск исправления в Production выполнен (CA-LAUNCH-03B), B4 ждёт только настройки Kaspi владельцем.**

Бронирования, курсы, кошелёк, посещаемость и выручка прошли LIVE-приёмку в Staging. CA-LAUNCH-02A подтвердила финансовые операции K1–K4 с синтетическими банковскими номерами. CA-LAUNCH-02B устранила дефект загрузки QR, исправление принято в Staging и 19.12 выпущено в Production. `payment_configuration/kaspi_manual` в Production не создан, и нет ни одного LIVE-инструктора с доступом в кабинет.

## Метод

- Повторно использованы evidence [CA-SEC-07G](ca-sec-07g-functional-release-acceptance.md) (E5–E14), [07H-02 data compatibility](ca-sec-07h-02-data-compatibility.md), [07H closure](ca-sec-07h-closure.md), [CA-LAUNCH-01](ca-launch-01-custom-domain.md).
- Код проверен только там, где не было evidence: Kaspi (`functions/src/canonical/finance/kaspi*.ts`), доставка outbox (`functions/src/canonical/auditOutbox/outboxDeliveryAdapters.ts`), финансы отмены (`bookingCancellationFinance.ts`).
- Production: один read-only срез 17.12 через Firestore REST, только GET и `count()`, только структурные поля. Персональные данные не читались и не выводились. Записей, платежей, deployment, изменений IAM и Deploy Guard не было. Staging в этой задаче не изменялся.

## Production read-only snapshot · 17.12.2026

| Данные | Факт | Изменение с 07H-02 (12.12) |
| --- | --- | --- |
| Accounts / Participants / Instructors | 5 / 7 / 3 | нет |
| Bookings / CourseEnrollments / Payments | 0 / 0 / 0 | нет |
| `payment_requests` (Kaspi) | 0 | — |
| MonetaryEvents | 1 (TEST seed) | нет |
| Attendance / AdminIssues / outcome work / revenue contributions | 0 / 0 / 0 / 0 | нет |
| Notifications | 0 | — |
| Domain Outbox | 2, оба `pending`, `operational/in_app`, recipient `instructor` | нет |
| Courses | 8: 4 active + 1 archived в каноническом формате, 3 без `revision`/`capacity` | нет |
| `settings/starter_credit.amountKzt` | 0 | нет |
| **`payment_configuration/kaspi_manual`** | **404 — не создан** | впервые проверено |
| `email_delivery_settings/*` | документов нет | впервые проверено |
| Instructors с `linkedAccountId` | 1 из 3 (TEST-пара по 07H-02). У двух LIVE связи нет | нет |

## 1. Клиентские сценарии

| Сценарий | Статус | Evidence / причина |
| --- | --- | --- |
| Регистрация ученика (email/Google) | PASS | Владелец подтвердил вход на `carve.academy` (CA-LAUNCH-01). Auth: email/password и Google включены, домен авторизован |
| Добавление участников, включая детей | PASS (staging) | 07F/07G: три Participants у `staging-parent`, переключение без смешения истории (AP-02). В Production не проверялось |
| Бронирование индивидуального занятия | PASS (staging) | 07G E5/E9: Booking → confirmed → completed. В Production **невозможно**: нет LIVE-инструктора с доступом (B2) |
| Запись на групповой курс | PASS (staging) | 07G E5/E6/E9: Enrollment → paid → completed |
| Гостевое бронирование и запись | PASS (staging) | R1/R2, EV-01–EV-04 LIVE PASS. Синтетическая оплата гостевого урока через Kaspi подтверждена в K2. |
| Подтверждение бронирования | PASS (staging) | Оплата с кошелька и синтетическое подтверждение через Kaspi в K2. |
| Отмена бронирования | PASS (staging) | Истечение неоплаченной брони в R1, отмена оплаченного урока клиентом с возвратом Wallet в K4. |
| Уведомления in-app (клиент, инструктор) | PASS (staging) | EV-04, R1–R3, Chat/SSE AP-05–AP-07 |
| Уведомления по email (гостям) | **FAIL by design** | В репозитории нет email-провайдера: `unconfiguredEmailDeliveryAdapter.isConfigured() = false`. Гостевые email-обязательства остаются `pending`. Push/SMS нет |

## 2. Финансовые сценарии

Kaspi работает через ручной QR-поток `payment_configuration/kaspi_manual`. Клиент создаёт заявку и сообщает об оплате (`create_kaspi_payment_request`, `claim_kaspi_payment`). Администратор сверяет выписку Kaspi и подтверждает её с банковской ссылкой (`review_kaspi_payment`). Типы заявок `wallet_topup`, `guest_booking_payment`, `guest_course_payment`. От двойного зачисления защищают уникальность `merchantKey + bankReference`, идемпотентность команд и сверка суммы с `outstandingAmount`. **Production-готовность Kaspi по срезу от 17.12 — NOT CONFIGURED.**

| Сценарий | Статус | Evidence / причина |
| --- | --- | --- |
| Оплата через Kaspi | PASS (staging, синтетическая) · Production NOT CONFIGURED | K2, гостевой урок 1 KZT. |
| Подтверждение платежа (admin review) | PASS (staging) | Штатное подтверждение K1 и K2 администратором. |
| Пополнение кошелька | PASS (staging) | K1, клиентская заявка Kaspi и одно зачисление 1 KZT. 07G AP-02, каноническое ручное пополнение. |
| Оплата с кошелька | PASS (staging) | 07G E6/EV-03: урок и курс по 1 KZT, Payment paid |
| Возврат средств | PASS (staging) | В K3 один синтетический внешний возврат Kaspi, в K4 один возврат в Wallet. |
| Отмена неоплаченного бронирования | PASS (staging) | R1 expiration, scheduler, MonetaryEvent 0 |
| Защита от двойного списания и начисления | PASS (staging) + тесты | В K1 отклонён уже использованный номер K2. В K1–K4 один MonetaryEvent на каждое ожидаемое движение, серверные повторы подтверждены предыдущим эмуляторным прогоном. |

## 3. Проведение занятий

| Сценарий | Статус | Evidence / причина |
| --- | --- | --- |
| Расписание инструктора | PASS (staging) | AP-01, AP-04/R0. В Production нет LIVE-инструктора с доступом (B2) |
| Подтверждение посещаемости | PASS (staging) | CA-01, LA-01. Отсутствие отметки не превращается в `absent` |
| Завершение занятия и курса | PASS (staging) | Booking и Enrollment `completed`, work закрыт без AdminIssue |
| Начисление дохода инструктору | PASS (staging), только уроки | RV-01: 1 KZT. Выручка курсов в контракт Instructor Revenue не входит (см. D3) |
| Обновление прогресса ученика | PASS (staging) | AP-03. Progress меняется явными командами уровня/оценки, не посещаемостью |
| История операций в кабинетах | PASS (staging) | AP-02 (Wallet), AP-01 (revenue UI) |

## 4. Production data readiness

Все четыре находки 07H-02 на 17.12 **без изменений**. «Две исторические pending obligations» и «исторические pending outbox records» — это одни и те же две записи `domain_outbox`.

| Находка | Факт 17.12 | Мешает запуску? |
| --- | --- | --- |
| 3 LIVE-курса старого формата | На месте, канонический каталог их не показывает, 0 days, 0 enrollments | **Нет.** Отложить: решение владельца, нужны ли эти карточки |
| 2 pending outbox (20.09.2026, `operational/in_app`, recipient instructor) | На месте. Worker их не берёт: recovery обрабатывает только `transactional` | **Нет.** Отложить. Не доставлять и не удалять без согласования |
| Непарная связь Account–Instructor | На месте. Ни у одного из двух LIVE Instructors нет `linkedAccountId` | **Да, если инструктор будет вести занятия через систему** (B2) |

## Реальные блокеры

| ID | Блокер | Устранение | Код |
| --- | --- | --- | --- |
| B1 | CLOSED · DEF-02A-01 устранён. Загрузка и замена Kaspi QR администратором приняты в Staging (CA-LAUNCH-02B, OWNER_CONFIRMED) | Закрыто 19.12.2026. Настройка Kaspi в Production вынесена в B4 | Коммит `5da87e6c`, merge `2d63882b` |
| B2 | OPEN · 19.12 подтверждено только чтением: `linkedAccountId` по-прежнему у 1 из 3 Instructors (TEST-пара). Нет LIVE-инструктора с двусторонней связью Account ↔ Instructor. Никто не видит расписание в кабинете и не может отметить посещаемость. Занятия не завершаются, выручка не начисляется | Владелец называет пары Account–Instructor, затем штатная привязка по отдельному разрешению | Нет |
| B3 | CLOSED · CA-LAUNCH-02A `PASS`. K1–K4 и денежные события сверены, два итоговых фоновых цикла пройдены | Закрыто 18.12.2026 | Нет |
| B4 | OPEN · выпуск DONE (CA-LAUNCH-03B): Functions `18d3bb88`, Hosting `20e9e023`, оба содержат исправление. `payment_configuration/kaspi_manual` на 19.12 12:20Z возвращает 404 | Администратор штатно загружает рабочий QR и реквизиты, включает Kaspi и подтверждает отображение QR в кабинете ученика ([03A §11](ca-launch-03a-production-release-readiness.md#11-процедура-b4--создание-kaspi_manual-через-панель)), затем read-only проверка агентом | Нет, только настройка |

## Решения владельца (не блокеры, но нужны до первых клиентов)

- **D1 · Email.** Гости не получают писем: провайдера нет. Варианты: (а) запуск без email, админ связывается с гостем по телефону из заявки; (б) подключение провайдера отдельной задачей. Для мягкого запуска достаточно (а).
- **D2 · Отмена и возврат.** Нужна политика возврата для клиентов (сроки, кому и куда возвращаются деньги) и проверка, что настроенная в системе логика ей соответствует.
- **D3 · Выручка за курсы.** Instructor Revenue учитывает только индивидуальные уроки. Если инструкторам платят и за курсы, расчёт пока ручной.
- **D4 · Каталог и цены.** Сверить LIVE-курсы (даты CourseDay, цены KZT, вместимость) и тарифы инструкторов, включая доплату за дополнительного участника. Этот срез их не проверял.

## Приоритетный список исправлений

1. **P0 · B4** — настроить Kaspi в Production через панель. Выпуск выполнен 19.12 (CA-LAUNCH-03B), B1 закрыт 19.12.
2. **P0 · B2** — привязать хотя бы одного LIVE-инструктора к аккаунту по отдельному разрешению.
3. **P1 · D1, D2, D4** — решения владельца и сверка каталога.
4. **P2** — App Check в Production не включён (CA-LAUNCH-01). Это риск злоупотребления гостевыми заявками, а не блокер.

План выпуска для B4, раскрытие D1, D2, D4 и план B2: [CA-LAUNCH-03A](ca-launch-03a-production-release-readiness.md).

## CA-LAUNCH-02A · функциональная приёмка Kaspi · 18.12.2026

**VERDICT: PASS · B3 CLOSED.** Приёмка выполнена в `ski-school-staging`. Исходно `payment_configuration/kaspi_manual` был выключен, rev 3. Доступ к обоим тестовым кабинетам подтверждён. Реальных банковских переводов, изменений Production и deployment не было.

| Сценарий | Staging | Финансовая сверка |
| --- | --- | --- |
| K1 · Пополнение | PASS | Клиент `staging-parent` создал заявку `967df3a8-0777-47ff-9e66-548f0d1f2b6f`. Администратор сначала отправил номер из K2 и получил отказ. Заявка осталась `payment_claimed` rev 2, Wallet 1 KZT rev 16, без записи о поступлении. В `15:20:15Z` новый номер `SYNTH-CA-LAUNCH-02A-K1-20261218` перевёл заявку в `confirmed` rev 3 и Wallet `1 → 2 KZT`. В истории одна запись `wallet_credit` `42078014d1432a180cc2fc15dfe0d9e6bf505dec7100f5d1fc39d07e9d02d2b5`. Действие подтверждения исчезло после обновления карточки. Отдельные Payment, Booking и Outbox не созданы. |
| K2 · Гостевое бронирование | PASS | В `15:05:03Z` заявка `09946db9-047e-4bbe-9360-8385d7ddfa5d` и Booking `booking_ca_launch_02a_k2_20261218` стали `confirmed`. Payment `eed9ad9e416aa28da94db55b1837c01aaa054cf040264caee1a3c8b7a22dbc66` стал `paid`, paid/retained 1 KZT, refunded/outstanding 0. Ровно один `manual_payment`, `8ee30ba4e01ecf6fe36a532204b2f0182b2748229f752a73e4ca448f4f7bf45f`, reference `SYNTH-CA-LAUNCH-02A-K2-20261218`, без Wallet в записи. Учебный Wallet клиента остался 1 KZT, rev 14. |
| K3 · Возврат через Kaspi | PASS | В `15:21:04Z` `require_refund` перевела заявку K1 в `refund_required`, Wallet `2 → 1 KZT`, одна корректировка `378100f7d00d8c54cb04bbc489b2594441b7fff6fafaf0592c67505349fa6788`. В `15:21:24Z` фиксация `SYNTH-CA-LAUNCH-02A-K3-REFUND-20261218` создала один `manual_external_refund` `887333692dbbe437c946a98d873211eca68d732761c7f4c8226870cc488f53d8`, заявка `refunded` rev 5, `refundedAmount = walletCorrectedAmount = 1`. Wallet сохранил rev 18 и event rev 7. В итоговой карточке повторная фиксация недоступна. Отдельные Payment, Booking и Outbox не созданы. |
| K4 · Отмена оплаченного занятия | PASS | `staging-parent` оплатил занятие 28 декабря 14:00 и отменил его из кабинета до дедлайна полной отмены. Wallet `1 → 0 → 1 KZT`, rev 16, event rev 5. Booking `booking_920651e7791f4ea28a600b7fe4c6e880` стал `cancelled`, причина `account_owner_cancelled`. Payment `6b837c9c9411496fa0ee52a7fcdaff25d1fa78833bb96b39850c005648d5c66c` стал `refunded`, paid/refunded 1, retained/outstanding 0. В истории одна оплата и один возврат, повторное действие отмены отсутствует. Вклад в выручку 0 KZT, Attendance отсутствует. |

**Фактическая сверка.** В `14:36:44Z` каноническое ручное зачисление для подготовки K4 увеличило Wallet `staging-parent` с 0 до 1 KZT. В `14:38:20Z` штатное переключение включило Kaspi, rev 4, с прежним merchant и исходным QR. Исходный QR не прошёл контрольную сумму декодера и не дал платёжную ссылку. В `14:39:35Z–14:39:39Z` три гостевые команды создали Booking и заявку K2, затем зафиксировали заявление об оплате. Подтверждение K2 выполнено после повторной аутентификации администратора. По её аудиту создана одна guest/email obligation `247790ed83bb90910c25939b6410a1a2d67a9f1ee5ed6bdead2793a190260377`. Исходная obligation создания `e87e133eff271cb98ce54a830ea3ef7c42c0f64363e1f6555be581251e628cc7` также в `pending`, что ожидается при отсутствии email-провайдера. Шесть связанных обработчиков K2 получили HTTP 204, включая доставку Outbox, проекции Payment/Booking и работы по посещаемости. В выборке связанных Cloud Functions после K2 не было `ERROR+` и HTTP 5xx. Проверка двух циклов после всех операций предстоит.

**DEF-02A-01 · загрузка QR · высокая для первичной настройки Kaspi.** Две попытки сохранить новый валидный PNG 837 байт показали ошибку на штатном экране. Новый объект не появился в `kaspi-qr`, ревизия конфигурации не изменилась и до `executeCanonicalCommand` вызов сохранения не дошёл. Storage App Check в Staging в режиме `UNENFORCED`. Точный Storage SDK код интерфейс скрывает. Минимальный шаг диагностики и исправления — сохранить код отказа из `uploadImage` в ограниченном техническом логе и исправить конкретное условие текущего upload-пути, сохранив проверки администратора и файла. Приёмка синтетических операций продолжена на исходном QR Staging. Эффект для Production в этой проверке не измерялся.

**K4 · доказательства.** Списание `6890eac9f0166ff4cf7c9b2869e0b457177feb15b64121ae09270df73f4696c9` (`booking_charge`, −1 KZT) в `15:13:23Z`. Возврат `4d72f955c73bc3a25cf846e7e39b6b7ac1b231c770610e26d6c42686a48bf6bc` (`refund_to_wallet`, +1 KZT) в `15:13:53Z`. Outbox `69b3dc24ffaf97bde9ab13c8b360d4065c35adfd67839136d1aa51f2f65a5351` и `33421d7518530e2601a813faf2ef529a768cc9bf65c3f6a6d586ed9b20fc9a08` доставлены в кабинет (`in_app`, `delivered`). По оплате и отмене обработчики Outbox, выручки и работы по посещаемости ответили HTTP 204. Первый последующий цикл `scheduledResolveLessonBookingAttendanceOutcomes` ответил HTTP 200 в `15:14:13Z`. Связанных ошибок Cloud Functions в просмотренном окне нет.

**Итог Wallet и повторов.** Из исходных 0 KZT итоговый баланс стал 1 KZT за счёт одного подготовительного тестового зачисления K4. Нетто сценариев K1/K3 и K4 по Wallet равно нулю. По каждому из трёх синтетических банковских номеров найден ровно один MonetaryEvent. По Payment K2 ровно один MonetaryEvent. Прямой повтор уже завершённых команд K1, K3 и K4 поверх callable в Staging не отправлялся. В штатном интерфейсе эти действия исчезли после завершения, а серверные повторы покрыты предыдущим прогоном эмулятора. В `15:21:53Z` Kaspi выключен штатным переключателем, rev 5. Тестовые записи сохранены для сверки.

**Ручное действие K3.** При реальном возврате администратор после `require_refund` отдельно отправляет деньги в банковском приложении Kaspi и фиксирует фактические дату и банковскую ссылку через `record_refund`. В Staging в этой команде использована синтетическая ссылка, шаг в банке пропущен.

**Фоновые задачи после последней финансовой операции в `15:21:24Z`.** Оба цикла дали HTTP 200 по каждому планировщику. Обработчики подтверждения и исходов выбрали 0 кандидатов, sweep гостевых резервов также прочитал 0 кандидатов. Ошибок `ERROR+` и HTTP 5xx по связанным Cloud Functions с `14:36Z` по `15:29Z` — 0. Outbox сверён по событиям и фактическим статусам доставки. Планировщик восстановления Outbox работает раз в 30 минут и в итоговое окно не попадал. Повторное чтение в `15:29:34Z` подтвердило те же ревизии Wallet, заявок и Payments, по одному событию на синтетический банковский номер, ровно два события по Payment K4 и вклад инструктора 0 KZT.

| Планировщик | Цикл 1 (UTC) | Цикл 2 (UTC) |
| --- | --- | --- |
| `scheduledReconcileGuestConfirmationMismatches` | `15:23:04Z` | `15:28:03Z` |
| `scheduledExpireGuestLessonReservations` | `15:23:06Z` | `15:28:05Z` |
| `scheduledResolveLessonBookingAttendanceOutcomes` | `15:24:03Z` | `15:29:01Z` |

**Предыдущие автоматические проверки.** Unit PASS 98/98 для Kaspi, настроек, отмены и проекции выручки. Firestore Emulator PASS 24/24 при повторном прогоне с тайм-аутом 30 с на тест. Первый прогон дал два тайм-аута и одну ошибку регистрации поздней оплаты, которые не повторились. Обёртка Firebase CLI после успешных assertions завершилась с кодом 1 на этапе остановки. Повторных unit-прогонов и проверок безопасности после начала операций в Staging не проводилось.

**Следующий минимальный шаг.** Выполнен в CA-LAUNCH-02B: исправление загрузки QR принято в Staging 19.12. Для первого занятия также нужен B2, привязка хотя бы одного LIVE-инструктора. Действия в Production требуют отдельного разрешения.

## CA-LAUNCH-02B · диагностика загрузки Kaspi QR · 19.12.2026

**VERDICT: DONE · DEF-02A-01 устранён, B1 CLOSED.** Итог приёмки см. в разделе «Приёмка в Staging» ниже. Исходная диагностика сохранена без изменений. Сбой воспроизведён в `ski-school-staging` в `2026-12-18 19:07:47Z` и в обычном Chrome в `19:25:43Z`. Панель приняла синтетический PNG A (763 байта), показала предпросмотр и открыла подтверждение. Замена получателя не выбиралась.

| Источник | Наблюдение |
| --- | --- |
| Console | Chrome показал `POST … 403 (Forbidden)` для нового объекта `kaspi-qr/staging-admin/…`. В первой попытке также был `appCheck/throttled`. Storage App Check в Staging в режиме `UNENFORCED`. |
| Network | `POST https://firebasestorage.googleapis.com/v0/b/ski-school-staging.firebasestorage.app/o` вернул HTTP 403, тело `{"error":{"code":403,"message":"Permission denied."}}`. Firebase Storage SDK классифицирует ответ как `storage/unauthorized`. CORS preflight с origin Staging вернул HTTP 200. |
| Cloud Logging | Для обеих неуспешных попыток отсутствуют вызовы `executeCanonicalCommand`, `protectedImages`, `optimizeImage` и записи Storage Audit Logs в проверенных временных окнах. Новый объект под `kaspi-qr/staging-admin/` не создавался. Отдельная загрузка владельцем в `19:21:21Z` создала объект, `executeCanonicalCommand` вернул HTTP 200, конфигурация достигла rev 7. Эта ревизия сохранилась после неуспешной попытки `staging-admin`. |
| Storage и роль | Опубликованные Storage Rules совпадают с репозиторием. Сервисный агент Firebase Storage имеет роли `firebasestorage.serviceAgent` и `firebaserules.firestoreServiceAgent`. `staging-admin` — активный LIVE-администратор без записи TEST actor. Hosting указывает на `ski-school-staging.firebasestorage.app`, чтение текущего QR через Firebase Storage вернуло HTTP 200 `image/png`. |

**Причина на уровне интеграции.** Прямая запись из браузера в Firebase Storage отклоняет активного `staging-admin` до сохранения Kaspi. Учётка провела свежий вход после отметки отзыва сессий, а канонические административные команды ранее работали. Ответ Storage не раскрывает конкретный предикат Rules. Не установлено, отклонена ли проверка времени аутентификации или другая часть вычисления Storage Rules. Клиентская валидация, Runtime SA Functions и сохранение настроек не участвовали в отказе POST.

**Исправление.** Форма отправляет QR через существующую функцию `protectedImages`. Сервер проверяет Firebase ID token с учётом отзыва, активного LIVE-администратора, политику сессий и TOTP, совпадение владельца пути и исключение TEST actor. Создание объекта сохраняет ограничение PNG/JPEG/WebP меньше 5 МБ, проверку содержимого и защиту от перезаписи. Публикация остаётся за `save_kaspi_configuration`. На загрузку приходятся адресные проверки аккаунта и TEST actor при авторизации и перед сохранением, плюс действующие ограничения частоты и объёма `protectedImages`. Новых запросов в фоне или сканирований нет.

**Статус проверки.** Целевые unit-проверки 44/44, проверки Firestore/Auth/Storage Emulator 3/3, типизация и сборки прошли. Браузерный регрессионный тест 1/1 прошёл на `demo-ski-school-e2e`. Он подтвердил загрузку, замену без смены получателя и отображение нового изображения после перезагрузки в обеих ролях. Обёртка Firebase CLI вернула код 1 при остановке после успешных assertions, зависший браузерный запуск остановлен после записи результата `passed`. Независимый review без блокирующих замечаний. `graphify update .` выполнен. Код и тесты в коммите `5da87e6c`. Проверка нового пути в Staging ожидает разрешения на deployment. K1–K4 не повторялись. Production, IAM, Rules и конфигурация Staging в рамках исправления не менялись.

**Deployment scope по текущему diff.** Functions — `protectedImages`. Hosting — YES. Firestore Rules, Storage Rules, Indexes, Migration, Settings и Schedulers — NO. При отдельном разрешении сначала обновить `protectedImages` в `ski-school-staging`, затем Hosting, после чего повторить проверку QR через панель `staging-admin` и кабинет клиента.

### Выпуск в Staging

Целевой выпуск разрешён отдельно. Чистый checkout зафиксирован на `5da87e6c2dcbded60c044a55288d3742fd21d78b`. Сборка Staging прошла с `dirty: false` и `firebaseProjectId: ski-school-staging`. Для точного SHA запущен CI из ветки `codex/ca-launch-02b-kaspi-qr`. [Запуск GitHub Actions](https://github.com/Frik580/SkiAcademy_DB/actions/runs/50375103183)

До выпуска `protectedImages` обслуживается ревизией `protectedimages-00011-lav`, Hosting — сборкой `b55ed27f`. Зафиксированы ревизии 66 других Functions. Исходная конфигурация Kaspi в Staging — rev 7, `enabled: true`, срок заявки 30 минут.

### Provenance выпуска · проверено 19.12.2026

Проверка выполнена только чтением. `main` и `origin/main` совпадают на `2d63882bdba30ccaf3d29b9f1be1350fd72338c4`, merge PR #259 с родителями `5827f45a` и `5da87e6c`. Дерево `2d63882b` совпадает с деревом `5da87e6c`, `git diff` пустой. CI PASS для `5da87e6c` (workflow_dispatch, ветка `codex/ca-launch-02b-kaspi-qr`) и для `2d63882b` на `main`.

| Компонент | Staging `ski-school-staging` | Production `ski-school-8f3ca` |
| --- | --- | --- |
| Hosting `build-info.json` | `2d63882b`, `dirty: false`, сборка `2026-12-18T20:49:52Z`, release `72fbbad3e09545b7` в `20:50:26Z` | `2e787bea`, сборка `2026-12-17T12:31:37Z`. Исправления нет |
| `protectedImages` | `protectedimages-00013-tux`, `commit_sha=2d63882b`, `commit_dirty=false`, 100% трафика. Предыдущая `protectedimages-00012-qeb` из `5da87e6c` в `20:02:45Z` | Не проверялся и не менялся |
| Остальные Functions | Все 67 Functions помечены `commit_sha=2d63882b`, обновлены в `20:45–20:47Z`. Фактический объём выпуска шире заявленного scope «`protectedImages` + Hosting», но код совпадает с принятым деревом | Не менялись |
| `payment_configuration/kaspi_manual` | rev 9, `enabled: true`, обновлён в `20:58:54Z`. Rev 7 → 9 соответствует загрузке и замене QR при приёмке | HTTP 404 |

Firestore Rules, Storage Rules, Indexes, IAM и Deploy Guard в рамках CA-LAUNCH-02B не изменялись.

### Приёмка в Staging · OWNER_CONFIRMED · 19.12.2026

Ручную приёмку выполнил владелец. Результаты зафиксированы со слов владельца, агент их не воспроизводил.

| Проверка | Результат |
| --- | --- |
| CI | PASS · OWNER_CONFIRMED, совпадает с GitHub Actions для `5da87e6c` и `2d63882b` |
| Вход в панель администратора | PASS · OWNER_CONFIRMED |
| Загрузка Kaspi QR | PASS · OWNER_CONFIRMED |
| Замена Kaspi QR | PASS · OWNER_CONFIRMED |
| Актуальный QR в кабинете ученика | PASS · OWNER_CONFIRMED |
| Regression smoke | PASS · OWNER_CONFIRMED |

**OBS-02B-01 · React `removeChild` · не устранено, причина не установлена.** В ходе CA-LAUNCH-02B ранее возникла ошибка React `removeChild`. Последующий regression smoke прошёл. Первопричина не установлена, исправление не вносилось, поэтому считать ошибку устранённой нельзя. Частая причина этого класса ошибок — изменение DOM вне React, например автоперевод страницы браузером или расширения. Для этого случая гипотеза не проверялась. Блокером не считается. При повторении нужно сохранить маршрут, действия, браузер, расширения, состояние автоперевода и стек из консоли.

## CA-LAUNCH-03B · выпуск в Production · 19.12.2026

**VERDICT: DONE (технически).** Исправление загрузки Kaspi QR работает в Production на обеих поверхностях.

| Компонент | Факт | Как выпущено |
| --- | --- | --- |
| Functions | 67/67 на `18d3bb88` (содержит `5da87e6c`). `protectedImages` → `protectedimages-00002-qas`, 100% трафика, Ready с `2026-12-18T22:00:14Z` | Штатный guard, внешний approval (план 03A) |
| Hosting | `ski-school-8f3ca`, `carveacademy`, `carve.academy`: `build-info` = `20e9e023`, `dirty: false`, сборка `2026-12-19T00:04:13Z`. Versions `a99d8aca7cd17e6a` и `17099382f3c2ef9e` | Первый выпуск через CA-OPS-01 `deploy:prod`, release `20261219T000211Z-20e9e023`, scope `release`, фаза только `hosting` |
| Rules, Indexes, IAM, Schedulers, Migration | Не менялись: rulesets `5ab4fad0…` и `64243e45…` прежние | — |

**CA-OPS-01 release `20261219T000211Z-20e9e023`.** План: Functions SKIP 67 по fingerprint, Hosting DEPLOY. Подтверждение `DEPLOY` владельцем в `00:02:30Z`. Фазы preflight → build → hosting → verify → clone → verify прошли к `00:07:24Z`. Итог журнала `DEPLOYED_AND_VERIFIED`, problems пусто. Smoke HTTP 200 на трёх адресах. Окно наблюдения: новых `ERROR+`/5xx 0, до выпуска 0. Предыдущий запуск `20261218T235725Z` остановлен до подтверждения: в журнале только план, `latest` не перемещён. Evidence лежат вне репозитория в `~/.carve-release/ski-school-8f3ca/releases/`.

**OBS-03B-01 · косметика журнала.** Промежуточная запись `phase-verified` содержит `status: VERIFICATION_FAILED`, `failedPhase: verify:clone`. Это маркер, который `deploymentRelease.mjs` выставляет перед gate и не сбрасывает в снимке. Gate прошёл, так как `verify:clone` попал в `completed`, а итог `DEPLOYED_AND_VERIFIED`. Сбоя нет, при разборе журналов ориентироваться на запись `result`.

### Production read-only · 19.12.2026 ~12:20Z

| Проверка | Результат |
| --- | --- |
| `deploy:prod:plan` от `20e9e023` | `NO_CHANGES`, risk NONE: Functions SKIP 67, Hosting NONE, Rules NONE, Indexes 0/0 |
| Cloud Logging с `2026-12-19T00:00Z` | `ERROR+` 0, HTTP 5xx 0 |
| Accounts / Participants / Instructors / Courses | 5 / 7 / 3 / 8, без изменений с 17.12 |
| Bookings / Enrollments / Payments / `payment_requests` / Attendance / AdminIssues / Notifications | все 0 |
| MonetaryEvents / Domain Outbox | 1 (TEST seed) / 2 (исторические pending) |
| Instructors с `linkedAccountId` | 1 из 3 (TEST-пара), B2 открыт |
| `payment_configuration/kaspi_manual` | 404, B4 открыт |

Читались только `count()`, build-info, plan и метаданные revision. Персональные данные не читались, записей не было.

### B4 · что осталось

Технических препятствий нет. Настройку выполняет владелец по [03A §11](ca-launch-03a-production-release-readiness.md#11-процедура-b4--создание-kaspi_manual-через-панель), так как нужен вход администратора с TOTP и реальные реквизиты. После шага 7 агент проверяет только чтением: `kaspi_manual` существует, `enabled: true`, `revision` 2, `qrStoragePath` начинается с `kaspi-qr/`, `payment_requests` = 0, без новых 5xx в `protectedImages` и `executeCanonicalCommand`. B4 закрывается по этим результатам и подтверждению владельца, что в кабинете ученика показан актуальный QR.

### Полный платёжный цикл в Production · подготовлено, не выполнялось

Требует отдельного разрешения владельца на реальные денежные операции. Предусловия: B4 закрыт. Для P2 нужен B2. Сумма — минимальная, которую выберет владелец. Плательщик — собственный аккаунт владельца, деньги владельца. Банковские ссылки в документацию не вносятся, фиксируются только идентификаторы заявок и событий.

| Шаг | Действие | Ожидаемая сверка (только чтение) |
| --- | --- | --- |
| P1 · пополнение | Кабинет ученика → пополнение Wallet → заявка → реальный перевод по QR → «Я оплатил». Администратор находит поступление в выписке Kaspi Business и подтверждает его с банковской ссылкой | Заявка `confirmed`, Wallet +сумма, ровно один `wallet_credit`. Повторное подтверждение той же ссылки отклоняется |
| P2 · оплата урока с Wallet | Бронь индивидуального занятия у привязанного инструктора (после B2) больше чем за 24 часа | Booking `confirmed`, Payment `paid`, один `booking_charge` |
| P3 · отмена и возврат в Wallet | Клиент отменяет бронь до окна 24 часа | Booking `cancelled`, Payment `refunded`, один `refund_to_wallet`, вклад в выручку 0 |
| P4 · внешний возврат | Администратор: `require_refund` по заявке P1 → реальный возврат в Kaspi Business → `record_refund` с фактической ссылкой | Заявка `refunded`, Wallet −сумма, один `manual_external_refund`. Итог Wallet = исходный |
| P5 · фон | Два цикла планировщиков после последней операции | HTTP 200, `ERROR+`/5xx 0, по одному MonetaryEvent на каждое движение |

Если B2 не закрыт к моменту проверки, P1 и P4 можно выполнить отдельно: они не зависят от инструктора. Тогда P2–P3 проверяются на первом согласованном занятии.

### Оставшиеся действия до коммерческой готовности

| Пункт | Действие | Кто |
| --- | --- | --- |
| B4 | Настройка Kaspi по 03A §11, затем read-only проверка | владелец, затем агент |
| B2 | Выбрать LIVE-инструктора (одного или больше). Инструктор регистрируется на `carve.academy`. Передать пару «карточка → аккаунт» по защищённому каналу. Агент проверяет пару чтением. Администратор выполняет `link_account_instructor_catalog` в панели. Инструктор подтверждает своё расписание (03A §13) | владелец, инструктор, агент |
| D1 | Выбрать (а) запуск без email с ответственным и SLA звонка гостю или (б) провайдер отдельной задачей | владелец |
| D2 | Подтвердить окно 24 часа и полный возврат, правило поздней отмены, неявки, отмены по погоде или по вине школы, срок внешнего возврата гостям, правила для курсов. Агент сверяет текст для клиентов с поведением системы | владелец, затем агент |
| D4 | Утвердить 4 active курса (даты CourseDay, цены KZT, вместимость, инструктор), тарифы уроков и доплату за участника, `starter_credit = 0`, судьбу трёх курсов старого формата. Правки через панель | владелец |
| Цикл | Разрешение на P1–P5 и выбор суммы | владелец |

## Можно отложить до начала работы с клиентами

- Три LIVE-курса старого формата (скрыты, не мешают).
- Две исторические pending outbox records (не обрабатываются, не мешают).
- Email-провайдер, если выбран вариант D1 (а).
- Self-service привязка гостевой брони к аккаунту в UI (серверная команда есть, 07G backlog).
- OBS-07G-03…08, OBS-01: roster завершённого курса, единичный 503, кэш SPA, косметика UI.
- Автоматическое начисление выручки за курсы (D3).
- App Check (P2).
- OBS-02B-01: разовая ошибка React `removeChild` в Staging, причина не установлена.
- Живая проверка funded-pending recovery и изменения Payment после completion (в 07G приняты с WAIVER).

## Server impact

Эта документационная правка: Functions — NO. Hosting — NO. Rules — NO. Indexes — NO. Migration — NO. Settings — NO. Schedulers — NO.

Выпуск Hosting и Functions выполнен в CA-LAUNCH-03B, повторный deploy не нужен (`deploy:prod:plan` = `NO_CHANGES`). Осталось Settings/manual setup — **YES**: Kaspi config в Production (B4) и привязка инструкторов (B2), по отдельному разрешению.
