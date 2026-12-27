# CA-ARCH-01 A6 — выпуск Rules и индексов

Статус: **подготовлено 27.12.2026, не выпущено**. Коммита ещё нет, Staging и Production не менялись. План: [CA-ARCH-01, раздел A6](../architecture/ca-arch-01-test-sessions-retirement.md#a6-rules-и-индексы). Раннер: [CA-OPS-01](ca-ops-01-production-release.md).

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

**Чего Rules не закроют.** До A3 три фото TEST-участников лежали в обычной папке `participant-avatars/`, она открыта для чтения по точному пути. Если восстановить старую копию Storage, эти файлы нужно удалить отдельно: по пути их не отличить от LIVE.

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
| 6   | CI коммита A6                                               | **ждёт коммита**                                                                                  |
| 7   | Приёмка Staging, разделы 5 и 6                              | **не начата**                                                                                     |
| 8   | Отдельное разрешение владельца на Production                | **нужно**                                                                                         |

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

## 7. Production

Только после приёмки Staging и разрешения владельца. Чистый checkout коммита A6, CI успешен.

1. План. Он только читает; ожидаются фазы `firestore` и `storage`, Functions — 67 `SKIP`, индексов вне репозитория — 10:

   ```powershell
   npm run deploy:prod:plan
   ```

2. Rules, подтверждение `DEPLOY`:

   ```powershell
   npm run deploy:rules:prod
   ```

3. Приёмка только чтением: строки 1, 3–5, 7 и 8.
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

## 8. Откат

| Что     | Production                                                                                                                   | Staging                                                      | Время                     |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------- |
| Rules   | `npm run deploy:prod:rollback -- --release <id выпуска Rules>`, прежние наборы `69583cf9` (Firestore) и `64243e45` (Storage) | команды ниже, прежние наборы `49537608` и `3785c4d8` | вступает в силу за минуты |
| Индексы | вернуть `firestore.indexes.json` коммитом, затем `npm run deploy:indexes:prod`                                               | команды ниже            | строятся заново           |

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

- **7 сценариев** так же упали в прогоне 26.12.2026, до правок A6: `booking-reschedule-timezone`, `school-timezone-setting`, `student-cabinet-weather`, `student-latest-recommendation`, `student-needs-attention`, `student-next-session`, `student-today-achievements`. Причина не разбиралась. Эти сценарии ничего не доказывают об A6, их разделы нужно открыть при приёмке Staging.
- **2 сценария** упали только в этом прогоне и прошли в отдельном повторе: вход через Google (`starter-credit-retirement`) и `student-mastered-today-tasks`.
- Отказов Rules (`permission-denied`) в журнале прогона нет.
