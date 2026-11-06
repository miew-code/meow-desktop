# Модули

| Модуль | Ответственность | Главные файлы | Типовые задачи |
|---|---|---|---|
| Главное окно | обёртка борды, titlebar, taskbar | `main.js` `createWindow`, `preload.js` | кнопки −/×, падение miew.ru |
| Tray | меню, клик, автозапуск | `main.js` `createTray` | новый пункт меню |
| Виджеты | стикеры задач на столе | `widget/index.html`, `widget/preload.js`, `createWidget`/`pollWidgets` | текст, скин, фильтр задач |
| Вход | логин/пароль борды | `login/` | текст ошибки, поля |
| Апдейтер | скачать и подменить exe | `updater/`, кусок `main.js` | прогресс, EBUSY |
| Уборка | хвосты старых версий, uninstall | `cleanup.js`, `cleanup/` | значки, лишние exe |
| Скин/шрифты | картинка записки, woff2 | `build/` | новый дизайн |
| CI | exe + version.json на VPS | `.github/workflows/` | path-фильтр, секреты |

Публичные IPC: см. таблицу в корневом `AGENTS.md`. Не добавляй HTTP из renderer.

Соседний репо: `miew-code/meow-app` (API задач). Контракт: `GET/PATCH /api/tasks`, basic-auth заголовком.
