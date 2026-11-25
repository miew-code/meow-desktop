// scripts/check-widget-layout.js
// Валидатор раскладки виджета. Рендерит widget/index.html через Playwright
// с тестовым таском в ДВУХ размерах (530×500 и 250×250), измеряет реальные
// bbox'ы текстовых блоков и проверяет:
//  1) каждый блок попал в свою целевую зону (см. docs/widget-zones.md);
//  2) ни один блок не пересекает запретные зоны (Shadow, декор);
//  3) никто не вылезает за границы виджета 530×500;
//  4) (v2.5.2) reminder отцентрован: центр строки ≈ 265 (50% ширины 530);
//  5) (v2.5.2) мини-виджет 250×250 (дефолтное окно): reminder одной строкой,
//     по центру и в границах; fromLine в границах.
//  6) (v2.5.3) fromLine («От: …») одной строкой на ОБЕИХ размерах:
//     раньше на 250×250 автор («Кошечки»/«Полечки») уезжал на вторую строку.
//  7) (v2.5.4) блока приоритета НЕТ в DOM; срочная → reminder = «Срочная 🔥»;
//     обычная → «⏰ напомню: …» одной строкой. Сценарии: urgent и normal.
// Сохраняет скриншоты обоих размеров для VLM-проверки.
//
// Запуск из корня meow-desktop:
//   node scripts/check-widget-layout.js
//   (при глобальном playwright: NODE_PATH=$(npm root -g) node …)
//
// Выход:
//   0 — всё окей
//   1 — есть проблемы (выводит описание)
//   2 — окружение сломано (нет файла/браузера)
//
// Зависимости: playwright. Установка:
//   npm i -D playwright
//   npx playwright install chromium
//
// Если не получается запустить — открой скриншоты руками и сверься
// с docs/widget-layout-guide.png.

const { chromium } = require('playwright')
const path = require('path')
const fs = require('fs')

const REPO_ROOT = path.join(__dirname, '..')
const WIDGET_HTML = path.join(REPO_ROOT, 'widget', 'index.html')
const OUT_DIR = path.join(REPO_ROOT, 'download')

// Целевые зоны в пикселях виджета 530×500 (из docs/widget-zones.md).
// v2.5.1: зоны = раскладка из виджет-редактора (v2.4.2, «widget-layout (1).css»),
// утверждённая владельцем 10.11 — измерены по живому рендеру.
// v2.5.2: reminder отцентрован (left 50% + translateX(-50%), top 75.60%) —
// зона перемерена (110,372 → 420,408); fromLine сдвинут левее (left 44%) —
// зона 228,452 → 347,479. Убранные блоки (headerLabel, toLine, categoryLine)
// в зонах отсутствуют.
// v2.5.3: fromLine расширен влево (left 38.57%, width 26%, правый край
// прежний 64.57% — текст не сдвинулся, но больше не переносится) —
// зона перемерена: 199,452 → 347,479.
const TEXT_ZONES = {
  tag_line:     { x0: 68,  y0: 300, x1: 380, y1: 326, minOverlap: 60 },
  title:        { x0: 112, y0: 79,  x1: 400, y1: 170, minOverlap: 60 },
  description:  { x0: 63,  y0: 215, x1: 460, y1: 253, minOverlap: 40 },
  fromLine:     { x0: 199, y0: 452, x1: 347, y1: 479, minOverlap: 60 },
  reminder:     { x0: 110, y0: 372, x1: 420, y1: 408, minOverlap: 60 },
  refreshBtn:   { x0: 67,  y0: 162, x1: 110, y1: 200, minOverlap: 80 },
}

// Запретные зоны — текст НЕ должен пересекать ни одну (даже частично).
// v2.5.1: перемерены по ФАКТИЧЕСКОЙ подложке build/widget-design.png (v2.1.0:
// «пустая подложка + отдельный стикер ёжика») и CSS .shadow-sticker. Красная
// тетрадная вертикаль из старого скина удалена — в новой подложке её нет.
const FORBIDDEN = {
  shadow:           { x0: 405, y0: 41,  x1: 530, y1: 176 },
  push_pin:         { x0: 229, y0: 12,  x1: 311, y1: 66  },
  paperclip:        { x0: 424, y0: 19,  x1: 483, y1: 98  },
  pixel_hearts:     { x0: 71,  y0: 84,  x1: 109, y1: 151 },
  binder_clip:      { x0: 18,  y0: 237, x1: 68,  y1: 294 },
  washi_tape_left:  { x0: 16,  y0: 373, x1: 90,  y1: 472 },
  washi_tape_floral:{ x0: 382, y0: 405, x1: 478, y1: 474 },
  holes_row:        { x0: 103, y0: 26,  x1: 325, y1: 66  },
}

// Дизайнерские допущения v2.4.2 (reminder мог заходить на левую васи-ленту)
// ОТМЕНЕНЫ в v2.5.2: reminder отцентрован и не должен пересекать декор вовсе
// (низ reminder не доходит до washi_tape_floral, запас ≥2px).
const ALLOWED_ON = {}

const MOCK_TASK = {
  id: 'check-1', status: 'todo',
  title: 'Помыть посуду и протереть стол на кухне',
  description: 'Не забыть про плиту и раковину, вынести мусор вечером',
  tag: 'кухня', assignedTo: 'kitty', createdBy: 'polechka',
  category: 'household', priority: 'urgent',
  dueAt: new Date(Date.now() + 1000 * 60 * 30).toISOString(),
  remindPaused: false,
}

// Площадь пересечения двух прямоугольников в % от площади ПЕРВОГО.
function overlapPct(a, b) {
  const ix0 = Math.max(a.x0, b.x0), iy0 = Math.max(a.y0, b.y0)
  const ix1 = Math.min(a.x1, b.x1), iy1 = Math.min(a.y1, b.y1)
  if (ix1 <= ix0 || iy1 <= iy0) return 0
  const inter = (ix1 - ix0) * (iy1 - iy0)
  const aArea = (a.x1 - a.x0) * (a.y1 - a.y0)
  return aArea <= 0 ? 0 : (inter / aArea) * 100
}

// Заполняет DOM тестовым таском — логика 1:1 как renderTask из index.html
// (v2.5.4: включая «срочная → Срочная 🔥, обычная → ⏰ напомню: …») — и
// возвращает bbox'ы всех блоков. Выполняется В СТРАНИЦЕ.
const fillAndMeasure = () => {
  document.body.classList.add('has-design')
  const task = window.__MOCK_TASK
  const $ = id => document.getElementById(id)
  // Стикер ёжика: в живом приложении его показывает renderTask при has-design.
  // Валидатор кормит DOM напрямую — повторяем логику, чтобы скриншот был честным.
  const st = $('shadowSticker')
  if (st) st.style.display = document.body.classList.contains('has-design') ? 'block' : 'none'
  $('tagLine').textContent = '#' + task.tag; $('tagLine').style.display = 'inline'
  $('title').textContent = task.title
  $('description').textContent = task.description; $('description').style.display = 'block'
  $('fromLine').textContent = 'От: Полечки'; $('fromLine').style.display = 'block'
  // v2.5.5: как reminderLabel в widget/index.html (МСК, без дефолтного nag)
  let rem = ''
  if (task.priority === 'urgent') {
    rem = 'Срочная 🔥'
  } else if (task.remindPaused) {
    rem = '😴 напоминания на паузе'
  } else if (task.remindEvery5Min) {
    rem = '🔔 каждые 5 мин'
  } else if (task.dueAt) {
    const d = new Date(task.dueAt)
    rem = '⏰ напомню: ' + d.toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
    })
  } else if (task.recurrence === 'daily') {
    rem = '🔁 каждый день'
  } else if (task.recurrence === 'weekly') {
    rem = '🔁 по дням'
  } else if (task.recurrence === 'monthly') {
    rem = '🔁 каждый месяц'
  } else if (task.recurrence === 'yearly') {
    rem = '🔁 каждый год'
  }
  $('reminder').textContent = rem

  const ids = {
    tag_line: 'tagLine',
    title: 'title',
    description: 'description',
    fromLine: 'fromLine',
    reminder: 'reminder',
    refreshBtn: 'refreshBtn',
  }
  const result = { priorityGone: !document.getElementById('priorityLine') }
  for (const [key, id] of Object.entries(ids)) {
    const el = document.getElementById(id)
    if (!el) { result[key] = { missing: true }; continue }
    const r = el.getBoundingClientRect()
    result[key] = {
      x0: Math.round(r.left), y0: Math.round(r.top),
      x1: Math.round(r.right), y1: Math.round(r.bottom),
      w: Math.round(r.width), h: Math.round(r.height),
      text: el.textContent.trim().substring(0, 40),
    }
  }
  return result
}

// Рендерит виджет в заданном размере в ДВУХ сценариях (urgent и normal),
// возвращает { boxes, boxesNormal, shotPath }. Скриншот — сценарий urgent
// (канонический вид v2.5.4: «Срочная 🔥», блока приоритета нет).
async function measureWidget(browser, size, shotName) {
  const ctx = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 2,
  })
  await ctx.route('https://fonts.googleapis.com/**', r => r.abort())
  await ctx.route('https://fonts.gstatic.com/**', r => r.abort())
  const page = await ctx.newPage()
  await page.addInitScript(`
    window.__MOCK_TASK = ${JSON.stringify(MOCK_TASK)};
    window.electronAPI = {
      closeWidget: () => {}, completeTask: async () => ({ok:true}),
      postponeTask: async () => ({ok:true}),
      requestTask: async () => window.__MOCK_TASK,
      getResource: async () => '', refresh: () => {},
      onTaskUpdate: () => () => {},
    };
  `)

  const url = 'file://' + WIDGET_HTML + '?taskId=check-1'
  await page.goto(url, { waitUntil: 'load' })
  const boxes = await page.evaluate(fillAndMeasure)

  fs.mkdirSync(OUT_DIR, { recursive: true })
  const shotPath = path.join(OUT_DIR, shotName)
  await page.screenshot({ path: shotPath })

  // v2.5.4: второй сценарий — обычная задача, строка reminder = «⏰ напомню: …»
  await page.evaluate(() => { window.__MOCK_TASK.priority = 'normal' })
  const boxesNormal = await page.evaluate(fillAndMeasure)

  await ctx.close()
  return { boxes, boxesNormal, shotPath }
}

async function main() {
  if (!fs.existsSync(WIDGET_HTML)) {
    console.error(`✗ Не найден ${WIDGET_HTML}. Запускай из корня meow-desktop.`)
    process.exit(2)
  }

  const browser = await chromium.launch()
  const main530 = await measureWidget(browser, { width: 530, height: 500 }, 'widget-check.png')
  const mini250 = await measureWidget(browser, { width: 250, height: 250 }, 'widget-check-250.png')
  await browser.close()
  const boxes = main530.boxes

  console.log('')
  console.log('=== Проверка раскладки виджета ===')
  console.log(`Скриншоты: ${main530.shotPath} + ${mini250.shotPath}`)
  console.log('')

  let problems = 0

  // 1. Попадание в целевую зону
  console.log('— Попадание блоков в целевые зоны (530×500):')
  for (const [key, zone] of Object.entries(TEXT_ZONES)) {
    const box = boxes[key]
    if (!box || box.missing) {
      console.log(`  ✗ ${key}: блок не найден в DOM`)
      problems++
      continue
    }
    const actual = { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }
    const overlap = overlapPct(actual, zone)
    if (overlap >= zone.minOverlap) {
      console.log(`  ✓ ${key}: ${overlap.toFixed(0)}% попадания — "${box.text}"`)
    } else {
      console.log(`  ✗ ${key}: ${overlap.toFixed(0)}% попадания (надо ${zone.minOverlap}%) — "${box.text}"`)
      console.log(`    блок:  ${box.x0},${box.y0} → ${box.x1},${box.y1}`)
      console.log(`    зона:  ${zone.x0},${zone.y0} → ${zone.x1},${zone.y1}`)
      problems++
    }
  }

  // 2. Пересечение запретных зон
  console.log('')
  console.log('— Пересечение запретных зон (декор):')
  let anyForbidden = false
  for (const [fkey, zone] of Object.entries(FORBIDDEN)) {
    for (const [bkey, box] of Object.entries(boxes)) {
      if (!box || typeof box !== 'object' || box.missing) continue
      if ((ALLOWED_ON[bkey] || []).includes(fkey)) continue
      const actual = { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }
      const ov = overlapPct(actual, zone)
      if (ov > 1) {
        console.log(`  ✗ ${bkey} заезжает на ${fkey} (${ov.toFixed(0)}% площади блока) — "${box.text}"`)
        anyForbidden = true
        problems++
      }
    }
  }
  if (!anyForbidden) console.log('  ✓ ни один блок не пересекает декор')

  // 3. Выход за границы виджета
  console.log('')
  console.log('— Выход за границы виджета 530×500:')
  let anyOut = false
  for (const [key, box] of Object.entries(boxes)) {
    if (!box || typeof box !== 'object' || box.missing) continue
    if (box.x0 < 0 || box.y0 < 0 || box.x1 > 530 || box.y1 > 500) {
      console.log(`  ✗ ${key}: ${box.x0},${box.y0} → ${box.x1},${box.y1} (вне 530×500)`)
      anyOut = true
      problems++
    }
  }
  if (!anyOut) console.log('  ✓ все блоки в пределах виджета')

  // 4. Центровка reminder (v2.5.2)
  console.log('')
  console.log('— Центровка reminder (v2.5.2):')
  const rem = boxes.reminder
  if (rem && !rem.missing) {
    const cx = (rem.x0 + rem.x1) / 2
    if (Math.abs(cx - 265) <= 8) {
      console.log(`  ✓ центр reminder: ${cx.toFixed(1)} (цель 265) — "${rem.text}"`)
    } else {
      console.log(`  ✗ центр reminder: ${cx.toFixed(1)} (цель 265) — "${rem.text}"`)
      problems++
    }
  } else {
    console.log('  ✗ reminder не найден в DOM')
    problems++
  }

  // 5. Мини-виджет 250×250 (дефолтное окно v2.5.2)
  console.log('')
  console.log('— Мини-виджет 250×250 (дефолт v2.5.2):')
  const m = mini250.boxes
  const r250 = m.reminder
  if (r250 && !r250.missing) {
    const cx = (r250.x0 + r250.x1) / 2
    const oneLine = r250.h <= 30
    const inBounds = r250.x0 >= 0 && r250.x1 <= 250 && r250.y0 >= 0 && r250.y1 <= 250
    const centered = Math.abs(cx - 125) <= 10
    if (oneLine && inBounds && centered) {
      console.log(`  ✓ reminder одной строкой (h=${r250.h}), по центру (${cx.toFixed(1)}), в границах`)
    } else {
      if (!oneLine) { console.log(`  ✗ reminder в две строки (h=${r250.h}) — "${r250.text}"`); problems++ }
      if (!inBounds) { console.log(`  ✗ reminder вне 250×250: ${r250.x0},${r250.y0} → ${r250.x1},${r250.y1}`); problems++ }
      if (!centered) { console.log(`  ✗ центр reminder ${cx.toFixed(1)} (цель 125) — "${r250.text}"`); problems++ }
    }
  } else {
    console.log('  ✗ reminder не найден в DOM (250×250)')
    problems++
  }
  const f250 = m.fromLine
  if (f250 && !f250.missing) {
    const oneLine250 = f250.h <= 15 // одна строка ≈10px, две ≈20px
    if (f250.x0 >= 0 && f250.x1 <= 250 && f250.y1 <= 250 && oneLine250) {
      console.log(`  ✓ fromLine одной строкой (h=${f250.h}), в границах (${f250.x0},${f250.y0} → ${f250.x1},${f250.y1})`)
    } else {
      if (!oneLine250) { console.log(`  ✗ fromLine в две строки (h=${f250.h}) — "${f250.text}"`); problems++ }
      if (f250.x0 < 0 || f250.x1 > 250 || f250.y1 > 250) {
        console.log(`  ✗ fromLine вне 250×250: ${f250.x0},${f250.y0} → ${f250.x1},${f250.y1}`); problems++
      }
    }
  } else {
    console.log('  ✗ fromLine не найден в DOM (250×250)')
    problems++
  }

  // 6. Приоритет по условию владельца (v2.5.4): слова «Приоритет» нет,
  //    обычная → блока нет, срочная → «Срочная 🔥» строкой reminder
  console.log('')
  console.log('— Приоритет v2.5.4 (обычная — блока нет, срочная — «Срочная 🔥»):')
  const okUrgent = boxes.reminder && boxes.reminder.text === 'Срочная 🔥'
  const okUrgent250 = m.reminder && m.reminder.text === 'Срочная 🔥'
  if (main530.boxes.priorityGone && mini250.boxes.priorityGone) {
    console.log('  ✓ блока приоритета нет в DOM (530 и 250)')
  } else {
    console.log('  ✗ priorityLine всё ещё существует в DOM')
    problems++
  }
  if (okUrgent && okUrgent250) {
    console.log('  ✓ срочная: reminder = «Срочная 🔥» на обоих размерах')
  } else {
    console.log(`  ✗ срочная: reminder = "${boxes.reminder?.text}" / "${m.reminder?.text}" (ожидалось «Срочная 🔥»)`)
    problems++
  }
  // обычная: строка reminder возвращается к «⏰ напомню: …» и остаётся
  // одной строкой, по центру, в границах на обоих размерах
  const n530 = main530.boxesNormal.reminder
  const n250 = mini250.boxesNormal.reminder
  const isDateLine = r => r && !r.missing && r.text.startsWith('⏰ напомню: ')
  const fitsOneLine = (r, W, cxTarget) => {
    if (!isDateLine(r)) return { ok: false, why: 'текст = ' + (r ? r.text : 'нет') }
    const cx = (r.x0 + r.x1) / 2
    if (r.h > 30) return { ok: false, why: `две строки (h=${r.h})` }
    if (r.x0 < 0 || r.x1 > W) return { ok: false, why: 'вне границ' }
    if (Math.abs(cx - cxTarget) > 10) return { ok: false, why: `центр ${cx.toFixed(1)}` }
    return { ok: true }
  }
  const c530 = fitsOneLine(n530, 530, 265)
  const c250 = fitsOneLine(n250, 250, 125)
  if (c530.ok && c250.ok) {
    console.log('  ✓ обычная: «⏰ напомню: …» одной строкой, по центру (530 и 250)')
  } else {
    if (!c530.ok) { console.log(`  ✗ обычная (530): ${c530.why}`); problems++ }
    if (!c250.ok) { console.log(`  ✗ обычная (250): ${c250.why}`); problems++ }
  }

  console.log('')
  if (problems === 0) {
    console.log('✓ Все проверки прошли. Можно коммитить.')
    process.exit(0)
  } else {
    console.log(`✗ Найдено проблем: ${problems}. Чини CSS в widget/index.html.`)
    console.log(`  Спецификация: docs/widget-zones.md`)
    console.log(`  Гайд:         docs/widget-layout-guide.png`)
    console.log(`  Скриншоты:    ${main530.shotPath}, ${mini250.shotPath}`)
    process.exit(1)
  }
}

main().catch(e => { console.error(e); process.exit(2) })
