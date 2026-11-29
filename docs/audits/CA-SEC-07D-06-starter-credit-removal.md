# CA-SEC-07D-06 — Starter Credit Removal & Safe Disablement

## VERDICT

**LOCAL READY** — полный `test:quick` и целевой Chromium E2E завершены. Локально подтверждены регистрация RU/EN, готовность Wallet, первое ручное пополнение, исторические начисления и совместимость прежнего клиента. Реальный Google OAuth остаётся в согласованном staging smoke.

## PREVIOUS BEHAVIOR

Ветка `fix/ca-sec-07d-06-starter-credit-ui` начинается с `62e65f6d`. Сравнение с GitHub `main` вернуло `identical`.

Клиент вызывал `grant_starter_credit` после `provision_self_participant`. Сервер загружал `settings/starter_credit`, применял fallback 250 KZT при отсутствии настройки и использовал одноразовый marker. Положительное значение могло создать или изменить Wallet и записать системный `wallet_credit`. Нулевое значение создавало marker без пополнения. Состояние production и staging из §19 итогового аудита относится к моменту аудита. [CA-SEC-07D](CA-SEC-07D-final-security-audit.md#19-starter-credit-launch-gate)

## STARTER CREDIT INVENTORY

| Поверхность | Реализация |
| --- | --- |
| Новый клиент | `ensureCanonicalSelfParticipant` вызывает только `provision_self_participant`. |
| Старый клиент | `executeCanonicalCommand` по-прежнему принимает `grant_starter_credit` с прежним пустым intent и capability `account_owner`. |
| Настройка | `settings/starter_credit` доступна для чтения. Серверная команда её игнорирует. |
| История | `users/{uid}/wallet/starter_credit_grant`, `users/{uid}/wallet/state`, `monetary_events`, `payments` и существующие записи `command_idempotency`. |
| Представление | Wallet history классифицирует исторический системный `wallet_credit` как `starter_credit`. Сохранены подписи RU/EN и реестры исторической команды. |

## SERVER-SIDE DISABLEMENT

В обработчике остались чтение исторического результата и прежние проверки активного Account и TestActor для нового LIVE запроса. Для допустимого запроса без исторического результата возвращается успешный ответ без записей. Путь чтения настройки, начисление и fallback в 250 KZT удалены. Любое состояние документа настройки даёт один и тот же результат. TEST продолжает возвращать существующий ответ без записей.

## ACCOUNT BOOTSTRAP COMPATIBILITY

Сохранены ключ `provision-self-participant-v2`, проверка результата и повтор bootstrap после ошибки. Подписка на Wallet открывается после подтверждённой готовности канонического Account. Это устраняет отказ Rules при слишком ранней подписке во время регистрации. Ожидание подходит и существующим LIVE Account без полей scope. Подтверждённое отсутствие Wallet отображается клиентом как 0 KZT. Первое фактическое ручное или Kaspi пополнение использует действующую инициализацию Wallet.

## LEGACY CLIENT COMPATIBILITY

Старый клиент получает ожидаемый `success` и может завершить bootstrap. Исторический результат возвращается с исходным correlation ID после прежних проверок scope, actor, kind и fingerprint. Повторные и параллельные вызовы не создают нового финансового эффекта.

## FINANCIAL HISTORY PRESERVATION

В коде отключённой команды отсутствуют операции записи. Исторические Wallet balance и revision, MonetaryEvent, Payment, markers и idempotency records сохраняются. Ранее выданные средства доступны в существующем Wallet, а историческое начисление имеет прежний тип операции и локализованную подпись.

## ADMIN SETTINGS

Удалены редактор суммы, подписи, состояние формы, уведомление о сохранении, клиентский сервис записи и подписка на документ. Остальные административные настройки используют свои прежние пути. Ни UI, ни старый клиент через SDK не могут включить начисление.

## UI & RU/EN CHANGES

Главная, форма регистрации и уведомления об успешной регистрации и привязке Google используют тексты без обещания средств. Удалены неиспользуемые промо-строки и обещание в подсказке администратора. Существующие CTA и компоновка формы сохранены.

## FIRESTORE RULES

Путь `/settings/starter_credit` исключён из правила записи `/settings/{settingId}`, включая создание, обновление и удаление. Правило чтения для старых клиентов сохранено.

## FILES CHANGED

- Functions и shared-domain — совместимый обработчик, общий reader исторического replay, удаление генератора аудита начисления и конфигурационного resolver.
- App — bootstrap, готовность Account и Wallet, RU/EN, Auth и административная цепочка от настроек и подписки до System UI. В `src/app/components/Navbar.tsx` отображение суммы требует подтверждённого состояния Wallet текущего аккаунта.
- Firestore — `firestore.rules`.
- Тесты — unit, финансовый и Rules эмулятор, браузерная регистрация, история Wallet и Kaspi. Новый Playwright spec зарегистрирован в `scripts/testManifest.inventory.json`. Финальная проверка расширяет `e2e/starter-credit-retirement.spec.ts` и добавляет регрессию в `tests/unit/Navbar.mobile.test.tsx`.

## WALLET INITIALIZATION & RACE CONDITION

Подписка на `users/{accountId}/wallet/state` начинается после подтверждения готовности этого же Account. Правила требуют существующего Account. Преждевременный `permission-denied` завершает listener, поэтому Wallet мог оставаться в загрузке после регистрации. Клиент принимает нулевой баланс после серверного snapshot с подтверждённым отсутствием документа либо валидным Wallet с балансом 0. Snapshot из кэша и локальные записи без подтверждения сервера не устанавливают баланс.

При смене аккаунта auth store сбрасывает Wallet. Callback текущей подписки проверяет UID, поколение auth, готовность Account и актуальность запроса. Unit-тесты проверяют отсутствие подписки до готовности, игнорирование запоздавшего callback, подтверждённое отсутствие Wallet, несовпадение UID и ошибки чтения. Регрессия шапки воспроизвела отдельный случай, когда после подтверждённого `0 ₸` и ошибки listener десктоп сохранял `0 ₸`. Шапка теперь скрывает сумму при ошибке и до свежего подтверждения после повторного запроса. При ошибке и ожидании UI использует соответствующие локализованные статусы.

## TEST RESULTS

| Проверка | Результат |
| --- | --- |
| Целевые Functions unit | PASS, 110 проверок. Включены Starter Credit, command policies, idempotency, Account provisioning и TEST isolation. |
| Платёжные и booking/course unit | PASS. Прошли наборы ручного пополнения и корректировок, Kaspi, оплаты занятий и курсов, отмен и возвратов. |
| TypeScript, Functions build, production build и E2E build | PASS на финальном изменении шапки. Vite сообщил о размере chunk. |
| Test inventory, i18n, Graphify, ESLint и `git diff --check` | PASS. Inventory содержит 732 файла, из них 711 обязательных, 10 suites без дублирования. ESLint без ошибок в полном прогоне с `--quiet` и при целевом повторе для финальных изменений. |
| Firestore Rules и Auth/Firestore integration | Первый прогон — 185 PASS, включая тест закрытой настройки Starter Credit. Два теста вышли за глобальный лимит 5 секунд. Повторная проверка столкнулась с таймаутом 30 секунд в инициализации Rules и с отсутствием первого окна SSE в тесте сообщений. |
| Browser E2E | PASS, 5 целевых сценариев Chromium на финальной сборке. Финальный регистрационный прогон — 4 из 4, включая RU, EN, настройки администратора и первый и повторный вход через Google Emulator. Отдельный результат на той же сборке — PASS для истории Wallet. Финальный регистрационный Playwright и Firebase CLI вернули 0. Firestore egress 0. |
| Auth, Account bootstrap и Wallet unit | PASS. 20 проверок Auth и bootstrap, включая Google с моками SDK. 28 целевых проверок готовности Account и Wallet, повторного bootstrap и состояния нулевого кошелька. |
| Firestore Emulator — Starter Credit | PASS assertions. Проверены пять состояний настройки, параллельные и повторные вызовы, отсутствие новых документов и сохранность исторических данных и update times. Vitest завершился с кодом 0. Firebase CLI вернул код 2 при завершении. |
| Финансовый эмулятор | PASS assertions, 6 целевых сценариев. Проверены пополнение и оплата курса, списание и повтор оплаты, возврат за занятие, а также маршрут банковского возврата после привязки гостевой записи Kaspi. Vitest завершился с кодом 0. Firebase CLI вернул код 2 при завершении. Ранний широкий прогон прерван после повторяющихся `Transaction lock timeout`. |
| `test:quick` | PASS в штатном Windows-окружении после завершения Browser E2E. 2 проверки переводов, 641 app unit, 454 shared-domain, 1 774 Functions unit, 66 node guards. Все 2 937 проверок прошли, exit 0, Firestore egress 0. |
| Финальные целевые регрессии | PASS, 53 проверки в пяти файлах. Включены Auth с моками SDK, Account readiness, Wallet sync, состояние Wallet в бронировании и Navbar. Регрессия для отображения `0 ₸` при ошибке сначала воспроизвела дефект, затем прошла после исправления. |
| Firebase CLI, завершение | Воспроизведён код 2 с `firebase emulators:exec --project demo-ski-school-e2e --only firestore 'node --version'`. Дочерний процесс вернул 0. После остановки эмулятора `Configstore.delete` получил `EPERM` при записи в `%USERPROFILE%\.config\configstore`. С локальным `XDG_CONFIG_HOME` в `.scratch/test-manifest` тот же запуск вернул 0. |

Для Browser E2E использовались Chromium и `demo-ski-school-e2e` с Firebase Auth, Firestore, Functions и Storage Emulator. В песочнице Functions discovery не уложился в штатные 10 секунд, и Playwright остановился в global setup. Повтор использовал только локальный `FUNCTIONS_DISCOVERY_TIMEOUT=45` для загрузки определений Functions. Лимиты и ожидания Playwright сохранены.

Trace нестабильного EN-прогона показал успешное применение кода email, обновление токена и незавершённый запрос `claimGuestProfile` на момент истечения 15 секунд. Этот шаг предшествует созданию Account. Проверка готовности в начале регистрационного файла отправляет пустой JSON-объект без поля `data`. SDK возвращает `400 INVALID_ARGUMENT` до исполнения обработчика. Это убирает холодный запуск функции из ожидания навигации и сохраняет все переходы регистрации.

Первый `test:quick` исчерпал 5 секунд в сценарии `adminFinanceReadModels.test.ts`, который генерирует 5 000 записей и проверяет пагинацию через in-memory Firestore fixture. В повторе этот сценарий занял 1,829 с, а в последовательном штатном прогоне 0,749 с при том же лимите. Конкурирующий запуск Browser E2E сопровождался таймаутами двух других app unit. Результаты согласуются с изменчивой нагрузкой локального окружения. Источник нагрузки именно первого запуска не установлен. Два сбоя Git provenance в песочнице отдельно воспроизведены как отказ `NtCreateDirectoryObject` при локальном `git clone --shared`. Оба теста прошли в штатном Windows-прогоне.

## AUTHENTICATED WORKFLOW

**AUTHENTICATED WORKFLOW: PASS локально для RU и EN.** Через Firebase Auth SDK созданы учётные данные, применён код подтверждения email, проверены активный Account и self Participant. Документ Wallet отсутствовал, в шапке появился подтверждённый `0 ₸` без ошибки или оставшегося состояния загрузки. Перезагрузка, выход, вход в аккаунт с ненулевым Wallet и повторный вход в новый аккаунт подтвердили оба значения. Повторный bootstrap и два запроса старого клиента не создали Wallet и MonetaryEvent. В EN авторизованный тестовый администратор впервые пополнил Wallet через `record_manual_wallet_funding` на 750 ₸. Сервер создал Wallet, браузер показал `750 ₸` без перезагрузки.

История Wallet в Chromium сохранила исторический Starter Credit и его подписи RU/EN после перезагрузки и смены Participant. Проверены mobile/desktop и Light/Dark. Отдельные финансовые тесты эмулятора подтвердили сохранность документов и их update times.

## GOOGLE OAUTH VERIFICATION STATUS

**PASS локально.** Пройдены тесты с моками Firebase SDK и Chromium с эмуляцией первого и повторного входа через Google в Firebase Auth Emulator. В браузере проверены привязка `google.com`, неизменный UID, повторное использование self Participant и отсутствие начисления. Реальная облачная авторизация Google остаётся в согласованном staging smoke.

## SECURITY REVIEW

**PASS.** Независимая статическая проверка сверила отсутствие записей, авторизацию, исторический replay, Rules, Wallet bootstrap и область деплоя. По её результатам в совместимом обработчике сохранена обёртка транзакции прежним scope. Повторная проверка также сверила готовность Wallet и совместимость с историческими LIVE Account без scope. Блокирующих замечаний нет.

Независимая проверка изменения Navbar подтвердила изоляцию аккаунтов, фильтрацию запоздавших callback и скрытие суммы при ошибке, повторной загрузке или снимке только из кэша. По замечанию ревью браузерный сценарий отслеживает локализованный статус ошибки в DOM на всём протяжении прогона. Production-сборка отключает сообщения прикладного логгера, поэтому их отсутствие не подтверждает корректность.

## PERFORMANCE & COST IMPACT

Новый клиент экономит один вызов Functions и одну транзакцию на LIVE bootstrap, который раньше доходил до команды бонуса. Из общей синхронизации настроек убрана одна подписка на одиночный документ. Удалён один последовательный сетевой шаг из bootstrap. Wallet сохраняет одну подписку на документ и начинает её после готовности Account. Дополнительных запросов для определения готовности нет. Замер задержки не проводился. Совместимый LIVE вызов использует одну транзакцию только для чтений и до трёх адресных чтений в обработчике, включая запись idempotency, Account и TestActor. При существующей записи replay обработчику достаточно одного чтения. Общие проверки callable сохраняются. Настройка, marker и Wallet больше не читаются этим обработчиком. Новых markers, финансовых и служебных записей, запросов по коллекциям, polling, сканирований и фоновых процессов нет.

## DEPLOY IMPACT

| Компонент | Влияние |
| --- | --- |
| Functions | `executeCanonicalCommand` |
| Hosting | YES |
| Firestore Rules | YES |
| Storage Rules / Firestore Indexes | NO |
| Config / IAM / secrets / ручная настройка | NO |
| Миграции / schedulers / triggers | NO |

Общий reader replay сохраняет поведение остальных команд и воркеров. Гостевой callable не принимает `grant_starter_credit`. У удалённого shared-domain resolver нет оставшихся потребителей. Достаточно одного Functions selector.

## STAGING SMOKE

Из корня чистого checkout утверждённого коммита после отдельного разрешения. Сначала сервер, затем Rules, затем Hosting.

```powershell
$previousReleaseMode = $env:CARVE_RELEASE
try {
    $env:CARVE_RELEASE = '1'
    .\node_modules\.bin\firebase.cmd deploy --project ski-school-staging --only 'functions:executeCanonicalCommand'
    if ($LASTEXITCODE -ne 0) { throw 'Functions deploy failed' }
} finally {
    $env:CARVE_RELEASE = $previousReleaseMode
}
npm run deploy:verify -- --environment staging --functions-only --function executeCanonicalCommand
if ($LASTEXITCODE -ne 0) { throw 'Functions verification failed' }
.\node_modules\.bin\firebase.cmd deploy --project ski-school-staging --only 'firestore:rules'
if ($LASTEXITCODE -ne 0) { throw 'Firestore Rules deploy failed' }
npm run deploy:staging
if ($LASTEXITCODE -ne 0) { throw 'Hosting deploy or verification failed' }
```

Проверить релиз каждого компонента. На согласованных тестовых аккаунтах проверить регистрацию с подтверждением почты, первый и повторный Google вход, guest claim, повторный bootstrap, старый клиент, Wallet history и административный экран. Сверить Wallet и последние события до и после вызовов. Использовать имеющуюся конфигурацию staging.

## ROLLBACK

Зафиксировать действующие версию Hosting, ruleset и SHA callable до выпуска. При сбое Hosting можно восстановить предыдущий проверенный артефакт. Он может снова показывать устаревшее обещание до выпуска исправленного интерфейса. При сбое Rules использовать проверенный ruleset с сохранённым запретом записи настройки. Серверный откат должен использовать версию callable с read-only обработчиком либо эквивалентный проверенный патч. Предыдущий обработчик способен начислять при положительном значении и при отсутствии документа, поэтому он исключён из безопасных вариантов отката. Откат финансовых данных не требуется.

## RESIDUAL RISKS

Старый закэшированный клиент может продолжать показывать старые тексты до обновления Hosting. Обработка этих вызовов на обновлённом сервере безопасна.

## NOT VERIFIED

Реальный облачный Google OAuth, облачная доставка email и авторизованный smoke на staging и production. Отдельные браузерные сценарии guest claim и Kaspi не входят в этот целевой повтор. Облачные данные и конфигурация не изменялись. Деплой не выполнялся.
