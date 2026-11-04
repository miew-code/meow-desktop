"""Генерирует docs/reference-images.js с встроенными base64-картинками:
  - widget-blank-template.png → window.MEOW_TEMPLATE_IMAGE (пустая подложка)
  - shadow-sticker.png        → window.MEOW_SHADOW_IMAGE   (ёжик отдельно)

Запускать после любого изменения картинок:
    python3 scripts/embed-reference-images.py
"""
import base64
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'docs'

FILES = {
    'MEOW_TEMPLATE_IMAGE': DOCS / 'widget-blank-template.png',
    'MEOW_SHADOW_IMAGE':   DOCS / 'shadow-sticker.png',
}

OUT = DOCS / 'reference-images.js'

parts = ['// Авто-генерируется скриптом scripts/embed-reference-images.py.',
         '// Не редактировать вручную.',
         '// Картинки встроены как base64 — редактор работает оффлайн через file://.',
         '']

for var_name, path in FILES.items():
    assert path.exists(), f'Не найден {path}'
    data = base64.b64encode(path.read_bytes()).decode('ascii')
    parts.append(f'window.{var_name} = "data:image/png;base64,{data}";')
    parts.append('')

OUT.write_text('\n'.join(parts), encoding='utf-8')
print(f'Generated: {OUT}')
print(f'Size: {OUT.stat().st_size} bytes ({OUT.stat().st_size // 1024} KB)')
