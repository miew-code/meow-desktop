# Как агенту работать с meow-desktop

1. Прочитать корневой `AGENTS.md` (правила) и `docs/agents/STATUS.md` (сейчас).
2. По [docs/architecture/modules.md](architecture/modules.md) выбрать 1–3 файла. Виджет → ещё `docs/widget-zones.md` и `widget/AGENTS.md`.
3. Не читать весь `main.js`, если задача в HTML виджета / login / updater / cleanup.
4. Посмотреть, нет ли уже IPC/пункта меню для этой штуки.
5. Код → `node --check` на затронутых js. Виджетный CSS → `npm run check:widget` если есть Playwright.
6. Поднять `version` в `package.json`, если правка должна доехать пользователям.
7. Новый каталог → `build.files` + path-фильтр CI.
8. Обновить STATUS.md (и AGENTS.md, если новое железное правило).
9. Документацию архитектуры трогать только если сменились границы модулей или появился ADR.

Передача субагенту: «модуль X, файлы A/B, не трогать апдейтер». Не скармливать весь AGENTS.md второй раз — дай STATUS + modules + нужный файл.
