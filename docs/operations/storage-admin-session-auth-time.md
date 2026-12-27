# CA-SEC-08 — Storage Rules: отказ администратору после отзыва сессий

Статус: **OPEN, отдельная задача. Причина доказана 27.12.2026, исправление подготовлено, не выпущено**. Это старый дефект, а не регрессия [CA-ARCH-01 A6](ca-arch-01-a6-release.md). Выпускается отдельно от A6.

## Что происходит

Администратор нажимает «Отозвать мои сессии». После этого Storage Rules отказывают ему всегда, даже после нового входа. Не работает загрузка логотипа уровня; остальные картинки, включая QR, идут через сервер и не затронуты.

Ошибка в безопасную сторону: лишнего доступа она не даёт. Сам отзыв сессий, Firestore Rules и Functions работают правильно.

## Причина

Отзыв пишет в `users/{uid}` отметку `adminSessionsRevokedThrough`. С этого момента Rules сравнивают с ней время входа `auth_time` и требуют, чтобы оно было целым числом:

```text
request.auth.token.auth_time is int
```

Настоящий движок Storage Rules передаёт `auth_time` как `float`, поэтому условие ложно для любого токена. Firestore Rules с тем же условием работают: `staging-admin` в тот же день сохранил настройку курорта. Эмулятор Storage передаёт `int`, поэтому тесты дефект не видели. Без отметки условие не вычисляется, поэтому у владельца загрузка работает.

## Доказательства, Staging, 27.12.2026

`staging-admin`: отзыв 01.12.2026 18:58:04 UTC, новый вход 27.12.2026 06:55:11 UTC. Каждое условие проверено 8 раз.

| Проверка                                                   | Прежние Rules | Rules A6 | Rules A6, обновлённый токен |
| ---------------------------------------------------------- | ------------- | -------- | --------------------------- |
| Аккаунт активен и LIVE                                     | да            | да       | да                          |
| Отметка отзыва — `int`                                     | да            | да       | да                          |
| `auth_time` позже отметки                                  | да            | да       | да                          |
| `auth_time is int`                                         | **нет**       | **нет**  | **нет**                     |
| `auth_time is float`                                       | да            | да       | да                          |
| Сессия администратора разрешена                            | **нет**       | **нет**  | **нет**                     |
| Чтение неиспользуемого QR, доступное только администратору | 403           | 403      | 403                         |

Повторный вход и новый токен не помогают. Прежние и новые Rules ведут себя одинаково.

**Как проверялось.** С 07:16:11 до 07:19:47 UTC на Staging стояли копии прежних и новых Rules с дополнительным пустым путём для проверки условий. Остальные правила в них не менялись. Файлы не создавались. Рабочий набор `10f58abd` возвращён, временные наборы удалены.

## Исправление

Тип `int` заменён проверкой целого числа, которая уже есть в этом файле:

```text
canonicalInteger(request.auth.token.auth_time, 0, 253402300799)
```

Сравнение `auth_time > adminSessionsRevokedThrough`, проверка отметки и TOTP не изменились. Дробное число, строка и пустое значение отклоняются.

| Проверка исправления                                                                   | Результат                       |
| -------------------------------------------------------------------------------------- | ------------------------------- |
| Набор Storage Rules в эмуляторе                                                        | 44 из 44                        |
| Вход раньше отметки или в ту же секунду, дробное, строка, пустое                       | отказ                           |
| Staging, 07:22:56–07:24:04 UTC, исправленный файл целиком: свежий вход `staging-admin` | неиспользуемый QR открывается   |
| Там же: гость, вложение чата, TEST-папка                                               | 403                             |
| Staging: вход в ту же секунду, что отметка, или раньше неё                             | отказ, проверено на копии Rules |
| Staging: настоящая загрузка логотипа                                                   | **не проверена**                |

После проверки возвращён набор A6 `10f58abd`.

Эмулятор передаёт `int`, поэтому сам дефект он не воспроизводит. Добавлен тест, который не даёт вернуть `auth_time is int` в `storage.rules`.

## Как выпустить

Меняются только `storage.rules` и `tests/storage.rules.test.ts`. Functions, Hosting, Firestore Rules, индексы, IAM и данные — NO.

1. Новая ветка от `main`, затем применить готовую правку. Полный текст — [в конце документа](#готовая-правка); тот же файл лежит в рабочей папке, но не хранится в Git:

   ```powershell
   git apply .scratch/storage-admin-session-auth-time.patch
   ```

2. Коммит, CI, слияние.
3. Staging:

   ```powershell
   npx firebase deploy --project staging --only storage
   ```

4. Приёмка: `staging-admin` входит заново и загружает логотип уровня; затем отзывает сессии, входит ещё раз и повторяет загрузку. Запрос со старым токеном получает отказ.
5. Production отдельным разрешением: `npm run deploy:rules:prod`.

Откат: прежний набор Storage Rules.

## До выпуска исправления

На 27.12.2026 в Production два администратора, отметки отзыва нет ни у одного, загрузка логотипа должна работать. После отзыва сессий она перестанет работать до выпуска исправления. **Если есть подозрение на чужой доступ, сессии нужно отзывать сразу:** логотип подождёт. Удалять отметку ради загрузки нельзя, она защищает от старых токенов.

## Критерии готовности

- Storage Rules принимают новый вход администратора после отзыва сессий и отклоняют вход до отзыва.
- Набор Storage Rules и CI успешны.
- На Staging `staging-admin` после отзыва и нового входа загрузил логотип, старый токен получил 403.
- Production выпущен отдельным разрешением.

## Готовая правка

Основа — `a78658ae`.

```diff
diff --git a/storage.rules b/storage.rules
index 30b72001..8f10cea8 100644
--- a/storage.rules
+++ b/storage.rules
@@ -55,11 +55,14 @@ service firebase.storage {
       );
     }

+    // Unlike Firestore Rules and the emulator, live Storage Rules pass auth_time as a float,
+    // so "is int" refuses every sign-in. The value must still be a whole number.
     function administratorSessionAllowed(profile) {
       let revokedThrough = profile.get('adminSessionsRevokedThrough', null);
       let totpRequired = profile.get('adminTotpRequired', false);
       return (!('adminSessionsRevokedThrough' in profile) ||
-          (revokedThrough is int && request.auth.token.auth_time is int &&
+          (revokedThrough is int &&
+            canonicalInteger(request.auth.token.auth_time, 0, 253402300799) &&
             request.auth.token.auth_time > revokedThrough)) &&
         (totpRequired == false ||
           (totpRequired == true &&
diff --git a/tests/storage.rules.test.ts b/tests/storage.rules.test.ts
index 2c211043..4125f02f 100644
--- a/tests/storage.rules.test.ts
+++ b/tests/storage.rules.test.ts
@@ -95,15 +95,21 @@ describe('CA-SEC-05B Account role consistency', () => {
         adminTotpRequired: true,
       })
     );
-    const storage = (authTime: number, factor: string) => {
+    const storage = (authTime: unknown, factor: string) => {
       const firebase = { sign_in_provider: 'password', sign_in_second_factor: factor } as const;
       return testEnv.authenticatedContext(STORAGE_ADMIN_ID, { auth_time: authTime, firebase }).storage();
     };
     const [logo, qr] = paths();
-    await assertFails(uploadImage(storage(100, 'totp'), logo));
+    for (const authTime of [99, 100, 101.5, '101', null])
+      await assertFails(uploadImage(storage(authTime, 'totp'), logo));
     await assertFails(uploadImage(storage(101, 'phone'), qr));
     await assertSucceeds(uploadImage(storage(101, 'totp'), logo));
   });
+
+  it('does not require auth_time to be an int, which live Storage Rules never pass', () => {
+    // The emulator cannot reproduce this: it passes the claim as an int.
+    expect(loadStorageRules()).not.toMatch(/auth_time\s+is\s+int/);
+  });
 });

 beforeAll(async () => {
```
