# CA-SEC-08A SECURITY_ASSESSMENT

**Дата** 30.12.2026 UTC. **База** `932102db89096686007e0399eab5ccd85f6f3f66`, PR #308, совпадает с удалённым `refs/heads/main`.

## Вердикт

**DONE — аудит завершён.** В Production подтверждена достижимость уязвимого матчера `react-router@7.18.2` в браузере. Возможное последствие — зависание вкладки при открытии специально сформированного URL. Подтверждённых путей к серверному DoS или RCE в Production среди найденных critical/high нет. Первоочередной риск вне runtime — `vite@6.4.5`: проект включает сетевой dev-сервер по умолчанию, а уязвимость уже эксплуатируется на открытых экземплярах Vite. Фактическая доступность dev-серверов Carve Academy из недоверенных сетей не проверялась. [React Router advisory](https://github.com/advisories/GHSA-x8j4-g9rr-8j87), [Vite advisory](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), [запись CISA KEV](https://db.gcve.eu/known-exploited-vulnerabilities-catalog/cac3d400-4806-4f64-be62-131ec14f966a).

## База и результаты npm audit

Для корня и `functions/` выполнены `npm audit --json --package-lock-only` и `npm audit --json --package-lock-only --omit=dev` через `https://registry.npmjs.org/`, Node `22.24.0`, npm `10.9.9`. Все четыре запроса вернули отчёты `auditReportVersion: 2` и штатный код `1` из-за находок. Для всех critical/high узлов версии lock-файла совпали с локальными установленными версиями. Цепочки сверены через `npm ls --package-lock-only --all`, ограничения и публикация исправлений — через npm registry.

| Дерево | Critical | High | Moderate | Low | Всего |
| --- | ---: | ---: | ---: | ---: | ---: |
| Корень, все зависимости | 3 | 5 | 26 | 1 | 35 |
| Корень, `--omit=dev` | 1 | 1 | 2 | 4 | 8 |
| Functions, все зависимости | 2 | 0 | 7 | 1 | 10 |
| Functions, `--omit=dev` | 2 | 0 | 7 | 1 | 10 |

Итоги npm считаются по пакетам с присвоенной тяжестью, включая унаследованные записи. За ними стоят **39 уникальных первичных critical/high advisories**. Например, `jsdom` наследует high от `parse5`, а в Functions под двумя critical-пакетами также находятся девять high advisories. При `--omit=dev` в корне появляются три производные low-записи Firebase от того же `@grpc/grpc-js`, который виден и в полном отчёте.

## Связь с Production

- **Hosting.** Оба публичных `build-info.json` показали чистую сборку `6c98949e` от 30.12.2026. У неё совпадают с `main` оба lock-файла, манифесты, конфигурации Hosting/Vite и код SPA. Firebase Hosting отдаёт `dist` и перенаправляет SPA-маршруты на `index.html`. `/api/img` направляется в `optimizeImage`. В локальной Vite-сборке `--mode production` по картам 160 JS-чанков найдены React/React DOM `18.3.1`, код `react-router` и Firestore Web SDK. `websocket-driver`, `faye-websocket`, RTDB SDK, `cross-spawn`, `vite`, `tar`, `ws`, `jsdom` и `parse5` в картах отсутствуют. [Основной Hosting](https://ski-school-8f3ca.web.app/build-info.json), [второй Hosting](https://carveacademy.web.app/build-info.json), [firebase.json](../../firebase.json), [точка входа SPA](../../src/main.tsx).
- **Functions.** Журнал выпуска фиксирует 49 функций на `6c98949e` и 18 на `ce895658`. В обоих коммитах `functions/package.json` и `functions/package-lock.json` идентичны проверенному `main`. Вход — `functions/lib/index.js`, Node 22, отдельный код Functions. В репозитории зарегистрированы HTTP/callable, триггеры и расписания. Чат использует SSE, а серверные SDK работают с Auth, Firestore и Storage. Живой инвентарь Cloud Run, слой установленных пакетов и patch-версия управляемого Node повторно не считывались. [Журнал Production](../operations/ca-perf-06-production-release.md#6-итоги-30122026), [манифест Functions](../../functions/package.json), [экспорты Functions](../../functions/src/index.ts), [SSE чата](../../functions/src/chat/chatMessagesStream.ts), [установка зависимостей в Firebase](https://firebase.google.com/docs/functions/handle-dependencies).
- **Node и React.** React и React DOM `18.3.1` не имеют собственных записей в этих четырёх отчётах. `npm audit` проверяет npm-деревья и не определяет CVE бинарника Node, системных библиотек или нативного `libvips` внутри `sharp`. `22.24.0` — локальная версия с декабрьским security release. Для управляемой среды подтверждена декларация major `22`, для CI — выбор `22`. [Релиз Node.js](https://nodejs.org/en/blog/release/v22.24.0), [конфигурация CI](../../.github/workflows/ci.yml), [runtime Firebase](https://firebase.google.com/docs/functions/manage-functions).

## Critical/high и достижимость

### React Router `7.18.2` — P1, браузер

Корень → `react-router-dom@7.18.2` → `react-router@7.18.2`. `BrowserRouter` → `<Routes>` → `useRoutes` → `matchRoutes` использует pathname из браузера. Таблица включает `/`, `/cabinet/:tab` и catch-all. В Production SPA нет React Router SSR, Framework/Data Router и RSC. [Точка входа](../../src/main.tsx), [таблица маршрутов](../../src/app/routes/AppRoutes.tsx).

| Advisory | Severity | Оценка для Carve Academy | Исправлено в v7 |
| --- | --- | --- | --- |
| [GHSA-x8j4-g9rr-8j87](https://github.com/advisories/GHSA-x8j4-g9rr-8j87) | High | Подтверждён вход в уязвимый matcher в Production SPA. Необычный pathname может надолго занять основной поток вкладки. Масштаб эффекта и предел пути, пропускаемого Hosting, не измерялись. | `7.18.3` |
| [GHSA-2rq8-3rm6-2w8f](https://github.com/advisories/GHSA-2rq8-3rm6-2w8f) | High | SSR route discovery и RSC отсутствуют в схеме выпуска. Неприменимо. | `7.18.5` |
| [GHSA-qhgm-jj2j-75wj](https://github.com/advisories/GHSA-qhgm-jj2j-75wj) | High | Framework-десериализация turbo-stream для входных данных отсутствует. Неприменимо. | `7.18.5` |

Три moderate из той же версии также закрываются `7.18.5`: XSS при RSC-редиректе, open redirect через Data/Framework API и CSRF в серверной проверке Origin. Эти режимы и API отсутствуют в текущем входе. Поднять `react-router-dom` до `7.18.5`, чтобы он подтянул точный `react-router@7.18.5` в пределах текущего major. Peer-зависимости допускают React 18. Выпуск затронет браузерный бандл и маршрутизацию. [XSS](https://github.com/advisories/GHSA-mjj8-rxh9-q8f5), [open redirect](https://github.com/advisories/GHSA-7m2v-44vx-v55w), [CSRF](https://github.com/advisories/GHSA-8wpx-2pj4-ggvx), [пакет `react-router-dom@7.18.5`](https://www.npmjs.com/package/react-router-dom/v/7.18.5).

### `websocket-driver@0.7.5` — P2, Firebase RTDB Node

- Корень → `firebase@12.16.0` → `@firebase/database@1.1.3` → `faye-websocket@0.11.4` → `websocket-driver@0.7.5`. Вторая ветка того же экземпляра проходит через `@firebase/database-compat@2.1.4` → `@firebase/database@1.1.3`.
- Functions → `firebase-admin@14.4.0` → `@firebase/database-compat@2.1.7` → `@firebase/database@1.1.5` → `faye-websocket@0.11.4` → `websocket-driver@0.7.5`. `firebase-functions@7.3.0` также использует этот Firebase Admin как peer.

Версия затронута и физически присутствует в установках. В SPA нет RTDB и драйвера в бандле. В коде Functions отсутствуют импорты или вызовы RTDB и входящий WebSocket upgrade. RTDB SDK в Node использует `faye-websocket` как исходящий клиент, а входящие потоки чата используют HTTP SSE. Серверные WebSocket-сценарии advisory неприменимы. Для нескольких ошибок общего парсера потенциальный риск появится при активации RTDB Node и обработке кадров недоверенного peer. Такой путь в Carve Academy не найден. [Конфигурация браузерных Firebase SDK](../../src/infrastructure/firebase/firebase.ts), [Admin SDK](../../functions/src/adminApp.ts), [потоки списка чатов](../../functions/src/chat/chatThreadsStream.ts), [RTDB API в Admin SDK](https://firebase.google.com/docs/reference/admin/node/firebase-admin.database).

| Advisory | Severity | Затронутый сценарий | Первая исправленная |
| --- | --- | --- | --- |
| [GHSA-v36f-rjg3-3v46](https://github.com/advisories/GHSA-v36f-rjg3-3v46) | Critical | Серверный draft75/76, порча сообщений или падение | `0.8.0` |
| [GHSA-c4gv-fww2-jp3r](https://github.com/advisories/GHSA-c4gv-fww2-jp3r) | High | Падение сервера при разборе draft76 handshake | `0.8.0` |
| [GHSA-9g4r-f5gq-qjrr](https://github.com/advisories/GHSA-9g4r-f5gq-qjrr) | High | Падение при обработке pong от другого peer | `0.8.0` |
| [GHSA-7487-9gcw-9w8w](https://github.com/advisories/GHSA-7487-9gcw-9w8w) | High | Истощение памяти при сборке фрагментов | `0.8.1` |
| [GHSA-v674-7268-hvqh](https://github.com/advisories/GHSA-v674-7268-hvqh) | High | Накопление данных после закрытия сокета | `0.8.1` |
| [GHSA-j7r2-xppq-m353](https://github.com/advisories/GHSA-j7r2-xppq-m353) | High | Фрагменты удерживают крупные входные буферы | `0.8.2` |
| [GHSA-mxfr-rg9v-vp3c](https://github.com/advisories/GHSA-mxfr-rg9v-vp3c) | High | Падение Node WebSocket-сервера на границе handshake и данных | `0.8.3` |
| [GHSA-pgmr-8h6h-x8vv](https://github.com/advisories/GHSA-pgmr-8h6h-x8vv) | High | Истощение памяти после отправки Close | `0.8.3` |

Общий минимум `0.8.3` входит в объявленный `faye-websocket@0.11.4` диапазон `>=0.5.1`. Начать с точечного пересчёта транзитивного узла в обоих lock-файлах без апгрейда Firebase SDK. У драйвера меняются обработка фрагментов, закрытия и поддержка legacy drafts по умолчанию. Ожидаемое влияние ограничено Node RTDB-транспортом. Проверить загрузку SDK и штатные Firebase-пути. [Драйвер `0.8.3`](https://www.npmjs.com/package/websocket-driver/v/0.8.3), [манифест `faye-websocket@0.11.4`](https://www.npmjs.com/package/faye-websocket/v/0.11.4).

### `cross-spawn@7.0.6` — P2, Windows tooling

- Корень, dev → `eslint@9.39.5` или `firebase-tools@15.34.1` → `cross-spawn@7.0.6`. У Firebase CLI также есть пути через `@modelcontextprotocol/sdk@1.32.2`, `cross-env@7.0.3` и `glob@10.5.0` → `foreground-child@3.3.1`. Все пути дедуплицированы.
- Functions, production dependencies → `firebase-admin@14.4.0` → `@google-cloud/firestore@9.4.0` → `@google-cloud/firestore-api@0.2.0` → `google-gax@5.0.8` → `rimraf@5.0.10` → `glob@10.5.0` → `foreground-child@3.3.1` → `cross-spawn@7.0.6`.

| Advisory | Severity | Условие | Первая исправленная в v7 |
| --- | --- | --- | --- |
| [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) | Critical | Windows `cmd.exe`, недоверенные аргументы для batch-файла | `7.1.0` |
| [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) | High | Windows `cmd.exe`, недоверенные аргументы при экранировании | `7.1.0` |
| [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) | High | Windows `cmd.exe`, недоверенное имя команды | `7.1.1` |

Linux Functions и браузер этим advisory не подвержены. В продуктовых обработчиках не найден запуск процессов из пользовательских параметров. Для Windows разработчиков риск условный и зависит от передачи недоверенного аргумента или имени команды в инструмент. Старый ReDoS CVE-2024-21538 уже закрыт в установленной `7.0.6` и не объясняет нынешний critical. Общий минимум `7.1.1` проходит текущие диапазоны родителей. Точечное обновление меняет Windows quoting и валидацию, поэтому нужен Windows smoke для команд и путей с пробелами, плюс проверка Linux Functions. [CVE-2024-21538](https://github.com/advisories/GHSA-3xgq-45jj-v275), [пакет `7.1.1`](https://www.npmjs.com/package/cross-spawn/v/7.1.1).

### `vite@6.4.5` — P1, dev-сервер

Корневая dev-зависимость, общий узел для `@vitejs/plugin-react@4.7.0`, `@tailwindcss/vite@4.3.3`, `vitest@4.1.12` и `@vitest/mocker@4.1.12`. Critical `GHSA-p4f5-76q4-ffq7` позволяет чтение файлов и выполнение кода в процессе доступного по сети dev-сервера. `npm run dev` запускает `vite --mode staging`, а `server.host: true` указывает слушать сетевые интерфейсы. Уязвимая конфигурация подтверждена. Риск компрометации рабочей станции и доступных её процессу учётных данных зависит от сетевой доступности и фактических прав процесса. Production Hosting раздаёт статическую сборку и у него нет этого dev runtime. В CI E2E задан loopback. [Vite advisory и fix](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), [настройка bind](../../vite.config.ts#L77), [dev script](../../package.json#L9), [Playwright](../../playwright.config.ts#L38).

На момент локальной проверки TCP-порт `3000` никто не слушал. Охват этой проверки ограничен текущей машиной и штатным портом. Исправление `6.4.6` в текущем major совместимо с установленными peer-диапазонами. Проверить HMR и dev bind, Vitest и production build с плагинами Tailwind, preload, build-info и Zod. Для обычной разработки безопасный bind — loopback. Если подтвердится доступ уязвимого процесса из недоверенной сети, считать это P0 для изоляции и оценки доступов процесса.

### Остальные high — tooling

| Пакет и цепочка | Достижимость и последствия | Исправление и влияние |
| --- | --- | --- |
| Корень → `firebase-tools@15.34.1` или `jsdom@24.0.0` → `ws@8.22.0` | У Firebase CLI есть реальный `WebSocket.Server` в Logging Emulator. Истощение памяти возможно при доступе недоверенного peer. `jsdom` использует пакет как тестовый WebSocket-клиент. В Hosting и Functions узла нет. | `8.23.0` входит в диапазоны обоих родителей. Проверить локальный цикл запуска/остановки эмуляторов и обычный WebSocket обмен в тестах. [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr). |
| Корень → `jsdom@24.0.0` → `parse5@7.3.0`. `vitest@4.1.12` использует тот же `jsdom`. | High `jsdom` унаследован от `parse5`, где некорректная обработка Unicode ведёт к DoS при разборе HTML. Достижимо в тестовом parser, если ему передают недоверенный HTML. Production использует DOM браузера. Копии `parse5@5.1.1` и `6.0.1` у Firebase CLI вне диапазона advisory. | `parse5@8.1.1`. Текущий `jsdom` требует `^7.1.2`. Кандидат для целевой проверки `jsdom@27.4.0` принимает `parse5@8.1.1` и поддерживает Node `22.12+`. npm предлагает `jsdom@31.3.0` с Node `22.22.2+` в ветке 22. Смена major тестового DOM влияет на селекторы, события и поведение окружения. [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84), [jsdom@27.4.0](https://www.npmjs.com/package/jsdom/v/27.4.0). |
| Корень → `firebase-tools@15.34.1` → `tar@7.5.22`, также Firebase CLI → `superstatic@10.0.0` → `re2@1.27.0` → `node-gyp@13.1.0` → тот же `tar`. | Зафиксированы сценарии подмены метаданных архива, выхода из каталога и DoS. Практический риск для сборки возникает, если `node-gyp` при native fallback разбирает недоверенный архив заголовков Node. Прямая ветка Firebase CLI пакует локальный исходник для App Hosting. В этом проекте используется Firebase Hosting, а для Functions нет приёма tar-архивов в проверенном пути. | Общий минимум для всех high `8.0.2`, для всех `tar` advisories этого отчёта `8.2.1`. Установленные Firebase CLI и `node-gyp` требуют `^7`. `firebase-tools@15.40.0` тоже сохраняет `tar@^7.5.21`. Кандидаты со штатным диапазоном для `8.2.1` — `firebase-tools@16.0.1` и `node-gyp@13.2.0`. Проверить обе цепочки, потому что `re2` может удерживать старый `node-gyp`. Смена major CLI/архиватора требует проверки пакетирования и native fallback, включая Windows. [Последний high fix](https://github.com/advisories/GHSA-7c32-79xj-j3jp), [последний low fix](https://github.com/advisories/GHSA-q375-c72j-q2hj). |

Ниже все 22 high по `tar@7.5.22`. Они относятся к цепочкам CLI/build выше. Порог исправления приведён для линии обновления этого узла.

| Advisory | Условие или эффект | Первая исправленная |
| --- | --- | --- |
| [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) | Sync extraction не завершается после ошибки | `8.0.0` |
| [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) | Выход из каталога через вложенный symlink | `8.0.0` |
| [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73) | Проверка границ symlink при нормализации пути | `8.0.0` |
| [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg) | Разная трактовка разделителя пути на non-Windows | `8.0.0` |
| [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5) | Выход за пределы каталога через цепочку пути и symlink | `8.0.0` |
| [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r) | Вложенная цель symlink вне каталога извлечения | `8.0.0` |
| [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6) | Цепочка symlink внутри архива выводит за границу | `8.0.0` |
| [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339) | Регрессия проверки chained symlink при извлечении | `8.0.0` |
| [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83) | Взаимная блокировка при асинхронном извлечении | `8.0.0` |
| [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh) | Рассогласование имён и падение async extraction | `8.0.0` |
| [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x) | Подмена или потеря PAX-метаданных при разборе | `8.0.0` |
| [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27) | Рассогласование границ GNU/PAX-записей | `8.0.0` |
| [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m) | Подмена PAX-атрибутов и перезапись пути, сценарий выполнения кода Windows | `8.0.0` |
| [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv) | Глобальный PAX linkpath обходит strict-проверку | `8.0.0` |
| [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp) | Истощение памяти или CPU при резервировании путей | `8.0.2` |
| [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945) | Падение на runtime без встроенного zstd, дополнительное условие | `8.0.0` |
| [GHSA-ph3c-p786-j4rp](https://github.com/advisories/GHSA-ph3c-p786-j4rp) | Некорректный PAX size ведёт к потере записей или падению | `7.5.24` |
| [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9) | OOM в учёте глубоко вложенных путей symlink | `8.0.0` |
| [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x) | Неограниченная очередь и буферизация при распаковке | `8.0.0` |
| [GHSA-5qxq-cgm8-6j7r](https://github.com/advisories/GHSA-5qxq-cgm8-6j7r) | OOM при обработке глубокой цели symlink в async extraction | `8.0.0` |
| [GHSA-343g-5v7x-x325](https://github.com/advisories/GHSA-343g-5v7x-x325) | OOM из-за неограниченного пути ссылки при резервировании | `8.0.0` |
| [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f) | Неограниченное выделение памяти при декомпрессии | `8.0.0` |

## Остаток production-аудита

| Узел | Оценка и кандидат |
| --- | --- |
| `protobufjs@7.6.5` в обоих деревьях, Moderate/Low | Возможен риск на границе с недоверенными protobuf/`Any` данными. Продуктовые HTTP/callable принимают прикладные JSON-запросы, прямого входа для таких protobuf-сообщений не найдено. Browser bundle не включает этот npm-узел. Общий кандидат `7.6.6`. Проверить Firestore/gRPC операции при обновлении. [Рекурсия Any](https://github.com/advisories/GHSA-vr58-973w-rrxh), [границы полей](https://github.com/advisories/GHSA-85hq-9rm8-3w8q). |
| `@grpc/grpc-js@1.14.5` в обоих деревьях, Low | Advisory о раскрытии ошибки серверного gRPC handler. Carve Academy вызывает Firestore как клиент и не поднимает gRPC-сервер. `1.14.6` опубликован. Текущие overrides на `1.14.5` надо учитывать при проверке обновления, включая совместимость Firebase Web SDK. [GHSA-f596-whhp-79r4](https://github.com/advisories/GHSA-f596-whhp-79r4). |
| `fast-xml-parser@5.11.2` в Functions, Moderate/Low | Риск при разборе недоверенного XML. Публичного XML parser endpoint в коде Functions не найдено. Кандидат `5.12.1`, проверить Storage SDK и обычные операции с медиа. [XML validation](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc), [stop-node parser](https://github.com/advisories/GHSA-474x-hrwr-fgx4). |
| `glob@10.5.0`, `minimatch@9.0.9`, `semver@7.8.5` в Functions, Moderate | Подтверждён транзитивный состав, включая `rimraf@5.0.10` и `google-gax@5.0.8/6.13.0`. Публичный путь передачи glob-шаблона или semver range из запроса не найден. Сначала точечный `semver@7.8.6`, для glob/minimatch — совместимый родитель, который реально устраняет обе записи. [Glob](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), [Minimatch DoS](https://github.com/advisories/GHSA-g3hv-75wg-m249), [Minimatch escape](https://github.com/advisories/GHSA-c859-jr93-m5j4), [Semver](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). |

## План устранения и регрессии

| Приоритет | Минимальное действие | Проверка перед выпуском |
| --- | --- | --- |
| **P0** | Подтверждённого P0 на публичном Hosting/Functions нет. Проверить, есть ли запущенные Vite dev-серверы с доступом из недоверенной сети, включая туннели и общие среды. При подтверждении сразу убрать доступ и оценить действия/доступы процесса по журналам. | Уязвимый dev-процесс не доступен из недоверенной сети. При подтверждённой экспозиции задокументированы время и использованные процессом credentials для разбора инцидента. |
| **P1** | Два малых изменения: `vite@6.4.6` и loopback для стандартного dev-запуска, затем `react-router-dom@7.18.5` с `react-router@7.18.5`. Для закрытия браузерного риска нужен отдельный выпуск Hosting. | Vite build, `check:initial-load`, Vitest и dev HMR на loopback. Для Router — загрузка и refresh `/`, `/cabinet/:tab`, `/admin`, `/instructor`, `/email-verified`, fallback, переходы назад/вперёд, обычные trailing slash, сохранение query/hash, guards с анонимным и тестовыми аккаунтами. Проверка маршрутов в demo/emulator. |
| **P2** | Точечно обновить `websocket-driver` и `cross-spawn` в обоих lock-файлах на `0.8.3` и исправленный `7.x` от `7.1.1`. Поднять корневой `ws` до `8.23.0`. Выделить `tar` с обновлением его родителей в отдельное изменение tooling, целевой `tar >=8.2.1`. | Для Functions собрать Node 22, загрузить entrypoint и проверить в demo/emulator Auth/callable, Firestore чтение/запись, Storage и `/api/img`, подключение и переподключение SSE чата. Для CLI проверить запуск/остановку эмуляторов и упаковку, native fallback на Linux/macOS и Windows с обычными проверенными архивами, Windows smoke запуска команд с пробелами в пути. |
| **P3** | Обновить тестовый `jsdom` до совместимого major с `parse5 >=8.1.1`. Затем закрыть остаток low/moderate по совместимым веткам, при этом проверять дату и patch управляемого Node 22 по release-инвентарю. | Целевые Vitest suites с DOM, формы, модалки и auth flows. Регрессии по Firestore/Storage для транзитивных SDK. Проверить отсутствие новых high/critical и неожиданных major-обновлений. |

В каждом PR повторить все четыре аудита и `npm ls` для изменённых узлов. Критерий — исчезновение конкретных advisories по исправленным путям, включая вложенные экземпляры. Для любого будущего изменения `functions/package-lock.json` пересчитать scope выпуска по фактическому diff и общему runtime-дереву Functions. Для исправления Router затрагивается Hosting. Для tooling проверить воспроизводимость сборки, а scope выпуска определить по изменениям артефактов. Правила, индексы, данные и расписания сами по себе этим планом не меняются.

## Проверки в рамках аудита

- **PASS** сверка с удалённым `main`, четыре валидных ответа npm audit, соответствие версий установок lock-файлам и проверка диапазонов исправлений.
- **PASS** локальный Vite production build во временный каталог без запуска сервера, просмотр карт бандла, сверка публичного Hosting provenance и исторических lock-файлов Functions.
- **NOT RUN** authenticated workflow, проверка текущего контейнера Functions и эксплуатационные тесты. Регрессии из плана относятся к последующим исправлениям.

Изменён только этот отчёт. `npm audit fix`, обновления зависимостей, изменения lock-файлов, commit, push, deploy и изменения Production/Staging не выполнялись.
