"""Собирает docs/widget-editor.html + docs/reference-image.js → один
самодостаточный HTML-файл docs/widget-editor-standalone.html.

В стandalone-версии:
- Картинка встроена как base64 прямо в <script> (не внешний файл)
- Шрифты с Google Fonts (нужен интернет, но это мелочь)
- Можно открывать откуда угодно — Downloads, Desktop, flash-плёнка

Запуск:
    python3 scripts/build-standalone-editor.py
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent
SRC_HTML = ROOT / 'docs' / 'widget-editor.html'
REF_JS = ROOT / 'docs' / 'reference-image.js'
OUT_HTML = ROOT / 'docs' / 'widget-editor-standalone.html'

assert SRC_HTML.exists(), f'Не найден {SRC_HTML}'
assert REF_JS.exists(), f'Не найден {REF_JS}'

html = SRC_HTML.read_text(encoding='utf-8')
ref_js = REF_JS.read_text(encoding='utf-8')

# Удаляем <script src="reference-image.js"></script>
html = html.replace(
    '<script src="reference-image.js"></script>',
    f'<script>\n{ref_js}\n</script>'
)

OUT_HTML.write_text(html, encoding='utf-8')
print(f'Generated: {OUT_HTML}')
print(f'Size: {OUT_HTML.stat().st_size} bytes ({OUT_HTML.stat().st_size // 1024} KB)')
print()
print('Файл самодостаточный — можно открывать откуда угодно.')
print('Шрифты Google Fonts нужны онлайн, картинка встроена оффлайн.')
