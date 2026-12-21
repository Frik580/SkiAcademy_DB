# CA-LAUNCH-04 — диагностика доставки Firebase Auth в Mail.ru

Проект `ski-school-staging`. Firebase Authentication использует встроенную отправку. Видимый отправитель — `noreply@auth-staging.carve.academy`. Дата прогона — 21 декабря 2026 г. Все времена ниже указаны в UTC.

## Воспроизведение

| Время | Операция | Результат |
| --- | --- | --- |
| 12:16:04 | Восстановление пароля, Gmail | Доставлено во входящие. SPF, DKIM и DMARC прошли |
| 12:16:07 | Восстановление пароля, Yahoo | Firebase принял запрос. Новое письмо в собственном ящике Yahoo не найдено. Доставка предыдущего письма восстановления подтверждена до публикации DMARC |
| 12:16:08 | Восстановление пароля, `carveacademy@mail.ru` | Firebase принял запрос. Письмо во входящих и спаме не найдено. SMTP-ответ неизвестен |
| 12:16:28 | Подтверждение регистрации, Gmail | Доставлено во входящие. SPF, DKIM и DMARC прошли |
| 12:26:20 | Повтор подтверждения регистрации, `carveacademy@mail.ru` | Единственный повтор после ограничения Firebase. Запрос принят. При проверке в 12:28 письмо в ящике не найдено |

Авторитетные DNS-серверы и публичные резолверы Google и Cloudflare вернули `v=DMARC1; p=none;` на `_dmarc.auth-staging.carve.academy`. В доставленных контрольных письмах Gmail SPF прошёл для `firebasemail.bounces.google.com`, который не выровнен с `From`. DKIM прошёл с `d=auth-staging.carve.academy` и селектором `firebase1`. Совпадение домена DKIM с `From` обеспечило DMARC PASS.

## Postmaster Mail.ru

В использованной сессии Postmaster показал форму добавления домена. Статистика для `auth-staging.carve.academy` недоступна.

1. Откройте Postmaster и проверьте домен подписи `auth-staging.carve.academy` за время прогона. На вкладках «Статистика» и «Проблемы» проверьте доставленные, спам и отклонённые письма. Статистика привязана к домену из валидной подписи DKIM. Пустая статистика сама по себе не устанавливает исход конкретного письма.
2. В ящике получателя проверьте папки и правила фильтрации, включая автоматическое перемещение или удаление писем. Если письмо найдено, сохраните папку, время, `Message-ID` и `Authentication-Results`. Если письмо отсутствует, дополните обращение в Mail.ru SMTP-логом или отчётом о недоставке, полученным от Firebase.

[Добавление домена в Postmaster](https://help.mail.ru/developers/postmaster/add/) · [Статистика Postmaster](https://help.mail.ru/developers/postmaster/statistics/) · [Диагностика недоставки Mail.ru](https://help.mail.ru/mail/faq/letters/undelivered/)

## Черновик обращения в Firebase Support

> Please trace a Firebase Authentication password-reset email for project `ski-school-staging`. Firebase accepted the `PASSWORD_RESET` request for `carveacademy@mail.ru` at 2026-12-21 12:16:08 UTC. The message was not found in Inbox or Spam. The applied sender is `noreply@auth-staging.carve.academy`. Two Gmail controls from the same project were delivered with SPF, DKIM and DMARC PASS.
>
> A single `VERIFY_EMAIL` resend for the same Mail.ru recipient was accepted at 2026-12-21 12:26:20 UTC after an earlier throttling response. For each accepted request, was the message queued, suppressed, deferred, rejected, or accepted by the recipient MX? Please provide a correlation ID or Message-ID, the sending IP, recipient MX, the SMTP reply with its enhanced status code, and any delivery status notification available.

Перед отправкой уточните, появились ли письма Mail.ru после последней проверки. В выдержках из контрольных писем оставьте заголовки и удалите ссылки с кодами действий. Обращение подготовлено для отправки владельцем.

[Firebase Support](https://firebase.google.com/support) · [Лимиты Firebase Authentication](https://firebase.google.com/docs/auth/limits)
