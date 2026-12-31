<div align="center">
  <img src="https://storage.yandexcloud.net/carve/wall.webp" alt="Баннер Carve Academy" style="width: 100%; max-width: 900px; height: auto; border-radius: 8px;" />
  <h1 style="margin-top: 1.5rem;">Carve Academy</h1>
  <p>
    <strong>Система бронирования уроков и курсов для горнолыжной школы</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
    <img src="https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Vite-B73BFE?style=for-the-badge&logo=vite&logoColor=FFD62E" alt="Vite" />
    <img src="https://img.shields.io/badge/Firebase-FFCA28?style=for-the-badge&logo=firebase&logoColor=black" alt="Firebase" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white" alt="Tailwind CSS" />
  </p>
</div>

## О проекте

**Carve Academy** — SPA для горнолыжной и сноубордической школы: бронирование уроков и курсов, личный кабинет ученика с прогрессом навыков, рабочее место инструктора и админ-панель. Бэкенд — Firebase (Auth, Firestore, Storage); бизнес-логика и UI на React + TypeScript.

---

## Ключевые возможности

### Для клиентов

- Регистрация / вход (Email или Google)
- Каталог инструкторов и групповых курсов с фильтрами
- Бронирование, перенос и отмена занятий
- Личный кабинет: история, навыки, достижения, чат по занятию
- Симулированный кошелёк (demo top-up)
- Интерфейс **EN / RU**

### Для инструкторов

- Рабочее место: расписание, ученики, оценка навыков, рекомендации

### Для администраторов

- Финансовая сводка, расписание, CRUD инструкторов / курсов / клиентов
- Подтверждение и отмена бронирований, привязка гостевых заявок
- Настройки курорта, hero-слайдер, матрица навыков, достижения

---

## Технологический стек

| Слой     | Технологии                                  |
| -------- | ------------------------------------------- |
| UI       | React 18, TypeScript, Vite                  |
| Стили    | Tailwind CSS 4, CSS variables               |
| Анимации | Motion                                      |
| Backend  | Firebase Auth, Firestore, Storage           |
| i18n     | EN / RU (`src/lib/i18n/translations.ts`)    |
| Тесты    | Vitest, Testing Library, Firebase emulators |

---

## Быстрый старт

### Требования

- Node.js **22** (как в CI; см. `.nvmrc` / `.node-version`)
- npm
- Java **21** для эмуляторов Firebase

С nvm-windows или fnm после клонирования:

```bash
nvm use          # или: fnm use
```

Firebase Functions (`functions/`) деплоятся с runtime **Node 22** — это задается в `functions/package.json`, не в версии Node на вашем ПК.

### Установка

```bash
gh repo clone Frik580/SkiAcademy_DB
cd SkiAcademy_DB
npm ci --ignore-scripts
npm ci --prefix functions --ignore-scripts
npm run build:functions
npm run doctor
```

`npm run doctor` покажет, чего не хватает. Для `npm run dev` нужен файл `.env.staging`; общий `.env` не создавать. Полная инструкция для macOS и Windows: [настройка на новом компьютере](docs/operations/development-setup.md).

Приложение: **http://localhost:3000**

Для доступа с другого устройства в доверенной локальной сети запустите `npm run dev:lan`.

---

## Скрипты

| Команда                 | Описание                                        |
| ----------------------- | ----------------------------------------------- |
| `npm run doctor`        | Проверка, что компьютер готов к работе          |
| `npm run dev`           | Dev-сервер (порт 3000)                          |
| `npm run dev:lan`       | Dev-сервер в локальной сети (порт 3000)         |
| `npm run build`         | Type-check + production build                   |
| `npm run lint`          | ESLint + `tsc --noEmit`                         |
| `npm run test:unit`     | Unit-тесты (Vitest)                             |
| `npm run test:coverage` | Coverage для `src/lib/` и `studentCabinetUtils` |
| `npm run test:rules`    | Firestore security rules (emulator)             |
| `npm run test`          | Полный набор тестов                             |
| `npm run i18n:check`    | Проверка паритета ключей en/ru                  |

---

## Безопасность кошелька

Каноническая валюта продукта — **KZT**. Текущий spendable баланс — канонический Wallet; `balanceUSD` / `walletBalances.USD` больше не monetary authority.

Клиент не может произвольно менять баланс:

- **Списание** — только через server-authoritative canonical commands (оплата урока / курса)
- **Пополнение, возврат и Starter Credit** — server-authoritative; каноническая настройка `settings/starter_credit.amountKzt`
- **Админ** — финансовые операции только через канонические команды, не прямым клиентским write баланса

Подробнее: `CONTEXT.md`, [ADR-0003](docs/adr/0003-payment-accounting-source.md), `firestore.rules`.

---

## CI

GitHub Actions (`.github/workflows/ci.yml`) на каждый push/PR в `main`:

lint и i18n, unit-тесты клиента и Functions, наборы на эмуляторах, Firestore Rules, production-сборка и E2E. Состав: [docs/test-manifest.md](docs/test-manifest.md).

---

## Демо-аккаунты

- **Клиент**: зарегистрируйтесь через UI — стартовый кредит задаётся канонической настройкой `settings/starter_credit.amountKzt`
- **Админ**: в Firebase Console создайте пользователя, затем канонический Account с admin/owner capability

> Не храните реальные пароли в репозитории.

Production (`ski-school-8f3ca`) — только реальные операции. Все проверки и тестовые данные — в отдельном проекте `ski-school-staging` или в эмуляторах. Тестовые сессии внутри Production выводятся из эксплуатации. См. [ADR-0012](docs/adr/0012-separate-production-and-staging-environments.md).

---

## Структура проекта

```
src/
  components/     # UI (admin/, personal_cabinet/, instructor_workspace/)
  lib/            # Бизнес-логика, Firebase, i18n, транзакции
  types.ts        # Доменные типы
tests/
  unit/           # Unit-тесты
  integration/    # Firestore emulator
  firestore.rules.test.ts
```
