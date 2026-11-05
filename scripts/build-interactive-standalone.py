#!/usr/bin/env python3
"""Собрать docs/resize-interactive-standalone.html — интерактивная страница
с настоящим виджетом (подложка + ёжик + Comfortaa/Caveat шрифты, всё base64).

Запуск:
    python3 scripts/build-interactive-standalone.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FONTS_CSS = ROOT / 'docs' / 'fonts.css'
IMAGES_JS = ROOT / 'docs' / 'reference-images.js'
WIDGET_HTML = ROOT / 'widget' / 'index.html'  # возьмём стили оттуда
OUT = ROOT / 'docs' / 'resize-interactive-standalone.html'

fonts = FONTS_CSS.read_text(encoding='utf-8')
images_js = IMAGES_JS.read_text(encoding='utf-8')

# Возьмём стили виджета прямо из widget/index.html — вытащим <style>...</style>
widget_html = WIDGET_HTML.read_text(encoding='utf-8')
# Извлечь всё между <style> и </style>
import re
m = re.search(r'<style>(.*?)</style>', widget_html, re.DOTALL)
widget_css = m.group(1) if m else ''
# Убрать @import url('../build/fonts/fonts.css') — у нас свой fonts.css ниже
widget_css = widget_css.replace("@import url('../build/fonts/fonts.css');", "")
# Убрать background: url('../build/widget-design.png') — будем ставить через var(--template-image)
widget_css = widget_css.replace("url('../build/widget-design.png')", "var(--template-image, none)")
# Убрать src='../build/shadow-sticker.png' — поставим через JS
# (это в HTML, не CSS — обработаем ниже)

# Извлечь HTML виджета — между <body> и первым <script>
m = re.search(r'<body>(.*?)<script', widget_html, re.DOTALL)
widget_body = m.group(1) if m else ''
# Убрать контекстное меню и тостер — они не нужны в интерактивной странице
widget_body = re.sub(r'<!-- Контекстное меню.*?</div>\s*<!-- Тостер.*?</div>\s*', '', widget_body, flags=re.DOTALL)
# Заменить src ёжика на пустую строку — поставим через JS
widget_body = widget_body.replace("src=\"../build/shadow-sticker.png\"", "id=\"shadowStickerImg\"")
# Уберём стили фолбэка (дырки, скрепка, etc) — они только при отсутствии has-design
# Оставим, но добавим body.has-design по умолчанию

html = f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<title>мяу — интерактивный тест resize виджета</title>
<!-- Шрифты Comfortaa + Caveat встроены как base64 (из docs/fonts.css) -->
<style>
{fonts}
</style>
<!-- Стили виджета из widget/index.html -->
<style>
{widget_css}

/* === Интерактивная страница === */
* {{ box-sizing: border-box; margin: 0; padding: 0; }}
body {{
  font-family: 'Comfortaa', system-ui, sans-serif;
  background: #1a1a26;
  color: #ddd;
  padding: 16px;
  min-height: 100vh;
}}
h1 {{ font-size: 16px; margin-bottom: 8px; color: #ff6ec7; }}
.controls {{
  display: flex; gap: 16px; flex-wrap: wrap; align-items: center;
  margin-bottom: 16px; background: #0e0e18; padding: 12px; border-radius: 6px;
}}
.controls label {{
  font-size: 12px; color: #aaa;
  display: flex; flex-direction: column; gap: 4px;
}}
.controls input[type="range"] {{ width: 250px; accent-color: #ff6ec7; }}
.controls .value {{ font-size: 14px; color: #ff6ec7; font-weight: 600; }}
.controls button {{
  background: #2a2a40; color: #ddd; border: 1px solid #4a4a6a;
  padding: 6px 12px; border-radius: 4px; cursor: pointer; font-size: 11px;
}}
.controls button:hover {{ background: #3a3a55; }}
.info {{
  background: #0e0e18; padding: 12px; border-radius: 6px; margin-bottom: 16px;
  font-size: 12px; color: #aaa; max-width: 800px;
}}
.info b {{ color: #ff6ec7; }}
.mode-indicator {{
  display: inline-block; padding: 2px 8px; border-radius: 10px;
  font-size: 11px; font-weight: 600; margin-left: 8px;
}}
.mode-full {{ background: #2d5a2d; color: #b8f5b8; }}
.mode-compact {{ background: #5a2d5a; color: #f5b8f5; }}

.stage-wrap {{
  background:
    linear-gradient(45deg, #2a2a40 25%, transparent 25%),
    linear-gradient(-45deg, #2a2a40 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #2a2a40 75%),
    linear-gradient(-45deg, transparent 75%, #2a2a40 75%);
  background-size: 20px 20px;
  background-position: 0 0, 0 10px, 10px -10px, -10px 0;
  background-color: #1e1e30;
  padding: 24px; border-radius: 8px; display: inline-block;
}}
.stage {{
  background: #000; border: 2px dashed #ff6ec7;
  overflow: hidden; position: relative; resize: both;
}}

/* Виджет уже отстилен выше (из widget/index.html).
   Но в widget/index.html .widget имеет width:100% height:100vh —
   для интерактивной страницы оставим как есть, размер задаёт .stage */

/* === КОМПАКТНЫЙ РЕЖИМ — через @container query === */
@container widget (max-width: 350px) {{
  .widget .tag-line,
  .widget .subtask,
  .widget .from-line,
  .widget .to-line,
  .widget .category-line,
  .widget .priority-line,
  .widget .pixel-hearts,
  .widget .holes,
  .widget .pin,
  .widget .clip,
  .widget .hearts,
  .widget .washi-tape,
  .widget .washi-tape-right {{
    display: none !important;
  }}
  .widget .shadow-sticker {{
    top: 4% !important;
    left: 78% !important;
    width: 18% !important;
    height: 22% !important;
  }}
  .widget .main-task {{
    top: 30% !important;
    left: 10% !important;
    width: 80% !important;
    font-size: 1.3em !important;
  }}
  .widget .header-label {{
    top: 8% !important;
    left: 25% !important;
    width: 50% !important;
    text-align: center !important;
    border-bottom: none !important;
    font-size: 0.85em !important;
  }}
  .widget .reminder {{
    top: 78% !important;
    left: 5% !important;
    width: 90% !important;
    font-size: 1em !important;
  }}
  .widget .refresh-btn {{
    top: 90% !important;
    left: 88% !important;
    width: 8% !important;
    height: 8% !important;
    font-size: 1.2em !important;
  }}
  .widget .pin-btn {{
    top: 2% !important;
    left: 2% !important;
    width: 8% !important;
    height: 8% !important;
  }}
}}
</style>
<!-- Картинки (подложка + ёжик) встроены как base64 -->
<script>
{images_js}
</script>
</head>
<body class="has-design">
  <h1>🌸 Интерактивный тест resize виджета — meow-desktop</h1>

  <div class="info">
    Тяни ползунок — размер виджета меняется от 200 до 530 пикселей.
    При <b>ширине &lt; 350px</b> автоматически включается <b>компактный режим</b>:
    скрыты тег/подзадача/от/кому/категория/приоритет, остались только
    заголовок, задача, ёжик, напоминание, кнопка ↻.
    <br>Также можно <b>тянуть за правый нижний угол</b> виджета (resize-handle).
    <br>Подложка, ёжик, шрифты — настоящие, из виджета.
  </div>

  <div class="controls">
    <label>
      <span>Размер: <span class="value" id="sizeValue">530×500</span></span>
      <input type="range" id="sizeSlider" min="200" max="530" value="530">
    </label>
    <label>
      <span>Режим: <span class="mode-indicator mode-full" id="modeIndicator">ПОЛНЫЙ</span></span>
    </label>
    <button id="btnReset">Сбросить (530×500)</button>
    <button id="btn350">350×350</button>
    <button id="btn280">280×280 (компакт)</button>
    <button id="btn200">200×200 (минимум)</button>
  </div>

  <div class="stage-wrap">
    <div class="stage" id="stage" style="width: 530px; height: 500px;">
      <div class="widget" id="widget">
        <!-- Декор (фолбэк, скрыто при has-design) -->
        <div class="holes">
          <div class="hole"></div><div class="hole"></div><div class="hole"></div>
          <div class="hole"></div><div class="hole"></div>
        </div>
        <div class="pin"></div>
        <div class="clip"></div>
        <div class="hearts">
          <span class="heart">💕</span>
          <span class="heart">💕</span>
        </div>
        <div class="washi-tape"></div>
        <div class="washi-tape-right"></div>

        <!-- Ёжик-стикер -->
        <img class="shadow-sticker" id="shadowStickerImg" alt="">

        <!-- Невидимая кнопка-булавка -->
        <button class="pin-btn" id="pinBtn" title="Закрепить" aria-label="Закрепить"></button>

        <!-- Текстовые блоки -->
        <div class="content">
          <span class="header-label" id="headerLabel">Новая задачка!</span>
          <span class="tag-line" id="tagLine">#КУХНЯ</span>
          <div class="main-task" id="title">Помыть посуду и протереть стол на кухне</div>
          <div class="subtask" id="description">подзадача текст</div>
          <div class="to-line" id="toLine">Кому: Кошечке</div>
          <div class="from-line" id="fromLine">От: Полечки</div>
          <div class="category-line" id="categoryLine">Категория: Бытовое</div>
          <div class="priority-line" id="priorityLine">Приоритет: Срочная</div>
          <div class="reminder" id="reminder">⏰ напомню: 06.11, 14:00</div>
          <button class="refresh-btn" id="refreshBtn" title="Обновить">↻</button>
        </div>
      </div>
    </div>
  </div>

<script>
  // Подставляем картинки
  if (window.MEOW_TEMPLATE_IMAGE) {{
    document.documentElement.style.setProperty('--template-image', `url("${{window.MEOW_TEMPLATE_IMAGE}}")`)
  }}
  const sticker = document.getElementById('shadowStickerImg')
  if (sticker && window.MEOW_SHADOW_IMAGE) {{
    sticker.src = window.MEOW_SHADOW_IMAGE
    sticker.style.display = 'block'
  }}

  const stage = document.getElementById('stage')
  const slider = document.getElementById('sizeSlider')
  const sizeValue = document.getElementById('sizeValue')
  const modeIndicator = document.getElementById('modeIndicator')

  function updateMode() {{
    const w = stage.offsetWidth
    if (w < 350) {{
      modeIndicator.textContent = 'КОМПАКТНЫЙ'
      modeIndicator.className = 'mode-indicator mode-compact'
    }} else {{
      modeIndicator.textContent = 'ПОЛНЫЙ'
      modeIndicator.className = 'mode-indicator mode-full'
    }}
  }}

  function setSize(w, h) {{
    stage.style.width = w + 'px'
    stage.style.height = h + 'px'
    slider.value = w
    sizeValue.textContent = w + '×' + h
    updateMode()
  }}

  slider.addEventListener('input', () => {{
    const w = parseInt(slider.value)
    const h = Math.round(w / 1.06)
    setSize(w, h)
  }})

  document.getElementById('btnReset').onclick = () => setSize(530, 500)
  document.getElementById('btn350').onclick = () => setSize(350, 331)
  document.getElementById('btn280').onclick = () => setSize(280, 264)
  document.getElementById('btn200').onclick = () => setSize(200, 188)

  const ro = new ResizeObserver(entries => {{
    for (const entry of entries) {{
      const w = Math.round(entry.contentRect.width)
      const h = Math.round(entry.contentRect.height)
      slider.value = w
      sizeValue.textContent = w + '×' + h
      updateMode()
    }}
  }})
  ro.observe(stage)

  updateMode()
</script>
</body>
</html>
"""

OUT.write_text(html, encoding='utf-8')
print(f'Generated: {OUT}')
print(f'Size: {OUT.stat().st_size} bytes ({OUT.stat().st_size // 1024} KB)')
