# AGENTS.md — инструкция для AI-агентов (meow-desktop)

Этот файл — железные правила. Карта файлов и ADR — в
`docs/architecture/README.md`. Живое состояние — `docs/agents/STATUS.md`.
Виджет — `widget/AGENTS.md`. Не читай весь репозиторий «на всякий случай».

---

## Что это вообще такое

**мяу** 💕 —情侣-трекер бытовых задач с Telegram-ботом. Этот репо (`meow-desktop`) —
**Electron-клиент** для Windows: оборачивает веб-борду https://miew.ru в desktop-приложение
с tray-иконкой и виджетами на рабочий стол.

Состоит из 3 кусков:
1. **Главное окно** — BrowserWindow, грузит `https://miew.ru` (борда). Без рамки, со своим
   кастомным titlebar (кнопки `−` / `×`), скрыто из панели задач.
2. **Tray-иконка** — системный трей Windows. ЛКМ — показать/скрыть окно. Контекстное меню:
   Показать / Скрыть / Обновить виджеты / **Проверить обновления** / **Сменить пользователя** /
   Автозапуск / Выход.
3. **Виджеты** — отдельные маленькие BrowserWindow (прозрачные, окна рабочего стола) для
   каждой `todo`-задачи. Стиль блокнота (рукописный шрифт Caveat, пастельный розовый
   фон, дырки, васи-лента). ПКМ по виджету → контекстное меню: ✓ Выполнено / ⏰ Отложить
   на 30 мин / 🚪 Убрать со стола.

## Связанный репо

- **meow-app** (`github.com/miew-code/meow-app`) — Next.js веб-борда + Telegram-бот. Этот
  репо к нему обращается по HTTP через basic-auth. Если меняется API meow-app — сюда тоже
  надо править.

## Память репо

- `AGENTS.md` — стабильные правила (этот файл), меняется редко.
- `docs/agents/STATUS.md` — живое состояние: что работает, последние изменения,
  долг, блокеры. Обновлять **в конце каждой задачи** тем же пушем.
- `docs/agents/PROMPT-FOR-AI.md` — выжимка для веб-ассистентов (z.ai и др.),
  вставляется первым сообщением в чат. Синхронизировать при смене железных правил.

## Пользователи

- **Кошечка** (Shadow, ежиха) — TG topic 263, иконка `/shadow.png`
- **Полечка** (Sonic, еж) — TG topic 265, иконка `/sonic.png`
- **Общая** — оба пользователя, TG General topic

## Доступ к API

Сервер: `https://miew.ru` (Selectel VPS `89.232.184.77`).
**Basic auth**: логин/пароль борды. **В коде кредов нет.** Порядок источников:
1. env `MEOW_BASIC_USER` / `MEOW_BASIC_PASS` (для dev),
2. `config.json` в Electron userData (шифруется safeStorage; создаётся окном
   первого входа при первом запуске / смене пользователя из tray),
3. если ничего нет — открывается окно первого входа (`login/index.html`).

При 401 от API сохранённые креды сбрасываются и окно входа переспрашивает.

## Автообновление

**ЖЕЛЕЗНОЕ ПРАВИЛО: каждый пуш в main с изменениями кода (main.js / preload.js /
widget / updater / login / cleanup / build / package.json) = подними `version`
в `package.json` в том же пуше** (минимум патч: 2.4.9 → 2.4.10). Приложение решает
«есть обновление» ТОЛЬКО сравнением версий из version.json и своей: одна и та
же версия на сервере = «у тебя самая свежая версия», сколько бы раз CI её ни
пересобрал и ни переложил. С 2026-11-10 в deploy-джобе есть проверка: если
версия не поднялась — CI ругается в TG (но выкладывает — ручная скачка
должна получать фиксы).

CI (build-main.yml / build.yml) после сборки выкладывает exe + version.json на VPS
(`/var/www/meow-download`, nginx: `/download/` смонтирован на ОБОИХ доменах —
miew.ru (по нему ходит само приложение: MEOW_API + '/download/version.json')
и desk.miew.ru (людская страница «скачать»). basic-auth тот же, каталог один).
Секреты meow-desktop: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TG_ERRORS_TOPIC`
(топик 228 — туда шлются все уведомления о сборках и релизах, тот же, что у meow-app),
`VPS_HOST`, `VPS_USER`, `VPS_PORT`, `VPS_SSH_KEY` (отдельный ключ `meow-desktop-ci-*`,
не тот, что у meow-app).

На сервере в `/var/www/meow-download/` лежит ещё `index.html` — страница
«скачать» для людей (сама читает version.json, CI её не трогает). Менять руками.
Листинга файлов нет: autoindex off в nginx. В приложение токены не вшиваются: exe качает со своего
сервера под basic-auth кредами пользователя. Версии сравниваются численно по
компонентам (1.2.1 < 1.10.0). Подмена файла: rename НАСТОЯЩЕГО exe → `.old`
новый на его место, перезапуск — spawn detached (не app.relaunch, см. урок
про portable). В dev-режиме обновление отключено.
При загрузке miew.ru (nginx 401) креды подставляет `app.on('login')` — системный
диалог пароля не появляется.

В коде (главное и виджет) — `Authorization: Basic <base64>` через заголовок. **Не** пиши
`https://user:pass@miew.ru` в URL — Electron `fetch` это игнорирует, был баг с пустыми
ответами. См. коммит `40e3eec`.

## Стек

- **Electron 33** (portable, без инсталлятора)
- **electron-builder 25** — сборка в portable `.exe`
- **auto-launch** — автозапуск при старте Windows
- Без TypeScript, без React — vanilla JS + HTML/CSS. Это максимально лёгкая обёртка над
  сайтом; ничего лишнего.

## Структура файлов

```
meow-desktop/
├── main.js              # точка входа: главное окно + tray + виджеты + IPC + креды
├── preload.js           # preload для главного окна (window.win.minimize/hide)
├── cleanup.js           # уборка старых portable-версий + uninstall
├── cleanup/             # окно «Уборка старых версий» из tray
├── login/
│   ├── index.html       # окно первого входа / смены пользователя
│   └── preload.js       # window.loginAPI.submit()
├── updater/
│   ├── index.html       # окно скачивания обновления (прогресс-бар)
│   └── preload.js       # window.updateAPI.*
├── package.json         # + секция build для electron-builder
├── build/
│   ├── icon.png         # 256×256 — иконка приложения и tray (Electron сам скейлит)
│   ├── icon-tray.png    # 32×32 — для tray на Windows
│   └── icon-16.png      # 16×16 — fallback для tray
├── widget/
│   ├── index.html       # разметка виджета (стиль блокнота)
│   └── preload.js       # preload для виджета: window.electronAPI.*
├── docs/
│   ├── widget-design.png # ОРИГИНАЛ скина записки (боевая копия — build/widget-design.png)
│   └── agents/           # STATUS.md (живое состояние) + PROMPT-FOR-AI.md
└── README.md
```

## Запуск и сборка

```bash
npm install
npm start          # dev-запуск (electron .)
npm run build      # локальная сборка (если очень нужно)
```

**Пользователям exe собирает CI, локально — не надо:**

- пуш в main, затронувший `main.js` / `preload.js` / `widget/**` / `build/**` /
  `package.json`, → `build-main.yml` сам собирает exe и обновляет его в бегущем
  prerelease **«Последняя сборка (main)»** (Releases);
- стабильный релиз — пуш тега `v*` (`build.yml`): exe прикрепляется к релизу
  с changelog;
- доки/README-правки сборку не запускают (path-фильтр);
- проверка сборки руками: Actions → «build-windows» → Run workflow.

Сборка идёт в `dist/`. Готовый `.exe` — portable, можно запускать с флешки или
перекидывать по сети.

## Архитектура IPC

```
[Главное окно (борда)]
  ↓ window.win.minimize()   →  ipcMain 'win:minimize'
  ↓ window.win.hide()       →  ipcMain 'win:hide'

[Виджет]
  ↓ window.electronAPI.closeWidget()       →  ipcMain 'close-widget'

[Окно входа / обновления]
  ↓ window.loginAPI.submit(user, pass)     →  ipcMain.handle 'login:submit'
  ↓ window.updateAPI.cancel()              →  ipcMain 'update:cancel'
  ↑ ipcRenderer.on 'update:progress'       ← main шлёт {stage, received, total}
  ↑ ipcRenderer.on 'update:error'          ← main шлёт текст ошибки
  ↓ window.electronAPI.completeTask(id)     →  ipcMain.handle 'complete-task'
  ↓ window.electronAPI.postponeTask(id)    →  ipcMain.handle 'postpone-task'
  ↓ window.electronAPI.requestTask(id)     →  ipcMain.handle 'get-task' (из кэша lastTasksCache)
  ↓ window.electronAPI.getResource(path)   →  ipcMain.handle 'get-resource' (картинки за auth → data-URL)
  ↑ ipcRenderer.on 'task:update'           ← main пушит актуальный таск каждые 30с
```

`complete-task` и `postpone-task` шлют `PATCH /api/tasks/:id` на meow-app с правильным
`Authorization` заголовком. После PATCH main сразу вызывает `pollWidgets()` — виджет
получает обновлённые данные через `task:update` (или закрывается, если задача ушла из todo).

`get-task` — виджет при старте запрашивает свой таск из кэша `lastTasksCache` (чтобы не
делать своего HTTP-запроса). Main пушит обновления через `task:update` каждые 30с.

## Кастомный titlebar

Главное окно — `frame: false, titleBarStyle: 'hidden'`, **видно в панели задач**
(`skipTaskbar` убран в v1.5.0 — раньше окно было tray-only, и кнопки «−» и «×»
делали одно и то же). Теперь «−» = `mainWindow.minimize()` (в taskbar), «×» =
`mainWindow.hide()` (в трей) — разные функции.

Titlebar — **отдельная полоска сверху** (не сливается с хедером miew.ru):
- `body { padding-top: 32px !important; }` — контент борды сдвинут вниз на 32px;
- `header { top: 32px !important; }` — sticky-хедер сайта при скролле прилипает
  к y=32, а не к y=0 (иначе уезжал бы под titlebar);
- `.meow-titlebar` — `position: fixed; top:0; height:32px; z-index:99999` с своим
  фоном `rgba(255,245,247,0.95)` + `backdrop-filter: blur(8px)` + разделитель
  снизу. Кнопки 40×32px, font-size 18px.

Вставляется через `mainWindow.webContents.insertCSS()` + `executeJavaScript()`
**после** `did-finish-load`. Это работает, потому что сайт miew.ru нам не
принадлежит (в этом репо), менять разметку борды мы не можем.

Если в будущем хочется красивее — лучше поднять свою обёртку (loadURL на локальный HTML
с iframe), но пока этот подход ок.

## Виджеты: как работают

1. `pollWidgets()` каждые 30 сек зовёт `GET /api/tasks?category=household`
2. Фильтрует `status === 'todo'`, обновляет кэш `lastTasksCache`
3. Для новых задач создаёт BrowserWindow (`createWidget(task.id, task)`),
   позиция — со сдвигом `(120 + size*30)`, чтобы виджеты не стакались
4. Для задач, ушедших из todo — закрывает виджет
5. Для существующих виджетов — пушит `task:update` с актуальными данными через `webContents.send`
6. Виджет **не делает своих HTTP-запросов** — только IPC (`requestTask` на старте + слушатель `task:update`)
7. Виджет перетаскивается (`-webkit-app-region: drag` на body)
8. При ошибке API в `complete-task`/`postpone-task` — виджет показывает тостер с ошибкой

## Дизайн виджета

Два слоя внешнего вида (сама записка):
1. **Скин-картинка** `build/widget-design.png` (рисованная записка, 1097×1100,
   прозрачные поля; копия-оригинал — `docs/widget-design.png`): если файл
   загрузился, виджет рисуется ею (класс `body.has-design`): картинка
   растянута на всё окно `100%×100%`, текст лежит прямо на рисунке, вокруг
   записи — прозрачность окна, CSS-радиус/тень сняты (края нарисованы в
   картинке). Картинка обязана быть в `build.files` — иначе в exe её не
   будет и все увидят только фолбэк.
2. **Фолбэк — CSS-блокнот**, если картинки нет: линии, дырки, васи-лента,
   скрепка рисуются стилями (классика ниже).

Стиль блокнота-тетради:
- Шрифты: Caveat (рукописный, для заголовка/описания) + Nunito (для подписей)
- Фон: пастельный розовый градиент `#FFF5F7 → #FFE8F0`
- Линии блокнота (горизонтальные, фиолетовые)
- Красная вертикальная линия слева (как в школьной тетради)
- Дырки от блокнота слева (5 штук)
- Декор: кнопка сверху (розовая), скрепка, сердечки, васи-лента снизу
- Статичный стикер Shadow вшит в скин (правый верхний угол). JS-added динамический стикер убран в v1.5.2 — дублировал вшитый

Размер: 470×500 (с v1.7.0; было 360×480 в v1.5.0, 240×360 до того), можно ресайзить
(min 350×420). Прозрачный фон. Обычные окна: лежат на рабочем столе, другие окна
их перекрывают (alwaysOnTop убран 2026-11-03 по просьбе пользователей).

### Расположение текста в виджете

С v2.0.0 — **CSS `shape-outside` через `float: right` зону `.sticker-exclusion`**.
Текстовые блоки лежат в normal flow внутри `.content` (position absolute, inset:0,
padding 75/50/80/70) и автоматически обтекают невидимую зону поверх стикера Shadow.
`.reminder` и `.refresh-btn` — `position: absolute` (вне normal flow). Подробнее —
в комментарии в начале секции `.sticker-exclusion` в `widget/index.html` (там же
инструкция по калибровке под новый скин).

**Калибровка `.sticker-exclusion` под новый `widget-design.png`** (если Shadow
сдвинулся/изменился в дизайне):
1. Открой `build/widget-design.png` (1097×1100) в редакторе, обведи Shadow
   прямоугольником → получишь `x0..x1, y0..y1` в пикселях картинки.
2. Переведи в координаты виджета 530×500:
   `wx = x * 530 / 1097`,  `wy = y * 500 / 1100`.
3. В CSS `.sticker-exclusion`:
   - `width  = (wx1 - wx0) + 10`  (5px запас с каждой стороны)
   - `margin-right = 480 - (wx1 + 5)`  (480 = content-right = 530 - padding-right 50)
   - `height = (wy1 - wy0) + 20`  (10px запас с каждой стороны)
   - `margin-top = wy0 - 75 - 10`  (75 = padding-top)
4. **Не используй `shape-outside: ellipse()`** — он сужает зону по краям и
   открывает уши/хвост Shadow. Простой прямоугольник надёжнее. Был баг в v2.0.0.

Текущие значения (v2.0.1): Shadow ≈ x=338..430, y=102..222 → exclusion width 117,
height 145, margin-top 20, margin-right 35 → bbox x=328..445, y=95..240.

> ⚠️ Таблица ниже — ИСТОРИЧЕСКАЯ (раскладка v2.0.x, float/exclusion).
> Актуальная раскладка (v2.4.2+, абсолютное позиционирование) —
> `docs/widget-zones.md`; блоков header-label / to-line / category-line /
> priority-line (убран в v2.5.4) в виджете НЕТ.

| Блок | Layout | Шрифт | Что отображает |
|---|---|---|---|
| `.header-label` («Новая задачка!») + `.tag-line` (`#tag`) | inline на одной строке (выше exclusion'а, y≈77) | **Comfortaa** 16px / 12px 800 uppercase | статичный лейбл + `task.tag` |
| `.sticker-exclusion` | `float: right`, width 117, height 145, margin-top 20, margin-right 35 | — | невидимая зона, обтекаемая текстом |
| `.main-task` | `display: inline-block`, `max-width: 60%`, на розовой плашке | **Caveat** 16px 800 uppercase | `task.title` |
| `.subtask` | normal flow, обтекает exclusion | **Comfortaa** 11px 600 uppercase | `task.description` |
| `.to-line` | normal flow, `text-align: right`, обтекает exclusion | **Comfortaa** 14px 600 | «Кому: » + `USER_LABELS[task.assignedTo]` |
| `.from-line` | normal flow, `text-align: right` | **Comfortaa** 14px 600 | «От: » + `USER_NAMES_FROM[task.createdBy]` |
| `.category-line` | normal flow (ниже exclusion) | **Comfortaa** 11px 400 | «Категория: » + `CATEGORY_LABELS[task.category]` |
| `.priority-line` | normal flow (ниже exclusion) | **Comfortaa** 15px 600 | «Приоритет: » + `PRIORITY_LABELS[task.priority]` |
| `.reminder` | `position: absolute; bottom: 80px; left: 70px; right: 50px` | **Comfortaa** 20px 700, ярко-розовый | v2.5.5: urgent→«Срочная 🔥»; paused→😴; `remindEvery5Min`→«🔔 каждые 5 мин»; `dueAt`→«⏰ напомню» (МСК); recurrence→🔁; иначе пусто (дефолтного nag больше нет) |
| `.refresh-btn` | `position: absolute; bottom: 110px; right: 55px` (внутри листа, между приоритетом и напоминанием) | **Comfortaa** 26px, ↻ | кнопка обновления — при клике шлёт IPC `widget:refresh`, main зовёт `pollWidgets()`, крутится пока не придёт `task:update` |

Шрифты (с v1.8.0): **Comfortaa** (geometric rounded, Cyrillic ✓) для тела +
**Caveat** (handwritten) для `.main-task` (с v1.9.1 — раньше был для `.header-label`).
`@import` грузит `Caveat:wght@400;700` + `Comfortaa:wght@400;500;600;700;800`.

urgent-бейдж «🔥 СРОЧНО» на title убран (v1.4.0) — приоритет был виден
строкой «Приоритет: Срочная». С **v2.5.4 слова «Приоритет» нет вообще**
(условие владельца): обычная — блок не показывается, срочная — строка
reminder = «Срочная 🔥» вместо «напомню: …». Иконки персонажа в строке «Кому:» тоже нет. JS-added
динамический стикер в правом верхнем углу убран (v1.5.2) — дублировал вшитый
в скин Shadow; остался только статичный стикер из скин-картинки. IPC `get-resource`
и `getResource` в preload оставлены (могут пригодиться для будущих картинок).

## Протокол разработки (ВАЖНО)

1. **Все изменения — только через git.** Не правь файлы напрямую на чьём-то ноуте —
   запушь в репо, пусть пользователь сделает `git pull`.
2. **Перед началом работы**: `git fetch origin && git status`. Если `origin/main` ушёл
   вперёд — сначала `git pull --rebase origin main`.
3. **Перед пушем**: снова `git fetch origin`. Если `main` уехал — `git rebase origin/main`,
   потом пуш.
4. **Никогда не используй `--force`** без явного согласия пользователя. Force-push
   применялся один раз (коммит `0b4d883` и далее) — когда родной main на GitHub случайно
   перетёрли кодом из meow-app. Это **исключение**, а не правило.
5. **`package.json` → `build.files`** должен включать все файлы, нужные в `.exe`:
   `main.js`, `preload.js`, `cleanup.js`, `widget/**/*`, `login/**/*`, `updater/**/*`,
   `cleanup/**/*`, иконки из `build/`. Без preload скрипты не попадут в asar-архив.
   **`artifactName` всегда `meow.${ext}`** — без версии в имени файла. Версия
   живёт в `package.json` и tray. `version.json` на сервере тоже `exe: "meow.exe"`.
6. **`signAndEditExecutable: false`** — обходим ошибки с winCodeSign на винде без
   сертификата. Держится в секции `build.win`, дублировать в npm-скрипте не нужно.
7. **Локальный dev**: `npm start` запускает Electron на текущей машине. `npm run dev`
   — то же, но с флагом `--dev` (открывает DevTools в detach-режиме). Сайт miew.ru
   должен быть доступен (нужен интернет).
8. **`sandbox: true`** в `webPreferences` всех окон — preload использует только
   `contextBridge` + `ipcRenderer`, что работает в sandboxed-режиме.
9. **`did-fail-load`** на главном окне показывает экран «не получилось достучаться»
   с кнопкой «Попробовать снова», а не белый экран.
10. **Не передавай данные в `loadFile({ query })`.** После перезагрузки portable
    живёт в новом `%TEMP%` с кириллицей в пути — Chromium может показать HTML
    как текст («код вместо виджета»). Данные в окна — через IPC `page:init` /
    `task:update`.
11. **`app.setAppUserModelId('ru.miew.meow')` обязателен** (и `win.setAppDetails`).
    Без стабильного ID каждый запуск portable = новый значок «мяу.exe» в
    настройках панели задач. Не убирать. Рядом должен быть ярлык Пуска
    `мяу.lnk` с тем же id (`ensureAppShortcut`) — иначе Windows пишет «Electron».

## Опыт / грабли (обновлять при находках!)

### Одна и та же версия = невидимые фиксы (2026-11-10, v2.4.9)
После бампа 2.4.9 агент запушил ещё 5 фиксов иконки БЕЗ подъёма версии. CI
честно пересобирал и перекладывал exe 5 раз, TG радостно писал «обновится
само» — но клиент сравнивает версии, видит свою же 2.4.9 и не обновляется.
Пять фиксов не дошли ни до одного пользователя с автообновлением. Правило:
бамп версии едет В ТОМ ЖЕ пуше, что и код (см. раздел «Автообновление»);
в CI теперь страховка-предупреждение. Заодно выяснилось: run #72 последнего
фикса кто-то отменил вручную — перед деплоем всегда смотри, что последний
run зелёный.

### Раскладка владельца = истина; спека и валидатор следуют за ней (v2.4.2 → v2.5.0 → v2.5.1)
Спека docs/widget-zones.md писалась 04.11 под старый крашеный скин; скин потом
сменился (v2.1.0 «пустая подложка + отдельный стикер ёжика») и владелец
переделал раскладку в виджет-редакторе (v2.4.2), а спека/валидатор остались
до-редакторными. v2.5.0 «починил» рабочий дизайн под старую спеку — владелец
увидел другой виджет; v2.5.1 откатил и перемерил спеку по факту. Уроки:
(1) раскладка из редактора — источник истины, спека вторична; (2) сменил
скин/раскладку — в том же коммите перемерь ОБЕ таблицы зон (запретные
меряются по подложке build/widget-design.png, не по прошлой спеке) и ids
блоков в валидаторе (v2.4.2 убрала 3 блока — валидатор молча падал 4 дня);
(3) зелёный валидатор ≠ правильный дизайн: он зелёный против той спеки, что в
нём зашита. Дизайн «выглядит сломанным» относительно спеки — сначала спроси
владельца, не чини сам.

### Не инжектить absolute-кнопки в карточки борды (v2.4.9 → v2.5.0)
Кнопка «показать виджет» жила инжектом: insertCSS + MutationObserver на весь
body + position:absolute. Пять коммитов подряд таскали её по углам (right:8 →
right:32 при Flame → span[title]-селектор → левый верхний угол → opacity 0.35),
но она продолжала наезжать на Flame, стикер и заголовок: absolute поверх
flow-layout в принципе нестабилен — карточка React, содержимое переменное.
Правильный путь: борда — наш же репо (meow-app), кнопка рендерится там
нативно в потоке карточки (task-card.tsx), видна только при window.win
(preload). Инжект в страницу борды — только для того, что нельзя менять в
meow-app (titlebar). Заодно исчезли мёртвые клики: кнопка больше не рендерится
на done-карточках и чужих задачах (зеркалит фильтр pollWidgets).

### Имя файла без версии (v2.4.7+)
На диске всегда `meow.exe` (ASCII: кириллица `мяу.exe` ломала PowerShell
`-FilePath` и автозапуск). Не возвращать `meow-desktop-${version}.exe`.
Апдейтер пишет в `dirname(current)/meow.exe` и удаляет старое имя.
Не мигрировать на старте — лишний close+relaunch, пользователь думает
что приложение сломалось. Переименование только при следующем обновлении.

### 2.4.5 закрывается и не открывается после обновления
Перезапуск делает **старый** exe своим ps1, не новый. В 2.4.5 было
`Start-Process -FilePath` — падает на кириллице в пути. Файл на диске
уже новый, его надо запустить руками. С 2.4.8 апдейтер пробует
LiteralPath, ShellExecute и `cmd start`, а если новое не встало —
поднимает старое, чтобы не оставлять пользователя с пустым столом.

### Куча «мяу.exe» в выборе значков панели задач (v2.4.4–v2.4.5)
Portable exe каждый запуск распаковывается в новый `%TEMP%`. Windows без
`AppUserModelId` считает каждый путь новым приложением. Лечится стабильным
`ru.miew.meow`. Список в «Параметрах» живёт в `NotifyIconSettings` + кэше
`TrayNotify\IconStreams` — без сброса кэша и перезапуска explorer страница
не обновляется. «Обновить список» в окне уборки смотрит только файлы на
диске. Не переходить на NSIS только ради этого.

### Виджет показывает исходный код после перезагрузки (v2.4.4)
`loadFile(..., { query: { taskId } })` на `file://` с кириллическим путём
после reboot открывал HTML как текст. Данные передаём IPC'ом, без query.

### Auth в URL не работает
`fetch('https://user:pass@miew.ru/api/...')` — Electron `fetch` игнорирует `user:pass@`
в URL. Используй заголовок `Authorization: Basic <base64>`.

### Tray иконка пустая
После сборки в portable `.exe` иконка трея может быть пустой. Причины:
1. Файл не попал в asar — проверь `build.files` в `package.json`
2. Размер слишком большой — Windows требует 16×16 или 32×32. Сейчас в `build/icon-tray.png`
   лежит 32×32, fallback `icon-16.png` 16×16.
3. `nativeImage.createFromPath(...).isEmpty()` вернёт true если файл не найден.

### `chrome_100_percent.pak: Access is denied` при сборке
Прошлое приложение ещё запущено или антивирус сканирует. Закрыть все процессы
(`meow-desktop.exe`, `electron.exe`, `app-builder.exe`), удалить `dist/`, добавить
папку в исключения AV, пересобрать.

### Кастомные эмодзи в tray-меню
Windows native menu не показывает многие эмодзи (🌸, 🐾, 🚀). Использовать юникод-символы
или текст без эмодзи. В текущем меню эмодзи убраны по этой причине (коммит `f34aeaf`).

### Картинки за basic-auth не грузятся в <img>
Стикеры персонажей (`/shadow.png`, `/sonic.png`) лежат на сервере под nginx
basic-auth. `<img src>` из рендерера **не шлёт Authorization** — картинка тихо
падала (401 + onerror → display:none), стикеры пропадали. Раньше работало только
потому, что креды вшивались в URL (`https://user:pass@…`) — это убрали при
инциденте. Правильный путь: рендерер просит main через IPC 'get-resource' по
**относительному пути**, main качает с заголовком и отдаёт base64 data-URL
(кэш resourceCache, сбрасывается при смене пользователя).

### Одноэлементность и rename-блокировки Windows
- `app.requestSingleInstanceLock()` обязателен: без него две копии параллельно
  обновляют один exe (EBUSY) и дублируют трей.
- Любой rename/подмена файла на Windows обёрнут в `renameWithRetry` — 12 ретраев
  с экспоненциальным backoff'ом (500ms → 15s), суммарно ~78 секунд. EBUSY/EPERM
  почти всегда временная блокировка антивирусом/индексатором.
- **Отложенное обновление (v1.5.1)**: если 78 секунд не помогли (антивирус
  ~минуту проверял и не отпустил) — `runUpdate` в catch ловит EBUSY/EPERM и
  сохраняет `userData/pending-update.json` + `userData/meow-update.exe`
  (tmpPath перенесён из OS temp в userData — персистентно). При следующем старте
  приложения `applyPendingUpdate()` вызывается первой в `app.whenReady`, до
  `loadStoredCreds`: на старте файлы обычно свободны (антивирус уже отсканировал),
  rename проходит с короткими ретраями (500/1000/2000/4000ms). Если вышло —
  spawn нового exe + `app.exit(0)`. Если нет — pending остаётся до следующего
  старта. Безопасность: если `app.getVersion() === pending.version` → уже
  обновились, чистим. Если tmpPath не существует → чистим.
- **Внешний PowerShell-обновитель (v1.6.0 .bat → v1.8.1 PowerShell)** — основной
  механизм. Если 78с rename не пробили — `runUpdate` в catch пишет
  `userData/meow-updater.ps1` и spawn'ит `powershell.exe -ExecutionPolicy Bypass
  -NoProfile -File meow-updater.ps1` detached + `windowsHide: true`. Скрипт:
  ждёт завершения процесса приложения (`Get-Process -Id`, каждую секунду), потом
  `Copy-Item -LiteralPath temp → exe -Force` с ретраями (30 × 2с = ~минуту),
  `Start-Process exe`, удаляет temp. Файл в момент копирования никем не занят.
  Само приложение закрывается (`app.exit(0)` через 3 секунды). PowerShell вместо
  .bat (v1.8.1): cmd.exe `copy` + `chcp 65001` ненадёжно работает с кириллицей
  в путях (userData содержит «мяу»), PowerShell handle'ит UTF-8 нативно через
  `-LiteralPath`. Скрипт пишется как UTF-8 with BOM (для PS 5.1). Pending update
  (v1.5.1) остаётся как fallback если spawn упал.
- Во время ретраев в окно `updater` пушится `update:progress` с
  `{stage:'install', retry:{attempt, max}}` — пользователь видит «попытка N из M».
- Инцидент 2026-11-04: на v1.3.2/v1.4.0 ретраев было всего 6 по 250ms (3.75с) —
  антивирус не успевал отпустить свежескачанный exe, автообновление валилось.
- Инцидент 2026-11-05: на v1.4.1/v1.5.0 ретраи удлинены до 78с, но даже 13
  попыток не помогло — антивирус держал файл дольше минуты. Без отложенного
  обновления пользователь не мог обновиться никак.
- Инцидент 2026-11-05 (2): на v1.5.1 pending update не помогал — антивирус
  перепроверял exe на старте приложения и опять блокировал rename. Батчик
  надёжнее: копирует когда приложения уже НЕТ в памяти.
- Инцидент 2026-11-05 (3): на v1.6.0 .bat-обновитель появлялся в окне cmd, но
  копирование не происходило — cmd.exe `copy` с `chcp 65001` не хавает кириллицу
  в путях (`мяу` в userData). Заменили на PowerShell (v1.8.1) — `Copy-Item
  -LiteralPath` handle'ит UTF-8 нативно + `windowsHide: true` прячет окно.

### Portable-сборка работает из %TEMP% (главная ловушка)
Portable exe electron-builder самораспаковывается при каждом запуске и
работает КОПИЕЙ из временной папки: `app.getPath('exe')` и `process.execPath`
указывают на temp-копию, а не на файл пользователя. Что из этого следует:
- обновлять надо `process.env.PORTABLE_EXECUTABLE_FILE` (fallback — exe path,
  для не-portable сборки он же и есть);
- перезапуск через `app.relaunch()` поднимает temp-копию, которую portable-обёртка
  удалит при выходе → приложение гасло и не поднималось. Правильно:
  `spawn(настоящийExe, [], {detached: true, stdio: 'ignore'}).unref()` + `app.exit(0)`;
- автозапуск, зарегистрированный по temp-пути, после перезагрузки молча не
  работает — регистрировать путь из PORTABLE_EXECUTABLE_FILE и переустанавливать
  на каждом старте portable (пока включён).
Инцидент 2026-11-03: v1.2.1/v1.2.2 «успешно» обновляли temp-копию: приложение
гасло, не перезапускалось, файл у пользователя оставался старым.

### Auto-launch глючит на win
`auto-launch` иногда кидает исключения на свежих виндах. Обёрнуто в `try/catch` — если
не работает, приложение всё равно стартует. Пользователь может вручную включить из
tray-меню.

### scp-экшены не работают на windows-раннере
`appleboy/scp-action` на windows-latest падает: «Unsupported platform mingw64».
Для выкладки exe на сервер не пытайся слать scp прямо из windows-джоба: exe
передаётся через artifact, а выкладывает его отдельный ubuntu-джоб
(`deploy-download`). Схема рабочая — не «упрощать» обратно в один job.

### GitHub-секреты читаются один раз
Создать/заменить секрет можно всегда (`gh secret set …`, работает и с пайпом
с сервера), но **прочитать значение** созданного секрета нельзя никогда — так
устроен GitHub. Нужны значения прод-секретов — бери молча с сервера (`.env`)
или генерируй новые ключи; в чат/лог значения не выводить.

### USER_LABELS были перепутаны (v1.4.0)
В `widget/index.html` мапа `USER_LABELS` (для строки «Кому:») была инвертирована
относительно `task.assignedTo` по schema meow-app (kitty = Кошечка, polechka = Полечка):
было `kitty: 'Полечке', polechka: 'Кошечке'` — получалось «Кому: Полечке» для задачи,
назначенной Кошечке. Исправлено: `USER_LABELS.kitty = 'Кошечке'`,
`USER_LABELS.polechka = 'Полечке'`. Заодно `USER_FROM` переименована в `USER_NAMES_FROM`,
значения без префикса «от » — префикс «От: » добавляется в коде.

### Force-push 2026-11-03
Родной main на GitHub случайно перетёрли кодом из meow-app (видимо ошибочный push без
`.gitignore` или с копией репо). Пришлось `git reset --hard <последний Electron коммит>`
+ `git push --force-with-lease`. Если снова такое случится — последний чистый Electron
коммит в `git reflog` локального клона.

## TODO (что ещё не сделано)

- [x] Сохранение позиции виджетов между перезапусками (`userData/widget-positions.json`, v2.4.3)
- [x] Уборка хвостов portable-версий / uninstall из tray (v2.4.4)
- [ ] Тёмная тема для виджетов и/или главного окна
- [ ] Ночной режим (тишина ночью для напоминаний)
- [ ] Ежедневный summary задач
- [ ] Уведомления из виджета (звук / blink при новой задаче)
- [ ] Полноценная синхронизация с Telegram-ботом (отметка в виджете → бот шлёт в топик)
- [ ] Превью стикеров в виджете (сейчас только персонаж в углу, без выбора стикера)
- [ ] Перетаскивание виджета с сохранением позиции (есть перетаскивание, нет сохранения)

## Контакты

- Домен: https://miew.ru
- Сервер: `root@89.232.184.77` (Selectel VPS, Ubuntu)
- GitHub org: https://github.com/miew-code
- Этот репо: https://github.com/miew-code/meow-desktop
- Основной репо (веб-борда + бот): https://github.com/miew-code/meow-app
