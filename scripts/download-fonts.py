#!/usr/bin/env python3
"""Скачать Comfortaa и Caveat .woff2 (cyrillic subset) в build/fonts/.
Подключается через @font-face в widget/index.html и docs/widget-editor*.html.
"""
import re
import urllib.request
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent.parent / 'build' / 'fonts'
OUT_DIR.mkdir(parents=True, exist_ok=True)

UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
URL = 'https://fonts.googleapis.com/css2?family=Comfortaa:wght@400;500;600;700;800&family=Caveat:wght@400;700&display=swap'

req = urllib.request.Request(URL, headers={'User-Agent': UA})
css = urllib.request.urlopen(req).read().decode('utf-8')
print('Got Google Fonts CSS, length:', len(css))

# Найти все @font-face блоки и выбрать только cyrillic (не cyrillic-ext,
# не latin) — для русского текста нужен cyrillic.
# Если cyrillic нет — fallback на latin (лучше чем ничего).
font_face_blocks = re.findall(r'@font-face\s*\{[^}]+\}', css)
print(f'Found {len(font_face_blocks)} @font-face blocks')

# Группируем: (family, weight, subset, url)
downloaded = []
for block in font_face_blocks:
    family_m = re.search(r"font-family:\s*'([^']+)'", block)
    weight_m = re.search(r'font-weight:\s*(\d+)', block)
    url_m = re.search(r'url\((https://[^)]+\.woff2)\)', block)
    # comment перед @font-face содержит subset
    # найдём предыдущий комментарий в исходном CSS
    pos = css.find(block)
    # найдём ближайший /* ... */ перед этим блоком
    before = css[:pos]
    comment_m = re.findall(r'/\*\s*([\w-]+)\s*\*/\s*$', before)
    subset = comment_m[-1] if comment_m else 'unknown'
    if not (family_m and weight_m and url_m):
        continue
    family = family_m.group(1).lower()
    weight = weight_m.group(1)
    url = url_m.group(1)
    # Нас интересует только cyrillic (русский) и latin (fallback)
    if subset not in ('cyrillic', 'latin'):
        continue
    # Файл: <family>-<weight>-<subset>.woff2
    fname = f'{family}-{weight}-{subset}.woff2'
    out = OUT_DIR / fname
    print(f'Downloading {family} {weight} {subset} -> {fname}')
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    data = urllib.request.urlopen(req).read()
    out.write_bytes(data)
    print(f'  {len(data)} bytes')
    downloaded.append((family, weight, subset, fname))

print()
print(f'Downloaded {len(downloaded)} fonts to {OUT_DIR}')
for f, w, s, n in downloaded:
    print(f'  {f} {w} {s}: {n}')
