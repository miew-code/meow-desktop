// scripts/check-widget-layout.js
// Валидатор раскладки виджета. Рендерит widget/index.html через Playwright
// с тестовым таском, измеряет реальные bbox'ы текстовых блоков и проверяет:
//  1) каждый блок попал в свою целевую зону (см. docs/widget-zones.md);
//  2) ни один блок не пересекает запретные зоны (Shadow, декор);
//  3) сохраняет скриншот для VLM-проверки.
//
// Запуск из корня meow-desktop:
//   node scripts/check-widget-layout.js
//
// Выход:
//   0 — всё окей
//   1 — есть проблемы (выводит описание)
//
// Зависимости: playwright. Установка:
//   npm i -D playwright
//   npx playwright install chromium
//
// Если не получается запустить — открой скриншот руками и сверься
// с docs/widget-layout-guide.png.

const { chromium } = require('playwright')
const path = require('path')
const fs = require('fs')

const REPO_ROOT = path.join(__dirname, '..')
const WIDGET_HTML = path.join(REPO_ROOT, 'widget', 'index.html')
const OUT_DIR = path.join(REPO_ROOT, 'download')

// Целевые зоны в пикселях виджета 530×500 (из docs/widget-zones.md).
const TEXT_ZONES = {
  header_label: { x0: 210, y0: 72,  x1: 347, y1: 93,  minOverlap: 60 },
  tag_line:     { x0: 109, y0: 157, x1: 284, y1: 173, minOverlap: 60 },
  title:        { x0: 131, y0: 98,  x1: 377, y1: 146, minOverlap: 60 },
  description:  { x0: 76,  y0: 173, x1: 380, y1: 236, minOverlap: 40 },
  categoryLine: { x0: 79,  y0: 243, x1: 205, y1: 258, minOverlap: 60 },
  fromLine:     { x0: 344, y0: 255, x1: 442, y1: 270, minOverlap: 60 },
  toLine:       { x0: 333, y0: 279, x1: 440, y1: 295, minOverlap: 60 },
  priorityLine: { x0: 172, y0: 361, x1: 352, y1: 379, minOverlap: 60 },
  reminder:     { x0: 120, y0: 380, x1: 391, y1: 406, minOverlap: 60 },
  refreshBtn:   { x0: 251, y0: 422, x1: 278, y1: 448, minOverlap: 80 },
}

// Запретные зоны — текст НЕ должен пересекать ни одну (даже частично).
const FORBIDDEN = {
  shadow:           { x0: 382, y0: 106, x1: 500, y1: 250 },
  push_pin:         { x0: 248, y0: 21,  x1: 309, y1: 69  },
  paperclip:        { x0: 418, y0: 24,  x1: 461, y1: 88  },
  binder_clip:      { x0: 25,  y0: 231, x1: 82,  y1: 287 },
  washi_tape_left:  { x0: 30,  y0: 404, x1: 106, y1: 465 },
  washi_tape_floral:{ x0: 371, y0: 396, x1: 478, y1: 467 },
  pixel_hearts:     { x0: 71,  y0: 82,  x1: 115, y1: 165 },
  holes_row:        { x0: 106, y0: 45,  x1: 415, y1: 72  },
}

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

async function main() {
  if (!fs.existsSync(WIDGET_HTML)) {
    console.error(`✗ Не найден ${WIDGET_HTML}. Запускай из корня meow-desktop.`)
    process.exit(2)
  }

  const browser = await chromium.launch()
  const ctx = await browser.newContext({
    viewport: { width: 530, height: 500 },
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

  const boxes = await page.evaluate(() => {
    document.body.classList.add('has-design')
    const task = window.__MOCK_TASK
    const $ = id => document.getElementById(id)
    $('tagLine').textContent = '#' + task.tag; $('tagLine').style.display = 'inline'
    $('title').textContent = task.title
    $('description').textContent = task.description; $('description').style.display = 'block'
    $('toLine').textContent = 'Кому: Кошечке'; $('toLine').style.display = 'block'
    $('fromLine').textContent = 'От: Полечки'; $('fromLine').style.display = 'block'
    $('categoryLine').textContent = 'Категория: Бытовое'; $('categoryLine').style.display = 'block'
    $('priorityLine').textContent = 'Приоритет: Срочная'; $('priorityLine').style.display = 'block'
    const d = new Date(task.dueAt)
    $('reminder').textContent = '⏰ напомню: ' + d.toLocaleString('ru-RU', {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
    })

    const ids = {
      header_label: 'headerLabel',
      tag_line: 'tagLine',
      title: 'title',
      description: 'description',
      categoryLine: 'categoryLine',
      fromLine: 'fromLine',
      toLine: 'toLine',
      priorityLine: 'priorityLine',
      reminder: 'reminder',
      refreshBtn: 'refreshBtn',
    }
    const result = {}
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
  })

  fs.mkdirSync(OUT_DIR, { recursive: true })
  const shotPath = path.join(OUT_DIR, 'widget-check.png')
  await page.screenshot({ path: shotPath })
  await browser.close()

  console.log('')
  console.log('=== Проверка раскладки виджета ===')
  console.log(`Скриншот: ${shotPath}`)
  console.log('')

  let problems = 0

  // 1. Попадание в целевую зону
  console.log('— Попадание блоков в целевые зоны:')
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
      if (!box || box.missing) continue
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
    if (!box || box.missing) continue
    if (box.x0 < 0 || box.y0 < 0 || box.x1 > 530 || box.y1 > 500) {
      console.log(`  ✗ ${key}: ${box.x0},${box.y0} → ${box.x1},${box.y1} (вне 530×500)`)
      anyOut = true
      problems++
    }
  }
  if (!anyOut) console.log('  ✓ все блоки в пределах виджета')

  console.log('')
  if (problems === 0) {
    console.log('✓ Все проверки прошли. Можно коммитить.')
    process.exit(0)
  } else {
    console.log(`✗ Найдено проблем: ${problems}. Чини CSS в widget/index.html.`)
    console.log(`  Спецификация: docs/widget-zones.md`)
    console.log(`  Гайд:         docs/widget-layout-guide.png`)
    console.log(`  Скриншот:     ${shotPath}`)
    process.exit(1)
  }
}

main().catch(e => { console.error(e); process.exit(2) })
