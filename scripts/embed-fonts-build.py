"""Генерирует build/fonts/fonts.css с встроенными base64 .woff2 шрифтами.
Запускать после изменения build/fonts/*.woff2:
    python3 scripts/embed-fonts-build.py

Зачем: @import url('fonts.css') с внешними .woff2 НЕ работает в file://
документах (Chrome блокирует загрузку шрифтов из file://). Base64-встроенные
шрифты работают везде — оффлайн, в file://, в Electron exe.
"""
import base64
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FONTS_DIR = ROOT / 'build' / 'fonts'
OUT = FONTS_DIR / 'fonts.css'

FONTS = [
    ('Comfortaa', 400, 'comfortaa-400-cyrillic.woff2', 'cyrillic'),
    ('Comfortaa', 500, 'comfortaa-500-cyrillic.woff2', 'cyrillic'),
    ('Comfortaa', 600, 'comfortaa-600-cyrillic.woff2', 'cyrillic'),
    ('Comfortaa', 700, 'comfortaa-700-cyrillic.woff2', 'cyrillic'),
    ('Comfortaa', 800, 'comfortaa-700-cyrillic.woff2', 'cyrillic'),  # 800 fallback
    ('Comfortaa', 400, 'comfortaa-400-latin.woff2', 'latin'),
    ('Comfortaa', 500, 'comfortaa-500-latin.woff2', 'latin'),
    ('Comfortaa', 600, 'comfortaa-600-latin.woff2', 'latin'),
    ('Comfortaa', 700, 'comfortaa-700-latin.woff2', 'latin'),
    ('Comfortaa', 800, 'comfortaa-700-latin.woff2', 'latin'),
    ('Caveat',     400, 'caveat-400-cyrillic.woff2', 'cyrillic'),
    ('Caveat',     700, 'caveat-700-cyrillic.woff2', 'cyrillic'),
    ('Caveat',     400, 'caveat-400-latin.woff2', 'latin'),
    ('Caveat',     700, 'caveat-700-latin.woff2', 'latin'),
]

CYRILLIC_RANGE = 'U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'
LATIN_RANGE = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+2074, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'

lines = [
    '/* Локальные шрифты Comfortaa + Caveat — встроены как base64.',
    '   Работают оффлайн через file://. Регенерируется скриптом',
    '   scripts/embed-fonts-build.py. Не редактировать вручную. */',
    '',
]

for family, weight, fname, subset in FONTS:
    src = FONTS_DIR / fname
    assert src.exists(), f'Не найден {src}'
    data = base64.b64encode(src.read_bytes()).decode('ascii')
    unicode_range = CYRILLIC_RANGE if subset == 'cyrillic' else LATIN_RANGE
    lines.append('@font-face {')
    lines.append(f"  font-family: '{family}';")
    lines.append('  font-style: normal;')
    lines.append(f'  font-weight: {weight};')
    lines.append('  font-display: swap;')
    lines.append(f"  src: url(data:font/woff2;base64,{data}) format('woff2');")
    lines.append(f'  unicode-range: {unicode_range};')
    lines.append('}')
    lines.append('')

OUT.write_text('\n'.join(lines), encoding='utf-8')
print(f'Generated: {OUT}')
print(f'Size: {OUT.stat().st_size} bytes ({OUT.stat().st_size // 1024} KB)')
