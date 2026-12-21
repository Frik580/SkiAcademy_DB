# CA-PERF-01 — Аудит клиента

Проверен код `main` `a005936b`. Числа взяты из [baseline](ca-perf-01-baseline.md). Код не менялся.

## 1. Двойная загрузка курсов

**Не подтверждена.** На `/` и `/cabinet*` каталог загружается по сети один раз.

- [`useStoreSync`](../../src/store/useStoreSync.ts#L96) вызывает `useCourseCatalogReadSync(isPublicCatalogPath)`, а затем [`useCoursesSync(isPublicCatalogPath)`](../../src/store/useStoreSync.ts#L103).
- [`useCoursesSync`](../../src/features/courses/sync/useCoursesSync.ts) получает флаг «каталог уже загружается» и только читает store.
- Во всех 30 измеренных загрузках был ровно один POST `queryCourseCatalogReadModels`.

В `/admin` владелец чтения — `useCoursesSync`, второго запроса там тоже нет. В `/instructor` открываются две scoped-подписки, `courses` и `course_catalog_content`. Они читают страницу коллекции целиком и фильтруют курсы тренера на клиенте.

## 2. Карта запросов

Для callable браузер дополнительно отправляет OPTIONS, на сервере это отдельный запрос.

### Гость, `/`

| Порядок | Запрос | Нужен для | Замечание |
| --- | --- | --- | --- |
| 1 | HTML, CSS, один JS-файл, шрифты | всё | JS блокирует первый экран |
| 2 | `queryScopedClientDocuments` (`instructors`) | список тренеров | сырые документы, есть лишние поля |
| 2 | `queryCourseCatalogReadModels` (`public`) | карточки курсов | вместе с карточками приходят программа, FAQ и описания обоих языков |
| 2 | Firestore `Listen`: `settings`, `resort_data/config` | фильтры, hero | прямое чтение |
| 3, после тренеров | `queryInstructorReviewReadModels` (`public_summaries`) | рейтинги | лишняя последовательность |
| 3 | `Listen`: сигналы `client_read_runtime/live/collections/*` | обновления | 3 документа |
| 3 | картинки, фото, видео, погода | содержимое | после данных |

### Остальные экраны

Состав кабинетов, админ-панели и кошелька подтверждён в браузере на Staging. Остальное определено по коду.

| Экран | Основные запросы |
| --- | --- |
| Детали курса, гость | чанк и фото, без запроса данных |
| Форма записи к тренеру | чанк, цены урока, 2 × `queryInstructorOccupancyReadModels`. Для вошедшего ещё занятость участника |
| Кабинет ученика | каталог, записи на курсы, уроки, участники, прогресс, достижения, отзывы тренера, предложения и запросы изменений, каталог тренеров, рейтинги |
| Кабинет тренера | scoped `instructors`, `courses`, `course_catalog_content`, назначения, посещаемость, прогресс участников, занятость, доход |
| Админ-панель и планировщик | планировщик, уроки, записи на курсы, люди, заявки, каталог, прогресс, рейтинги, финансы по разделам |
| Кошелёк | `queryAccountWalletHistory`, Kaspi |
| Чат | `queryChatMessages` и поток `chatMessagesStream` |

### Кому нужны три проверенные функции

| Функция | Гость LIVE | Вошедший | TestActor, тренер, админ |
| --- | --- | --- | --- |
| `queryCourseCatalogReadModels` | заменяема проекцией | остаётся, scope `product` | остаётся |
| `queryScopedClientDocuments` (`instructors`) | заменяема проекцией | вошедшие берут тренеров из `queryBookingInstructorCatalogueReadModels` | остаётся |
| `queryInstructorReviewReadModels` (`public_summaries`) | заменяема проекцией | остаётся | остаётся |

## 3. Повторы, последовательность и подписки

| Проверка | Результат |
| --- | --- |
| Одинаковые параллельные запросы каталога | нет, один запрос на пользователя: [`useCourseEnrollmentReadSync`](../../src/features/course-enrollments/useCourseEnrollmentReadSync.ts) |
| Рейтинги после тренеров | подтверждено, p50 добавляет 1,2 с на десктопе: [`useBookingsSync`](../../src/features/bookings/sync/useBookingsSync.ts) |
| Ожидание авторизации | каталог стартует после `authLoading = false`. У гостя заметной паузы нет: запросы идут сразу после FCP |
| Лишние данные | каталог отдаёт детали, которые карточка не показывает. Ответ 9,8 КБ на 2 курса, проблема роста, а не текущего объёма |
| Двойная команда при входе | подтверждено в 29 загрузках из 30, оставшаяся не досмотрена до этого шага: `provision_self_participant` отправляют [`useCanonicalAccountProvisioningSync`](../../src/features/auth/sync/useCanonicalAccountProvisioningSync.ts) и [`useManagedParticipants`](../../src/features/lesson-bookings/useManagedParticipants.ts) |
| Участники после команды | список участников ждёт эту команду и приходит через 3,3–6,5 с |
| Одна функция несколько раз | на загрузку тренера 6 вызовов `queryScopedClientDocuments`, в админке 3 × `queryAdminCourseEnrollment` и 4 × `queryLessonBooking`. Сервер отвечает на них по очереди, см. [аудит сервера](ca-perf-01-server-audit.md#3а-очередь-одинаковых-запросов) |
| Потоки чата | рабочее место тренера открывает 8 потоков сразу, по одному на чат. Число растёт с числом занятий |
| Каталог там, где он не нужен | каталог курсов, тренеры и рейтинги загружаются на каждом экране кабинета и админки, включая финансы и кошелёк |
| Очистка подписок | [`scopedClientDocuments`](../../src/lib/canonical/scopedClientDocuments.ts), каталог и настройки возвращают `unsubscribe`. Утечек по коду не найдено |
| Два потребителя `resort_data/config` | два `onSnapshot` на один документ в [`resortService`](../../src/features/settings/resortService.ts) и [`schoolTimeZone`](../../src/features/settings/schoolTimeZone.ts), SDK объединяет одинаковые запросы |
| Отказ при записи на курс | после ошибки клиент перечитывает каталог по курсу: [`createGuestEnrollment`](../../src/features/course-enrollments/useCourseEnrollmentCommands.ts#L180) |

## 3а. App Check

[`webAppCheck`](../../src/infrastructure/firebase/webAppCheck.ts) включается, если в сборке задан ключ reCAPTCHA Enterprise. На Staging он задан, в Production нет: 0 запросов App Check за 24 загрузки.

Все запросы данных ждут токен, и функции, и Firestore. На Staging в автоматическом браузере они стартовали через 1,6–2,3 с после навигации, в Production через 0,5 с. Предел ожидания в коде — 5 с.

Автоматическому браузеру токен не выдавался (ответ 403), поэтому ожидание повторялось при каждой загрузке. Обычный браузер токен сохраняет. Две повторные загрузки в нём показали старт запросов через 0,2–0,3 с и каталог за 2,1 с, а при холодном сервере за 8,1 с.

**Следствие**: включение App Check в Production добавит эту задержку к первому визиту гостя, в том числе к чтению Public Read Model. Перед включением нужен отдельный замер.

## 4. Hero и LCP

[`HeroCarousel`](../../src/app/components/HeroCarousel.tsx#L249) показывает заголовок, когда готов медиафайл текущего слайда. В Production первый слайд — видео 4,5–5,0 МБ. Последовательность: JS, `resort_data/config`, видео, затем заголовок.

На десктопе видео загружено к 3,8 с (p50), LCP наступает в 4,9 с. В мобильном профиле тот же файл запрашивается целиком и за время наблюдения не загружается. Public Read Model на LCP не повлияет. Исправление относится к CA-PERF-03: заголовок не должен ждать видео, для видео нужен постер.

## 5. Bundle

Локальная production-сборка прошла. Начальный JS — один файл 2 050 627 байт, около 547 КиБ gzip. CSS 218 КБ, 32 КБ gzip.

| Модуль | КиБ до сжатия | Доля | Что можно сделать в CA-PERF-04 |
| --- | --- | --- | --- |
| `@firebase/firestore` | 318,3 | 16 % | отложить полный SDK |
| Переводы, оба языка | 277,7 | 14 % | грузить один язык |
| `shared-domain` | 211,1 | 11 % | убрать серверные схемы из начального пути |
| `re2js` | 154,9 | 8 % | приходит вместе с Firestore SDK |
| `react-dom` | 128,9 | 6 % | остаётся |
| `@firebase/auth` | 128,3 | 6 % | отложить части, не нужные гостю |
| `zod` | 97,6 | 5 % | лёгкая проверка для публичных данных |
| `motion` и `framer-motion` | 80,2 | 4 % | два пакета, `LazyMotion` |
| `webchannel-wrapper` | 50,5 | 2 % | вместе с Firestore |
| `react-router` | 37,7 | 2 % | остаётся |
| `canvas-confetti` | 10,9 | 0,5 % | динамический импорт |

Firestore вместе с `re2js` и `webchannel` занимает 524 КиБ, четверть файла.

Кабинеты уже отделены: `CabinetRouteContainer` 219 КБ, `InstructorWorkspace` 114 КБ, `AdminRouteContainer` 90 КБ, `AdminPlannerBoard` 48 КБ, `BookingModal` 41 КБ. В начальном файле остаются общие части кабинета: `course-enrollments`, `lesson-bookings`, `booking-collaboration`, `achievements`, `student-cabinet`, вместе около 78 КиБ. Это кандидаты на перенос.
