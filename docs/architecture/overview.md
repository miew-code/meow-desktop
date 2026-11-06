# Обзор

Electron 33, vanilla JS, один portable exe. Это обёртка над https://miew.ru, не вторая борда.

```mermaid
flowchart LR
  tray[Tray] --> mainJs[main.js]
  mainWin[Главное окно] -->|loadURL miew.ru| board[meow-app]
  widgets[Виджеты] -->|IPC| mainJs
  mainJs -->|HTTP Basic| api[miew.ru/api]
  mainJs -->|скачать exe| dl["/download/version.json"]
  cleanup[cleanup.js] --> mainJs
```

Направление зависимостей: окна и preload → `main.js` → сеть/диск. Обратно только IPC. Виджеты HTTP сами не зовут.

## Слои

1. **main-процесс** (`main.js` + `cleanup.js`) — окна, tray, креды, апдейтер, опрос задач.
2. **preload** (`preload.js`, `widget/preload.js`, `login/preload.js`, `updater/preload.js`, `cleanup/preload.js`) — узкий `contextBridge`.
3. **renderer** — HTML/CSS/JS без Node.

## Потоки

- Задачи: `pollWidgets()` каждые 30с → `GET /api/tasks?category=household` → `createWidget` / `task:update` / close.
- Креды: env → `userData/config.json` (safeStorage) → окно входа.
- Обновление: `version.json` → окно updater → внешний `meow-updater.ps1` кладёт `meow.exe` рядом с текущим файлом (имя без версии).
- Идентичность Windows: `app.setAppUserModelId('ru.miew.meow')` до `app.ready`.

## Точки входа

- Пользователь: `meow.exe` / автозапуск (в UI по-прежнему «мяу»).
- Dev: `npm start` / `npm run dev`.
- Сборка: CI `build-main.yml` (push) и `build.yml` (тег `v*`).
