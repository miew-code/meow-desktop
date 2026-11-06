# Виджет

Хрупкий UI. Не читай весь `main.js`.

- Скин: `build/widget-design.png`. Текст не должен заезжать на Shadow.
- Спека зон: `docs/widget-zones.md`, картинка `docs/widget-layout-guide.png`.
- После CSS: `node scripts/check-widget-layout.js`.
- Данные задачи только IPC (`task:update` / `get-task`). Не добавляй `?taskId=` в `loadFile`.
- Меню ПКМ — `widget.on('system-context-menu')` в main, не HTML-меню.
- Локальные инструкции корневого AGENTS.md про layout — длинные; эта карточка заменяет их на старте.
