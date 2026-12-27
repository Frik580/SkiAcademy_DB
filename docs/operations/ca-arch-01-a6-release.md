# CA-ARCH-01 A6 — выпуск Rules и индексов

Статус: **выпущено на Staging 27.12.2026, `a78658ae`; [приёмка закрыта](#итоги-staging-27122026)**. **В Production с 27.12.2026**, `702efb25`: [итоги](#итоги-production-27122026). Обычный клиент в Production не проверен вручную. План: [CA-ARCH-01, раздел A6](../architecture/ca-arch-01-test-sessions-retirement.md#a6-rules-и-индексы). Раннер: [CA-OPS-01](ca-ops-01-production-release.md).

## 1. Что выпускается

| Объект                           | Изменение                                              |
| -------------------------------- | ------------------------------------------------------ |
| Firestore Rules, Storage Rules   | YES                                                    |
| Индексы                          | удаление: 13 на Staging, 10 в Production; создания нет |
| Functions, Hosting               | NO                                                     |
| Данные, Settings, Scheduler, IAM | NO                                                     |

Rules и индексы не зависят друг от друга и выпускаются отдельно: сначала Rules, потом индексы.

## 2. Rules

**Удалено:** чтение `test_actors`, назначений и сессий; доступ TestActor к своему профилю, кошельку, уведомлениям, выручке, назначению и сигналам `client_read_runtime/test/…`.

**Как закрыты TEST-записи теперь**

| Что вернулось из старой копии                           | Чем закрыто                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| Аккаунт с `dataScope: test`, сессией или неверным scope | не считается активным аккаунтом ни в одном правиле                       |
| TEST-запись в общей коллекции                           | `isLiveResource` для записи: её не видят владелец, администратор и гость |
| Реестр, назначения, сессии, TEST-сигналы и выручка      | правил для этих путей нет, действует общий запрет                        |
| Файлы `test-sessions/` и `test-actors/`                 | общий запрет Storage; отдельные строки были его повтором                 |

Роли, владение, приватность и запись для LIVE не менялись. Отсутствие `dataScope` по-прежнему означает LIVE.

**Единственное ослабление.** Раньше Rules отказывали и аккаунту с записью в `test_actors`, даже если его профиль отмечен LIVE или профиля нет. Теперь решает только профиль, как на сервере с A5. Оба прежних TestActor отмечены `dataScope: test`, поэтому после восстановления базы им отказано. Их аккаунты Firebase Auth удалены.

**Чего Rules не закроют.** До A3 три фото TEST-участников лежали в обычной папке `participant-avatars/`, она открыта для чтения по точному пути. Если восстановить старую копию Storage, эти файлы нужно удалить отдельно: по пути их не отличить от LIVE. Это часть [обязательной проверки после восстановления](../audits/CA-SEC-07E-disaster-recovery.md#обязательная-проверка-старых-test-данных-после-восстановления).

## 3. Индексы

Проверены все 17 индексов с `dataScope` или `testSessionId`.

**Оставить 4: их используют рабочие запросы**

| Индекс                                                         | Запрос                                                         |
| -------------------------------------------------------------- | -------------------------------------------------------------- |
| `participant_progress`: `dataScope, levelState.request.status` | заявки на уровень, `participantProgressReadModels.ts`          |
| `attendance`: `subject.courseId, dataScope`                    | вычитание TEST из посещаемости, `readModelRequestContext.ts`   |
| `course_enrollments`: `courseId, dataScope`                    | вычитание TEST из числа зачислений, `adminCourseReadModels.ts` |
| `course_enrollments`: `courseId, dataScope, lifecycle.status`  | то же для активных зачислений                                  |

**Удалить 13, все с `testSessionId`.** Доказательство:

1. Ни один запрос в Functions, клиенте и скриптах не фильтрует и не сортирует по `testSessionId`. Запросы, где имя поля приходит переменной, проверены отдельно: списки допустимых полей его не содержат.
2. Составной индекс содержит только документы, где есть все его поля. У LIVE-записей `testSessionId` нет, значит, такой индекс не может обслужить LIVE-запрос.
3. Записей с `testSessionId` в корневых коллекциях 0 на Staging. В Production их две, обе в журнале `admin_maintenance_events`, у которого этих индексов нет.

| Коллекция              | Поля                                                                                  | Production     | Staging        |
| ---------------------- | ------------------------------------------------------------------------------------- | -------------- | -------------- |
| `participant_progress` | `dataScope, testSessionId, levelState.request.status`                                 | `CICAgNjrvIMK` | `CICAgPiB5pcK` |
| `attendance`           | `subject.courseId, dataScope, testSessionId`                                          | `CICAgNir940K` | `CICAgLiT_JAK` |
| `admin_issues`         | `subjectRef.enrollmentId, dataScope, testSessionId`                                   | `CICAgJiljJcK` | `CICAgJiH2JAK` |
| `course_enrollments`   | `courseId, dataScope, testSessionId, lifecycle.status`                                | `CICAgJjmnIgK` | `CICAgPj-z4oK` |
| `course_enrollments`   | `dataScope, testSessionId, lifecycle.status` + U                                      | `CICAgNja0ogK` | `CICAgPjC4pEK` |
| `course_enrollments`   | `courseId, dataScope, testSessionId, lifecycle.status` + U                            | `CICAgJilmo4K` | `CICAgOi39IkK` |
| `course_enrollments`   | `attribution.bookingOrigin, lifecycle.status, dataScope, testSessionId` + U           | `CICAgLjyrJEK` | `CICAgLjRh4oK` |
| `course_enrollments`   | `courseId, attribution.bookingOrigin, lifecycle.status, dataScope, testSessionId` + U | `CICAgPiftYMK` | `CICAgPjC4pEJ` |
| `course_enrollments`   | `lifecycle.status, dataScope, testSessionId` + U                                      | `CICAgPi97okJ` | `CICAgPjC9ogK` |
| `course_enrollments`   | `courseId, lifecycle.status, dataScope, testSessionId` + U                            | `CICAgPifq5IK` | `CICAgOi36pgK` |
| `notifications`        | `dataScope, testSessionId, userId, timestamp ↓`                                       | нет            | `CICAgPiB8Y4K` |
| `notifications`        | `dataScope, testSessionId, userId, timestamp ↑`                                       | нет            | `CICAgPjCqZkK` |
| `activity_logs`        | `dataScope, testSessionId, userId, timestamp ↓`                                       | нет            | `CICAgLjIpIcK` |

U — `updatedAt.seconds ↓, updatedAt.nanoseconds ↓, enrollmentId`.

> **Номера индексов нельзя переносить между проектами.** `CICAgLjIpIcK` на Staging удаляется, а в Production это рабочий индекс `course_enrollments` (`courseId, dataScope, lifecycle.status`).

Было 73 на Staging и 70 в Production, станет **60 и 60, составы одинаковые**. Реестр `testOnlyIndexes.json` теперь пуст, защита раннера от публикации TEST-индексов осталась.

## 4. Критерии готовности вместо недельного ожидания

Предложение владельца от 27.12.2026. Утверждается вместе с разрешением на выпуск.

| №   | Критерий                                                    | Состояние 27.12.2026                                                                              |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | Все 67 Functions работают на коде A5                        | да: `b0619a7e` и `c6709fc4`, исходники Functions в них и в `main` совпадают                       |
| 2   | TEST-записей и реестра нет                                  | да: `dataScope: test` — 0 во всех корневых коллекциях, реестр, назначения и сессии пусты          |
| 3   | После A5 нет `FAILED_PRECONDITION`, 5xx и ошибок scope      | да: 0. На Staging 1076 успешных запросов, в Production только 68, поэтому главный довод — Staging |
| 4   | Действующие Rules и индексы совпадают с репозиторием до A6  | да, в обоих проектах; все индексы `READY`                                                         |
| 5   | Прежние тесты на новых Rules падают только в TEST-сценариях | да: 13 падений, все о TestActor; остальные 219 прошли                                             |
| 6   | CI коммита A6                                               | да: успешен на `a9845580` и `a78658ae`                                                            |
| 7   | Приёмка Staging, разделы 5 и 6                              | закрыта 27.12.2026, регрессий нет; погода подтверждена только автотестами                         |
| 8   | Отдельное разрешение владельца на Production                | да, 27.12.2026: оба выпуска запустил владелец                                                     |

## 5. Совместимость с 67 Functions

- Functions обращаются к Firestore и Storage через Admin SDK, Rules на них не действуют. Клиентского SDK в их коде нет.
- Исходники Functions не менялись, повторный выпуск не нужен.
- Все запросы с `dataScope` сохраняют свои индексы.
- Hosting `b0619a7e` читает напрямую только LIVE-пути. Они сохранены.

Поэтому Rules и индексы можно выпускать и откатывать без Functions и Hosting.

## 6. Staging

1. Rules:

   ```powershell
   npx firebase deploy --project staging --only firestore:rules,storage
   ```

2. Приёмка Rules по таблице ниже.
3. Индексы. Команда покажет лишние индексы и спросит об удалении. Соглашаться, только если их **ровно 13 и в каждом есть `testSessionId`**. Флаг `--force` не использовать.

   ```powershell
   npx firebase deploy --project staging --only firestore:indexes
   ```

4. Повторить строки 4 и 5 таблицы и проверить журналы.

| №   | Проверка                                                          | Ожидание                              |
| --- | ----------------------------------------------------------------- | ------------------------------------- |
| 1   | Гость: главная, карточка курса                                    | открываются                           |
| 2   | Регистрация и первый вход                                         | профиль создаётся                     |
| 3   | Клиент: профиль, кошелёк, уведомление прочитано и удалено, чат    | работают                              |
| 4   | Тренер: выручка, чат, список участников                           | работают, сумма прежняя               |
| 5   | Администратор: пять вкладок, **список курсов, заявки на уровень** | счётчики зачислений прежние           |
| 6   | Администратор: логотип уровня и QR                                | загружаются                           |
| 7   | Чужие кошелёк, профиль и чат                                      | отказ                                 |
| 8   | Журналы                                                           | нет `FAILED_PRECONDITION` и новых 5xx |

### Итоги Staging, 27.12.2026

Время UTC. Коммит `a78658ae`, его файлы совпадают с `a9845580`; CI успешен на обоих.

| Шаг     | Время    | Результат                                                                                              |
| ------- | -------- | ------------------------------------------------------------------------------------------------------ |
| Rules   | 06:16:50 | наборы `05a267bd` (Firestore) и `10f58abd` (Storage), содержимое совпадает с репозиторием              |
| Индексы | 06:20:03 | удалены 13 по номерам из раздела 3; осталось 60, все `READY`, состав совпадает с репозиторием, новых 0 |

Индексы удалены через Firestore Admin API по списку номеров, а не командой выше: так нельзя затронуть лишние. Вопреки порядку раздела, это сделано до приёмки под ролями; запросы проверялись уже без этих индексов. Functions и Hosting не выпускались.

| Проверка                            | Результат                                                                                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Гость                               | PASS: главная и публичные сигналы открыты; 14 закрытых путей Firestore и 4 папки Storage, включая TEST, — 403                                                                                                                 |
| Администратор, пять вкладок         | PASS: планер, 5 активных курсов со счётчиком мест 7/28, люди, финансы, система                                                                                                                                                |
| Заявки на уровень                   | PASS: запрос выполняется, заявок нет                                                                                                                                                                                          |
| Администратор, прямые запросы       | PASS: свой профиль, кошелёк, профиль клиента и журнал ошибок доступны; чужой кошелёк, списки, реестр и TEST-пути — 403                                                                                                        |
| Рабочее место тренера               | PASS под `staging-admin`, у которого есть роль тренера: выручка 130 000 ₸, занятия, назначенный курс                                                                                                                          |
| Файлы                               | PASS: действующий QR и логотип уровня открываются; TEST-папки, вложения чата и запись фото участника — 403                                                                                                                    |
| Загрузка логотипа уровня            | PASS: владелец загрузил файл в 07:04:05 на Rules A6, увидел логотип и убрал его из настроек. У `staging-admin` отказ 403, на прежних Rules такой же, см. ниже                                                                 |
| Журналы                             | PASS: 2193 успешных запросов; `FAILED_PRECONDITION`, 4xx, 5xx и ошибок нет                                                                                                                                                    |
| Клиент `Tester-two`, доступ         | PASS: свой профиль, кошелёк и сигналы открыты; 17 чужих, общих и TEST-путей — 403; `/admin` и `/instructor` возвращают в кабинет                                                                                              |
| Клиент, файлы                       | PASS: действующий QR открывается; неиспользуемый QR, чужой чат и TEST-папки — 403                                                                                                                                             |
| Клиент, кабинет                     | PASS: четыре участника, история, занятия, чат прошедшего занятия, форма записи со свободным временем                                                                                                                          |
| Тренер `staging-instructor`, доступ | PASS: свой профиль и своя выручка открыты; чужая выручка, профили, кошелёк, списки и TEST-пути — 403; `/admin` возвращает на рабочее место                                                                                    |
| Тренер, работа                      | PASS: выручка 2 ₸, 3 занятия, 2 назначенных курса, участники дня, чат, оценка навыков; посещаемость не менялась                                                                                                               |
| Файлы чата                          | PASS: 7 настоящих вложений напрямую — 403 и тренеру, и гостю; в чате своего занятия тренер видит вложение, его выдаёт сервер                                                                                                  |
| Рекомендации, «Требует внимания»    | PASS: у `child1` есть карточка и открывается рекомендация, у остальных участников её нет                                                                                                                                      |
| Достижения за сегодня               | PASS: показаны только у `Tester-two`                                                                                                                                                                                          |
| Ближайшее занятие                   | PASS: запись `Tester-two` на 30.12 12:00 за 1 ₸ появилась в кабинете                                                                                                                                                          |
| Перенос, отмена                     | PASS: перенос на 31.12 09:00 сохранён в `Asia/Almaty` (04:00 UTC); после отмены баланс вернулся к 2 815 001 ₸. Перенос из часового пояса Нью-Йорка — только автотест                                                          |
| Погода                              | **вручную не проверено**: карточка видна только в день занятия; автотест прошёл                                                                                                                                               |
| Часовой пояс школы                  | PASS: `staging-admin` сохранил `UTC`, форма записи сразу показала UTC; возвращён `Asia/Almaty`. Раньше поля `timeZone` в `resort_data/config` не было и действовало то же значение по умолчанию; остальные поля не изменились |

**Отказ `staging-admin`.** Его прямая запись логотипа и QR в Storage отклоняется, у владельца загрузка работает. Для сравнения на Staging с 06:24:26 до 06:26:12 стоял прежний набор `3785c4d8`: ответы те же, значит, это не A6. Тот же отказ описан [19.12.2026](ca-launch-02-commercial-readiness.md), тогда QR перевели на `protectedImages`. Логотип уровня по-прежнему загружается напрямую. **Причина найдена:** после отзыва сессий Storage Rules отказывают администратору и при новом входе. Дефект старый, приёмку A6 не держит, исправление — отдельная задача [CA-SEC-08](storage-admin-session-auth-time.md).

**Прочтение и удаление уведомлений: PASS.** `Tester-two` отметил своё уведомление прочитанным, счётчик в кабинете сменился с 3 на 2, затем удалил его. Изменить текст нельзя, чужое уведомление и гостевой доступ — 403, остальные семь не изменились. Запросы отправлены напрямую от имени клиента, сами кнопки на Staging не нажимали. Код кнопок A6 не менял, 32 связанных теста приложения прошли, Rules на Staging с тех пор те же.

**Регистрация нового пользователя и первый вход: PASS, OWNER_CONFIRMED 27.12.2026.** Отдельно проверен первый вход в 07:37 UTC: профиль и участник созданы, роль `user`, область `live`, кабинет открылся; чужие профиль и кошелёк, списки и служебные данные — 403. Аккаунт этого входа создан в Firebase Auth 20.12.2026; аккаунтов с датой 27.12.2026 в проекте нет. Пока профиль создавался, сервер пять раз ответил 403; такие ответы были и до A6, Functions A6 не меняет.

**Итог: приёмка A6 на Staging закрыта 27.12.2026, регрессий нет.** С 06:16:45 UTC в журналах нет `FAILED_PRECONDITION`, 5xx и ошибок. Действующие Rules совпадают с `a78658ae`, индексов 60, все `READY`.

## 7. Production

**Меняется:** Firestore Rules, Storage Rules, удаляются 10 TEST-индексов. **Не меняется:** Functions, Hosting, IAM, данные, Settings, Scheduler.

### Проверено до выпуска, 27.12.2026, только чтение

| Проверка                    | Результат                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| План Rules на `a78658ae`    | `READY`: `firestore`, затем `storage`; Functions и Hosting не трогает, подтверждение `DEPLOY`                     |
| План индексов на `a78658ae` | `READY`: создать 0, удалить 10; подтверждения `DEPLOY` и `DELETE 10 INDEXES`                                      |
| Действующие Rules           | `69583cf9` и `64243e45`, совпадают с репозиторием до A6                                                           |
| Индексы                     | 70, все `READY`; 60 нужных на месте, 10 лишних, все с `testSessionId`, номера совпали со списком                  |
| Отметка отзыва сессий       | нет ни у одного из двух администраторов, [CA-SEC-08](storage-admin-session-auth-time.md) их сейчас не затрагивает |

### До выпуска

- Разрешение владельца на Production.
- Чистый checkout `a78658ae`, CI на нём успешен:

  ```powershell
  git switch --detach a78658ae
  ```

### Порядок

Документы можно слить в `main` до выпуска: выпускается всё равно `a78658ae`.

1. План. Он только читает; ожидаются фазы `firestore` и `storage`, Functions — 67 `SKIP`, индексов вне репозитория — 10:

   ```powershell
   npm run deploy:prod:plan
   ```

2. Rules, подтверждение `DEPLOY`:

   ```powershell
   npm run deploy:rules:prod
   ```

3. Записать id выпуска Rules, он нужен для отката. Приёмка только чтением:
   - гость открывает главную и карточку курса;
   - клиент видит профиль, кошелёк, чат и уведомления;
   - тренер видит выручку и список участников;
   - администратор открывает пять вкладок, список курсов и заявки на уровень;
   - чужой кошелёк, профиль и чат закрыты;
   - в журналах нет `FAILED_PRECONDITION` и новых 5xx.

   При отказе обычному пользователю сразу откатить Rules по разделу 8 и к индексам не переходить.

4. План удаления индексов. Ожидается `DELETE 10 INDEXES` и ни одного создания:

   ```powershell
   node --use-system-ca scripts/productionDeploy.mjs plan --scope indexes --allow-index-deletion "projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgPi97okJ,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgPiftYMK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/participant_progress/indexes/CICAgNjrvIMK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgJjmnIgK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgNja0ogK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/attendance/indexes/CICAgNir940K,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgJilmo4K,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgLjyrJEK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgPifq5IK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/admin_issues/indexes/CICAgJiljJcK"
   ```

5. Удаление, подтверждения `DEPLOY` и `DELETE 10 INDEXES`:

   ```powershell
   node --use-system-ca scripts/productionDeploy.mjs indexes --allow-index-deletion "projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgPi97okJ,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgPiftYMK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/participant_progress/indexes/CICAgNjrvIMK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgJjmnIgK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgNja0ogK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/attendance/indexes/CICAgNir940K,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgJilmo4K,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgLjyrJEK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/course_enrollments/indexes/CICAgPifq5IK,projects/ski-school-8f3ca/databases/(default)/collectionGroups/admin_issues/indexes/CICAgJiljJcK"
   ```

6. Итог — `DEPLOYED_AND_VERIFIED`, 60 индексов, все `READY`. Открыть список курсов и заявки на уровень.

Шаги 4 и 5 можно отложить: без явного списка раннер лишние индексы не трогает и выпуски не блокирует.

### Итоги Production, 27.12.2026

Время UTC. Выпущен `702efb25`: от `a78658ae` он отличается только документами, CI успешен. Оба выпуска запустил владелец.

| Выпуск                               | Время             | Результат                                                                                                              |
| ------------------------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Rules, `20261227T081608Z-702efb25`   | 08:17:34–08:34:35 | `DEPLOYED_AND_VERIFIED`, наблюдение 15 минут. Наборы `4bf6856a` (Firestore, 08:19:00) и `0194cd6c` (Storage, 08:19:15) |
| Индексы, `20261227T104035Z-702efb25` | 10:40:59–11:12:47 | `DEPLOYED_AND_VERIFIED`, наблюдение 30 минут. Удалены 10, создано 0                                                    |

Functions, Hosting, IAM и бизнес-данные не менялись.

| Проверка                            | Результат                                                                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rules                               | PASS: содержимое совпадает с `702efb25`                                                                                                                     |
| Гость                               | PASS: главная, карточка курса, QR и общие картинки открыты; профили, кошелёк, платежи, журналы и файлы чата — 403                                           |
| Администратор                       | PASS до удаления индексов: пять вкладок, 2 активных курса, заявки на уровень; списки пользователей, занятий и платежей напрямую — 403                       |
| Тренер                              | PASS под администратором, у которого есть роль тренера: выручка и 2 назначенных курса. Отдельного тренера без прав администратора в Production нет          |
| Обычный клиент                      | **в Production вручную не проверено**. Решение владельца от 27.12.2026: достаточно приёмки тех же Rules на Staging                                          |
| Чат, уведомления, участники занятий | **проверить не на чем**: занятий, записей и уведомлений в Production нет                                                                                    |
| TEST-данные                         | PASS: `dataScope: test` — 0, TEST-файлов нет, прежние пути закрыты гостю и администратору. Два старых события остаются в `admin_maintenance_events`         |
| Индексы                             | PASS: 60, все `READY`, состав совпадает с репозиторием и Staging                                                                                            |
| LIVE-запросы                        | PASS: 28 форм запросов к четырём затронутым коллекциям. До удаления ни одна не использовала эти 10 индексов, после удаления все 28 выполнились в Production |
| Экраны после удаления индексов      | администратор не входил, вкладки повторно не открывали; их запросы выполнены напрямую                                                                       |
| Журналы                             | PASS с 08:19: `FAILED_PRECONDITION`, 4xx, 5xx и ошибок сервера нет                                                                                          |

Во время приёмки приложение записало в `error_logs` 16 отчётов: 12 ждали отправки в браузере с 25.12.2026, 4 появились при обрыве четырёх соединений. После перезагрузки страницы новых не было. К Rules они не относятся.

## 8. Откат

| Что     | Production                                                                                                                          | Staging                                              | Время                     |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------- |
| Rules   | `npm run deploy:prod:rollback -- --release 20261227T081608Z-702efb25`, прежние наборы `69583cf9` (Firestore) и `64243e45` (Storage) | команды ниже, прежние наборы `49537608` и `3785c4d8` | вступает в силу за минуты |
| Индексы | вернуть `firestore.indexes.json` коммитом, затем `npm run deploy:indexes:prod`                                                      | команды ниже                                         | строятся заново           |

Staging, из отдельного чистого checkout `7b35475d` (последний коммит до A6). **`--project staging` обязателен: без него Firebase CLI работает с Production**, это проект по умолчанию.

```powershell
npx firebase deploy --project staging --only firestore:rules,storage
```

```powershell
npx firebase deploy --project staging --only firestore:indexes
```

Откат индексов не срочный: от удаляемых 13 не зависит ни один запрос. Раннер `deploy:prod:rollback` индексы не восстанавливает. Без `--release` он берёт последний выпуск, а после раздела 7 это выпуск индексов, поэтому id выпуска Rules нужно записать.

**Откатывать Rules**, если обычный пользователь получает `permission-denied` на свой профиль, кошелёк, чат или уведомления. **Возвращать индекс**, если в журнале появился `FAILED_PRECONDITION`: сообщение называет нужный индекс.

## 9. Проверено локально, 27.12.2026

| Набор                                      | Результат                      |
| ------------------------------------------ | ------------------------------ |
| Firestore Rules                            | 177 из 177                     |
| Storage Rules и интеграционные             | 63 из 63                       |
| Backend на эмуляторах                      | 711 из 711                     |
| Сброс данных                               | 66 из 66                       |
| Юнит: приложение, Functions, shared-domain | 4332, 1757 и 463, без падений  |
| lint, `tsc`, контракты, реестр тестов      | без ошибок                     |
| Сборка и начальная загрузка                | 241,8 КиБ из 250               |
| Новые тесты на прежних Rules               | 6 падений: тесты ловят возврат |
| E2E                                        | 142 из 151, 9 падений, ниже    |

Backend шёл двумя частями на разных портах. Три теста изображений упали, когда аварийно завершился эмулятор Storage, и прошли в отдельном повторе.

Падения E2E:

- **7 сценариев** так же упали в прогоне 26.12.2026, до правок A6: `booking-reschedule-timezone`, `school-timezone-setting`, `student-cabinet-weather`, `student-latest-recommendation`, `student-needs-attention`, `student-next-session`, `student-today-achievements`. **Разобрано:** в отдельном прогоне на Rules A6 прошли все семь. Прежние падения — ожидания по времени, в четырёх сценариях из семи точка сбоя между прогонами менялась. Отказов Rules в трассах нет; единственные 403 вернула функция `chatMessagesStream`, её A6 не менял.
- **2 сценария** упали только в этом прогоне и прошли в отдельном повторе: вход через Google (`starter-credit-retirement`) и `student-mastered-today-tasks`.
- Отказов Rules (`permission-denied`) в журнале прогона нет.
