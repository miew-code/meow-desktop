"""Собирает docs/widget-editor.html + docs/reference-images.js + docs/fonts.css
→ один самодостаточный HTML-файл docs/widget-editor-standalone.html.

В standalone-версии:
- Пустая подложка + ёжик Shadow встроены как base64 (из reference-images.js)
- Шрифты Comfortaa + Caveat встроены как base64 (из fonts.css)
- Можно открывать откуда угодно — Downloads, Desktop, flash-плёнка
- Работает ПОЛНОСТЬЮ оффлайн (без интернета)

Запуск:
    python3 scripts/build-standalone-editor.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_HTML = ROOT / 'docs' / 'widget-editor.html'
IMAGES_JS = ROOT / 'docs' / 'reference-images.js'
FONTS_CSS = ROOT / 'docs' / 'fonts.css'
OUT_HTML = ROOT / 'docs' / 'widget-editor-standalone.html'

assert SRC_HTML.exists(), f'Не найден {SRC_HTML}'
assert IMAGES_JS.exists(), f'Не найден {IMAGES_JS}'
assert FONTS_CSS.exists(), f'Не найден {FONTS_CSS}'

html = SRC_HTML.read_text(encoding='utf-8')
images_js = IMAGES_JS.read_text(encoding='utf-8')
fonts_css = FONTS_CSS.read_text(encoding='utf-8')

# 1. Заменяем <script src="reference-images.js"></script> на inline <script>
html = html.replace(
    '<script src="reference-images.js"></script>',
    f'<script>\n{images_js}\n</script>'
)

# 2. Заменяем <link rel="stylesheet" href="fonts.css"> на inline <style>
html = html.replace(
    '<link rel="stylesheet" href="fonts.css">',
    f'<style>\n{fonts_css}\n</style>'
)

OUT_HTML.write_text(html, encoding='utf-8')
print(f'Generated: {OUT_HTML}')
print(f'Size: {OUT_HTML.stat().st_size} bytes ({OUT_HTML.stat().st_size // 1024} KB)')
print()
print('Файл самодостаточный — можно открывать откуда угодно.')
print('Встроено: пустая подложка + ёжик Shadow + шрифты (base64).')
print('Работает ПОЛНОСТЬЮ оффлайн.')


