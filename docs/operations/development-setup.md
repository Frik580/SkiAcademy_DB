# Настройка проекта на новом компьютере (CA-DEV-01)

Порядок одинаков для macOS и Windows. В любой момент можно проверить, чего не хватает:

```bash
npm run doctor
```

Команда только читает: ничего не устанавливает, не записывает и не выпускает. Она работает и до установки зависимостей. Значения ключей и имена аккаунтов не выводит.

| Код выхода | Значение                                                              |
| ---------- | --------------------------------------------------------------------- |
| `0`        | Готово. `WARN` допустим: он касается только `finish`, E2E или выпуска |
| `1`        | Есть `FAIL`: без этого не работают разработка, сборка или тесты       |
| `2`        | Сама проверка не смогла выполниться                                   |

Не путать с `npm doctor`: это встроенная команда npm, она проверяет сам npm.

## 1. Программы

| Программа                      | Зачем                               | Обязательна       |
| ------------------------------ | ----------------------------------- | ----------------- |
| Git                            | репозиторий                         | да                |
| Node.js 22 (версия в `.nvmrc`) | всё остальное; npm идёт в комплекте | да                |
| Java 21 (JDK)                  | эмуляторы Firebase                  | да, для тестов    |
| PowerShell 7 (`pwsh`)          | `finish`                            | для `finish`      |
| GitHub CLI (`gh`)              | `finish`                            | для `finish`      |
| Google Cloud CLI (`gcloud`)    | только `npm run deploy:verify`      | для этой проверки |
| Graphify                       | граф кода; без него проект работает | нет               |

Firebase CLI отдельно не ставится: нужная версия закреплена в `package.json`, вызывать её как `npx firebase`.

На macOS через Homebrew: `node@22`, `gh`, `temurin@21` (cask); PowerShell — с сайта Microsoft. На Windows — установщики с официальных сайтов.

Вход в аккаунты выполняет владелец в своём терминале:

```bash
gh auth login
```

```bash
npx firebase login
```

Вторую команду запускать после шага 2.

## 2. Репозиторий и зависимости

```bash
gh repo clone Frik580/SkiAcademy_DB
```

Дальше все команды — в корне проекта.

```bash
npm ci --ignore-scripts
```

```bash
npm ci --prefix functions --ignore-scripts
```

```bash
npm run build:functions
```

```bash
npx playwright install chromium
```

- Нужен именно `npm ci`: он ставит версии из lock-файлов, как CI. `npm install` может изменить lock-файл.
- `functions` — отдельный пакет со своим lock-файлом.
- **`build:functions` обязателен до тестов.** Он собирает общую доменную часть и создаёт файл с версией сборки. Без него на чистой копии падают 4 файла `test:functions` и список тестов Playwright: `Cannot find module …/shared-domain/dist/index.js`.
- `node_modules`, `functions/lib` и `dist` со старого компьютера не копировать: внутри есть программы для другой системы.

## 3. Что лежит вне Git

| Файл                    | Нужен для                     | Откуда взять |
| ----------------------- | ----------------------------- | ------------ |
| `.env.staging`          | `npm run dev`, сборка Staging | раздел 4     |
| `.env.production.local` | выпуск Hosting в Production   | раздел 5     |

**Общий `.env` не создавать.** Его читают все режимы сборки, и значения Production попадут в Staging.

## 4. Конфигурация Staging

Без `.env.staging` команда `npm run dev` не сообщит об ошибке: приложение запустится с демо-проектом, и войти будет нельзя.

1. Получить конфигурацию. В Staging одно веб-приложение, «Carve Academy Staging Web»:

   ```bash
   npx firebase apps:sdkconfig WEB --project staging
   ```

2. Создать `.env.staging` в корне:

   | Переменная                          | Поле `sdkconfig` или значение |
   | ----------------------------------- | ----------------------------- |
   | `VITE_FIREBASE_API_KEY`             | `apiKey`                      |
   | `VITE_FIREBASE_APP_ID`              | `appId`                       |
   | `VITE_FIREBASE_AUTH_DOMAIN`         | `authDomain`                  |
   | `VITE_FIREBASE_MESSAGING_SENDER_ID` | `messagingSenderId`           |
   | `VITE_FIREBASE_PROJECT_ID`          | `projectId`                   |
   | `VITE_FIREBASE_STORAGE_BUCKET`      | `storageBucket`               |
   | `VITE_FIREBASE_DATABASE_ID`         | `(default)`                   |
   | `VITE_FIREBASE_FUNCTIONS_REGION`    | `us-central1`                 |

3. Для деплоя на Staging добавить `VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY`: публичный ключ сайта из reCAPTCHA Enterprise проекта `ski-school-staging`. На localhost App Check не включается. Подробнее: [CA-SEC-07A](../audits/CA-SEC-07A-app-check.md).

Это публичная конфигурация веб-клиента, но файл всё равно не коммитить: Git его игнорирует.

## 5. Конфигурация Production

Нужна только тому, кто выпускает Hosting. В Production два веб-приложения, подходит только **«Ski School»**. Порядок: [раздел 16 инструкции выпуска](ca-ops-01-production-release.md#16-локальное-окружение-для-hosting-ca-ops-02).

`npm run doctor` проверяет файл по тем же правилам, что и guard выпуска.

Проект по умолчанию в `.firebaserc` — Production. Поэтому в прямых командах Firebase всегда указывать `--project staging` или `--project prod`.

## 6. finish

`finish` проверяет ветку, делает коммит, push и PR, ждёт CI, сливает PR и обновляет локальный `main`. Скрипт `finish-feature.ps1` лежит в корне репозитория и приходит вместе с ним.

| Команда              | Что делает                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `finish`             | Показывает изменения, спрашивает подтверждение и сообщение, добавляет в коммит **все** изменения        |
| `finish -SkipCommit` | Не создаёт коммит и требует чистую рабочую копию. Push, PR и merge **выполняет**: это не пробный запуск |

Слияние не начнётся, если CI не прошёл, если PR закрыт или если коммит в ветке или в PR изменился, пока шла проверка.

1. Один раз добавить короткую команду. macOS, `~/.zshrc`:

   ```bash
   finish() { pwsh -NoProfile -File ./finish-feature.ps1 "$@"; }
   ```

   Windows, файл `$PROFILE` в PowerShell 7:

   ```powershell
   function finish { pwsh -NoProfile -File ./finish-feature.ps1 @args }
   ```

   Если команда уже настроена, менять её не нужно: имя и место файла прежние.

2. Проверить на временных репозиториях, без GitHub. CI запускает тот же тест:

   ```bash
   pwsh -NoProfile -File scripts/finish-feature.test.ps1
   ```

**Если на компьютере осталась прежняя локальная копия.** До CA-DEV-02 скрипт хранился вне Git и был записан в `.git/info/exclude`. Порядок важен:

1. Если копию меняли вручную, сохранить её в другом месте: обновление заменит её без предупреждения.
2. Переключиться на `main` и обновить его:

   ```bash
   git pull --ff-only
   ```

3. Только после этого удалить из `.git/info/exclude` строки `/finish-feature.ps1` и `/scripts/finish-feature.test.ps1`. Если удалить их раньше, обновление остановится: `untracked working tree files would be overwritten by merge`. Тогда нужно перенести локальные копии в другое место и повторить.
4. Проверить: `npm run doctor` покажет `finish: finish-feature.ps1 from Git`.

В ветке, созданной до CA-DEV-02, скрипта нет, и при переходе на неё он исчезает из папки. Нужно влить в неё `main`.

## 7. Проверка готовности

По порядку:

```bash
npm run doctor
```

```bash
npm run test:quick
```

```bash
npm run test:rules
```

```bash
npm run test:e2e:smoke
```

```bash
npm run dev
```

- `test:quick` не использует эмуляторы. `test:rules` проверяет Java и эмулятор Firestore, `test:e2e:smoke` — все эмуляторы и браузер.
- Эмуляторам нужны свободные порты 8080, 9199, 9299 и 5001, поэтому наборы с ними запускать только по очереди. Приложению нужен порт 3000.
- Эмуляторы работают с демо-проектом `demo-ski-school-e2e`, вход в Firebase и env-файлы для них не нужны.
- Состав наборов: [test-manifest.md](../test-manifest.md).

Готовность к выпуску, без самого выпуска:

```bash
npm run deploy:prod:plan
```

План только читает Production. Подтверждение `DEPLOY` он не запрашивает. Нужна чистая рабочая копия на актуальном `main`: с незакоммиченными файлами план остановится с `dirty checkout`.

## 8. Переносы строк

Все текстовые файлы хранятся с LF и в Git, и на диске, на macOS и на Windows. Это задаёт `.gitattributes`, поэтому `core.autocrlf` менять не нужно. CRLF оставлен только для `.bat` и `.cmd`. Редактору то же самое сообщает `.editorconfig`; в VS Code для него нужно расширение EditorConfig.

**Копия на Windows, созданная до CA-DEV-03.** Обновление `main` не переписывает уже скачанные файлы: на диске остаётся CRLF, и ESLint показывает около 225 тысяч предупреждений `Delete ␍`. Самый простой путь — новая копия по разделам 2–6. Чтобы исправить существующую:

1. Обновить `main` и убедиться, что эта команда ничего не выводит:

   ```bash
   git status --short
   ```

   **Если есть незакоммиченные изменения, дальше не идти: следующие команды их уничтожат.**

2. Заново записать файлы из Git. Env-файлы и `node_modules` не затрагиваются:

   ```bash
   git rm -r -q --cached .
   ```

   ```bash
   git checkout HEAD -- .
   ```

3. Проверить в PowerShell. Вывода быть не должно:

   ```powershell
   git ls-files --eol | Select-String "w/crlf"
   ```

Предупреждение Git `CRLF will be replaced by LF` не ошибка: файл попадёт в Git с LF. Тест `tests/unit/lineEndings.test.ts` не пропустит CRLF в репозиторий.

## 9. Частые проблемы

| Признак                                                    | Причина и решение                                                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Cannot find module …/shared-domain/dist/index.js`         | Не выполнен `npm run build:functions`                                                                                              |
| `doctor`: `installed for another operating system`         | `node_modules` скопирован. Выполнить `npm ci --ignore-scripts`                                                                     |
| ESLint: тысячи `Delete ␍`                                  | Копия создана до CA-DEV-03, раздел 8                                                                                               |
| Ошибка сертификата из-за антивируса или корпоративной сети | Задать `NODE_OPTIONS=--use-system-ca`. Проверку сертификатов не отключать: с `NODE_TLS_REJECT_UNAUTHORIZED=0` выпуск не запустится |
| `doctor`: `overrides every .env file`                      | Переменная `VITE_*` задана в терминале. Удалить её или открыть новый терминал                                                      |

## 10. Что проверено

31.12.2026, macOS на Apple Silicon, новая копия репозитория без локальных файлов, чистое окружение терминала. Программы, вход в аккаунты и кеш npm уже были на компьютере.

| Шаг                                                   | Результат                                                                                 |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `doctor` до установки, после неё и с готовыми файлами | `NOT READY`, `NOT READY`, `READY`                                                         |
| Тесты до `build:functions`                            | падают, как описано в разделе 2                                                           |
| Обе конфигурации из `apps:sdkconfig`                  | PASS: сборки Staging и Production, приложение запускается с проектом `ski-school-staging` |
| Конфигурация Production вместо Staging                | `doctor` останавливает                                                                    |
| `test:quick`, `test:rules`, `test:e2e:smoke`          | PASS                                                                                      |
| `deploy:prod:plan` на чистом `main`, только чтение    | PASS: `READY`                                                                             |
| `finish-feature.test.ps1`                             | PASS                                                                                      |
| Windows                                               | **не проверялось**: `doctor` проверен только тестами с данными Windows                    |
