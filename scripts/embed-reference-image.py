"""Генерирует docs/reference-image.js с встроенной base64-картинкой.
Запускать после любого изменения widget-design-reference.png:
    python3 scripts/embed-reference-image.py
"""
import base64
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IMG = ROOT / 'docs' / 'widget-design-reference.png'
OUT = ROOT / 'docs' / 'reference-image.js'

assert IMG.exists(), f'Не найден {IMG}'
data = base64.b64encode(IMG.read_bytes()).decode('ascii')

template = f"""// Авто-генерируется из docs/widget-design-reference.png скриптом
// scripts/embed-reference-image.py. Не редактировать вручную.
// Встраивает эталонную картинку как base64 data-URL — чтобы редактор
// работал оффлайн через file:// (Chrome блокирует внешние картинки).

window.MEOW_REFERENCE_IMAGE = (function() {{
  var data = "{data}";
  return "data:image/png;base64," + data;
}})();
"""

OUT.write_text(template, encoding='utf-8')
print(f'Generated {OUT}')
print(f'Size: {OUT.stat().st_size} bytes ({OUT.stat().st_size // 1024} KB)')
