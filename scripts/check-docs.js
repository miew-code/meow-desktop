#!/usr/bin/env node
// Живая проверка: ключевые документы на месте. Не генерирует простыни.
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const required = [
  'AGENTS.md',
  'README.md',
  'docs/agents/STATUS.md',
  'docs/architecture/README.md',
  'docs/architecture/overview.md',
  'docs/architecture/modules.md',
  'docs/architecture/conventions.md',
  'docs/architecture/audit.md',
  'docs/ai-development.md',
]
let missing = 0
for (const rel of required) {
  if (!fs.existsSync(path.join(root, rel))) {
    console.error('нет документа:', rel)
    missing++
  }
}
if (missing) process.exit(1)
console.log('docs ok')
