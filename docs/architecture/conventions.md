# Соглашения (как есть, не как хотелось бы)

- Vanilla JS/HTML/CSS. Без React/TS в этом репо.
- Комментарии по-русски, кавай в UI, техника точная.
- Semver в `package.json`: патч = фикс, минор = фича. Иначе клиент не обновится.
- Новый каталог с файлами → `build.files` + path-фильтр `build-main.yml`.
- Окна: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`.
- Данные в renderer — IPC, не `loadFile({ query })`.
- Обновлять `PORTABLE_EXECUTABLE_FILE`, перезапуск через `spawn(detached)`, не `app.relaunch()`.
- Доки едут тем же пушем: `AGENTS.md` (правила), `docs/agents/STATUS.md` (состояние).
- Имена пользователей в коде: `kitty` / `polechka` / `both` — как в meow-app.
