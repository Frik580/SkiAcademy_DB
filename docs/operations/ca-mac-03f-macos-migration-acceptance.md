# CA-MAC-03F — приёмка Carve Academy на macOS

**DEVELOPMENT_READY · RELEASE_BLOCKED**

Локальная разработка на Apple Silicon готова. На момент приёмки релизный кандидат ожидал публикации в `origin/main` и проверки CI. Проверка runtime-уязвимостей зависимостей вынесена в `CA-SEC-08`.

## Что принято

| Проверка | Результат |
| --- | --- |
| История | `origin/main` и GitHub `main` совпали на `6ed32c6a`. Локальные `602c5d9b` и `a74dfe54` образуют одну правку. Второй коммит добавляет `scripts/isMainModule.mjs`, который нужен первому. |
| Чистый checkout | Отдельная копия из двух коммитов и трёх рабочих правок. Зависимости корня и Functions установлены офлайн по lock-файлам. Локальных env-файлов и PowerShell-обёрток основного checkout в копии нет. `git diff --check` прошёл, проверка 18 файлов будущего PR по распространённым сигнатурам секретов совпадений не нашла. |
| CLI и типы | 39/39 тестов при обычном `TMPDIR` macOS, проверка манифеста, PowerShell preflight и `test:quick:types` прошли. Для Playwright discovery в тестах инвентаря после чистой установки сначала нужен `npm run build:functions`. |
| Релизные скрипты | 106/106 тестов в четырёх файлах. Тесты подтвердили Schannel для `win32` и штатный TLS Git для `darwin` и `linux`. Ошибка fetch и отсутствие SHA на `origin/main` по-прежнему блокируют кандидат. Реальный read-only запрос к GitHub с настройками macOS прошёл. |
| Lint | 0 ошибок. В CA-MAC-03F зафиксировано 29 предупреждений `no-explicit-any` в `productionDeployRunner.test.ts`. При подготовке PR убрана явная аннотация `any` в новой заглушке. При принудительном lint для `scripts/` выключено правило `no-regex-spaces` из-за трёх уже существующих срабатываний. |
| Graphify | CLI и skills 0.9.62 на Python 3.13.18 arm64. Git-хуки зарегистрированы, команда из Codex-хука запустилась из изолированного checkout. Переносимый вызов `graphify hook-check` требует Graphify в `PATH`. |
| Finish Feature | PowerShell 7.7.1. Preflight повторно прошёл в изолированной копии. Подтверждены результаты 9/9 локальных сценариев CA-MAC-03D для тех же файлов. |
| Claude, Codex и редактор | Статус Claude `MEMORY_VERIFIED`, 11 файлов памяти и 10 рабочих ссылок из индекса. Доступны Claude Code 2.1.352, Codex CLI 0.180.0-alpha.5.1 и VS Code 1.151.1 arm64. |
| Пакет и резервные копии | Сверены SHA-256 для 16 файлов переноса и двух документов CA-MAC-03A–03E. Шесть локальных резервных копий доступны. |

Из CA-MAC-01 приняты результаты сборки Staging, Firebase demo-тестов и Playwright. В гостевом сценарии Playwright был один успешный повтор. Полные прогоны на Windows и Linux в CA-MAC-03F не проводились. Регрессионные сценарии используют junction на Windows и симлинк на macOS/Linux. Stitch пока недоступен без `STITCH_API_KEY`. `ffmpeg` отсутствует в `PATH` и нужен только для регенерации медиа.

## Состав PR

1. **`fix(dev): support macOS symlink paths and portable workflows`** — объединить `602c5d9b` и `a74dfe54` в один самодостаточный коммит.
   - `.gitignore`
   - `scripts/isMainModule.mjs`, `scripts/runLocalTestSuite.mjs`, `scripts/runManifestTests.mjs`, `scripts/syncTestManifest.mjs`, `scripts/testManifest.test.mjs`, `scripts/validateTestManifest.mjs`
   - `docs/T42B8_PRODUCTION_CUTOVER_PLAN.md`, `docs/audits/CA-SEC-07D-production-release-plan.md`, `docs/guest-confirmation-read-optimization.md`
   - `docs/operations/reusable-data-reset.md`, `docs/operations/staging-live-fixture-reset.md`, `docs/operations/staging-reset-operational-window.md`, `docs/operations/staging-reset-release.md`
2. **`fix(release): use platform-specific Git TLS configuration`** — `scripts/release/releaseEvidence.mjs` и `tests/unit/productionDeployRunner.test.ts`.
3. **`chore(dev): restore portable Graphify hooks and document macOS acceptance`** — `.codex/hooks.json` и `docs/operations/ca-mac-03f-macos-migration-acceptance.md`.

Локальные PowerShell-файлы, skills, память, резервные копии, граф и настройки MCP хранятся локально. Изменения PR относятся к инструментам разработки и релиза. Для них не требуется деплой приложения или миграция данных.

## Порядок публикации

1. Обновить `origin/main` перед публикацией. Создать отдельный checkout для feature-ветки `feat/ca-mac-development-compatibility` от обновлённого `origin/main`. Сохранить текущий локальный `main` с обоими коммитами и рабочими правками.
2. В feature-ветке применить оба локальных коммита без промежуточного коммита, затем подготовить три коммита по списку выше. Проверить staged diff каждого коммита и состав всего PR. Изолированная копия CA-MAC-03F служит контрольным снимком.
3. Опубликовать feature-ветку, открыть PR в `main` и дождаться CI Linux. На Windows выполнить целевые тесты инвентаря и TLS, если доступен Windows checkout. Отдельно закрыть проверку `CA-SEC-08` перед решением о production-релизе.

## Целевая проверка на Windows

В корне checkout с Node.js 22 выполнить команды в PowerShell. Если зависимости уже установлены по lock-файлам, первые два шага можно пропустить.

```powershell
npm ci --ignore-scripts --no-audit
npm ci --prefix functions --ignore-scripts --no-audit
npm run build:functions
npm run test:manifest:unit
node scripts/runVitest.mjs --config vitest.config.ts --no-file-parallelism tests/unit/productionDeployRunner.test.ts -t 'CA-OPS-01 candidate is on main'
pwsh -NoProfile -File scripts/finish-feature-preflight.ps1 -Check
git -c http.sslBackend=schannel ls-remote --exit-code origin refs/heads/main
```
