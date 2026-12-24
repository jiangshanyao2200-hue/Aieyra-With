'use strict'
// Shared by the desktop main process and local WebUI. Keep platform APIs out.
const bytes = 1024 * 1024
const sourceCode = /\.(?:[cm]?[jt]sx?|go|py|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|css|scss|less|html?|svg|md|txt|json|ya?ml|toml|sql|sh|ps1|bat|cmd)$/i
const deniedBase = /^(?:\.|node_modules$|vendor$|dist$|build$|target$|__pycache__$|coverage$|private$|secrets?$|credentials?$|id_(?:rsa|ed25519)|con$|nul$|prn$|com\d$|lpt\d$|aux$)|(?:^|[_.-])(?:secrets?|credentials?|keystore|private[_-]?key|service[_-]?account)(?:[_.-]|$)|(?:^|\.)env\.(?:local|prod|production|dev|staging|test|bak)$|\.(?:db|sqlite3?|pem|der|key|p12|pfx|jks|crt|kdbx|zip|exe|dll|bin|dat|map|env)$/i
const deniedNonCode = /(?:^|[_.-])(?:tokens?|passwords?|auth)(?:[_.-]|$)/i
const sensitive = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|gh[pousr]_\w{18,})|(?:api[_-]?key|password|access[_-]?token|secret)\s*["']?\s*[:=]\s*["'][^"'$\n]{8,}|authorization:\s*bearer\s+\S{10,})/i

const device = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
function validPart(part) {
  return !!part && !deniedBase.test(part) && (!deniedNonCode.test(part) || sourceCode.test(part)) && !device.test(part) &&
    !/[\x00-\x1f<>:"|?*/\\\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(part)
}
// Desktop paths can include build outputs and ordinary dotfiles. Never
// reinterpret Win32 device names, streams or private key stores as text.
function localPart(part) {
  return validPart(part) || (/^(?:build|dist|target|coverage|node_modules|vendor|\.gitignore|\.gitattributes|\.editorconfig|\.github|\.vscode|\.prettierrc|\.eslintrc(?:\.json)?)$/i.test(part))
}
function normalizeEdit(text, before, after) {
  const norm = text.includes('\r\n') ? s => s.replace(/\r?\n/g, '\r\n') : s => s
  const a = norm(before), b = norm(after)
  if (!a || a === b || text.indexOf(a) < 0 || text.indexOf(a) !== text.lastIndexOf(a)) return
  const start = text.indexOf(a)
  return { before: a, after: b, start, end: start + a.length, next: text.slice(0, start) + b + text.slice(start + a.length) }
}
function fuzzyLineEdit(source, before, after) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const srcLines = source.split(/\r?\n/)
  const findLines = before.split(/\r?\n/)
  if (findLines.length < 2) return null
  const norm = s => s.replace(/[ \t]+$/g, '')
  const hits = []
  for (let i = 0; i <= srcLines.length - findLines.length; i++) {
    let ok = true
    for (let j = 0; j < findLines.length; j++) {
      if (norm(srcLines[i + j]) !== norm(findLines[j])) { ok = false; break }
    }
    if (ok) {
      hits.push(i)
      if (hits.length > 1) return null
    }
  }
  if (hits.length !== 1) return null
  const idx = hits[0]
  const prefix = idx > 0 ? srcLines.slice(0, idx).join(eol) + eol : ''
  const matched = srcLines.slice(idx, idx + findLines.length).join(eol)
  const repl = after.replace(/\r?\n/g, eol)
  if (matched === repl) return null
  const start = prefix.length
  const end = start + matched.length
  return { before: matched, after: repl, start, end, next: source.slice(0, start) + repl + source.slice(end) }
}
function clipPreview(text, max) {
  return text.length <= max ? text : text.slice(0, max) + '\n…'
}
function diffSummary(before, after) {
  const oldLines = before.split(/\r?\n/)
  const newLines = after.split(/\r?\n/)
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  return {
    before: clipPreview(before, 420),
    after: clipPreview(after, 420),
    removed: Math.max(0, oldEnd - start),
    added: Math.max(0, newEnd - start),
  }
}
function applyEdits(source, edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 8) return null
  const located = []
  for (const item of edits) {
    if (!item || typeof item.before !== 'string' || !item.before || typeof item.after !== 'string') return null
    const hit = normalizeEdit(source, item.before, item.after) || fuzzyLineEdit(source, item.before, item.after)
    if (!hit) return null
    located.push(hit)
  }
  located.sort((a, b) => a.start - b.start)
  for (let i = 1; i < located.length; i++) {
    if (located[i].start < located[i - 1].end) return null
  }
  let next = source
  let added = 0
  let removed = 0
  const beforeParts = []
  const afterParts = []
  for (let i = located.length - 1; i >= 0; i--) {
    const h = located[i]
    next = next.slice(0, h.start) + h.after + next.slice(h.end)
  }
  for (const h of located) {
    const d = diffSummary(h.before, h.after)
    added += d.added
    removed += d.removed
    beforeParts.push(h.before)
    afterParts.push(h.after)
  }
  const combinedBefore = beforeParts.join('\n…\n')
  const combinedAfter = afterParts.join('\n…\n')
  return {
    before: combinedBefore,
    after: combinedAfter,
    next,
    diff: {
      before: clipPreview(combinedBefore, 420),
      after: clipPreview(combinedAfter, 420),
      added,
      removed,
    },
  }
}

const fixedChecks = {
  'npm run aidebug': ['npm', 'run', 'aidebug'],
  'npm test': ['npm', 'test'],
  'npm run test': ['npm', 'run', 'test'],
  'npm run build': ['npm', 'run', 'build'],
  'npm run lint': ['npm', 'run', 'lint'],
  'npm run typecheck': ['npm', 'run', 'typecheck'],
  'cargo check': ['cargo', 'check'],
  'cargo test': ['cargo', 'test'],
}

function safeRelativeArg(arg) {
  if (!arg || arg.length > 180 || arg.startsWith('-') || /^[a-z]:/i.test(arg) || arg.startsWith('/')) {
    return false
  }
  const stripped = arg.endsWith('/...') ? arg.slice(0, -4) : arg
  if (stripped.includes('..')) return false
  const clean = stripped.replace(/^\.\//, '').replace(/\/$/, '')
  if (!clean) return arg === './...'
  return clean.split('/').every(localPart)
}

function parseCheckCommand(raw) {
  if (typeof raw !== 'string') return null
  const cmd = raw.trim()
  if (!cmd || cmd.length > 320 || /[;&|`$<>()\r\n"'\\]/.test(cmd) || sensitive.test(cmd)) return null
  if (/\s(?:--no-run|--collect-only|--list-only|-c|-e|--eval|--import|--require)\b/.test(cmd)) return null
  if (Object.hasOwn(fixedChecks, cmd)) {
    const [tool, ...args] = fixedChecks[cmd]
    return { tool, args }
  }
  const tokens = cmd.split(/\s+/)
  if (tokens.length > 12) return null
  const [head, second, ...rest] = tokens
  if (head === 'node' && second === '--test' && rest.every(safeRelativeArg)) {
    return { tool: 'node', args: ['--test', ...rest] }
  }
  if (head === 'go' && (second === 'test' || second === 'vet') && rest.length >= 1 && rest.every(a => a === './...' || a === '-v' || a === '-race' || safeRelativeArg(a))) {
    return { tool: 'go', args: [second, ...rest] }
  }
  if (head === 'python') {
    if (second === '-m' && (rest[0] === 'pytest' || rest[0] === 'unittest')) {
      const tail = rest.slice(1)
      if (tail.every(a => a === '-q' || a === '-v' || safeRelativeArg(a))) {
        return { tool: 'python', args: ['-m', rest[0], ...tail] }
      }
    }
    if (second && !rest.length && safeRelativeArg(second) && /(?:^|\/)(?:test[_.-][^/]+|[^/]+[_.-]test)\.py$/i.test(second)) {
      return { tool: 'python', args: [second] }
    }
  }
  return null
}

module.exports = {
  bytes,
  validPart,
  localPart,
  sensitive,
  normalizeEdit,
  fuzzyLineEdit,
  diffSummary,
  applyEdits,
  parseCheckCommand,
}
