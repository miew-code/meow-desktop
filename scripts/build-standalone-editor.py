"""Собирает docs/widget-editor.html + docs/reference-images.js → один
самодостаточный HTML-файл docs/widget-editor-standalone.html.

В standalone-версии:
- Пустая подложка + ёжик Shadow встроены как base64 прямо в <script>
- Шрифты с Google Fonts (нужен интернет, но это мелочь)
- Можно открывать откуда угодно — Downloads, Desktop, flash-плёнка

Запуск:
    python3 scripts/build-standalone-editor.py
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent
SRC_HTML = ROOT / 'docs' / 'widget-editor.html'
IMAGES_JS = ROOT / 'docs' / 'reference-images.js'
OUT_HTML = ROOT / 'docs' / 'widget-editor-standalone.html'

assert SRC_HTML.exists(), f'Не найден {SRC_HTML}'
assert IMAGES_JS.exists(), f'Не найден {IMAGES_JS}'

html = SRC_HTML.read_text(encoding='utf-8')
images_js = IMAGES_JS.read_text(encoding='utf-8')

# Удаляем <script src="reference-images.js"></script>
html = html.replace(
    '<script src="reference-images.js"></script>',
    f'<script>\n{images_js}\n</script>'
)

OUT_HTML.write_text(html, encoding='utf-8')
print(f'Generated: {OUT_HTML}')
print(f'Size: {OUT_HTML.stat().st_size} bytes ({OUT_HTML.stat().st_size // 1024} KB)')
print()
print('Файл самодостаточный — можно открывать откуда угодно.')
print('Встроено: пустая подложка + ёжик Shadow (base64).')

