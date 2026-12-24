// Pure TypeScript mirror of Aieyra with/app/project-policy.cjs.
// Shared across desktop renderer, local WebUI and unit tests.
export const bytes = 1024 * 1024

const sourceCode =
  /\.(?:[cm]?[jt]sx?|go|py|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|css|scss|less|html?|svg|md|txt|json|ya?ml|toml|sql|sh|ps1|bat|cmd)$/i

const deniedBase =
  /^(?:\.|node_modules$|vendor$|dist$|build$|target$|__pycache__$|coverage$|private$|secrets?$|credentials?$|id_(?:rsa|ed25519)|con$|nul$|prn$|com\d$|lpt\d$|aux$)|(?:^|[_.-])(?:secrets?|credentials?|keystore|private[_-]?key|service[_-]?account)(?:[_.-]|$)|\.(?:db|sqlite3?|pem|der|key|p12|pfx|jks|crt|kdbx|zip|exe|dll|bin|dat|map|env)$/i

const deniedNonCode = /(?:^|[_.-])(?:tokens?|passwords?|auth)(?:[_.-]|$)/i

export const sensitive =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|gh[pousr]_\w{18,})|(?:api[_-]?key|password|access[_-]?token|secret)\s*["']?\s*[:=]\s*["'][^"'$\n]{8,}|authorization:\s*bearer\s+\S{10,})/i

const device = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i

export function validPart(part: string): boolean {
  return (
    !!part &&
    !deniedBase.test(part) &&
    (!deniedNonCode.test(part) || sourceCode.test(part)) &&
    !device.test(part) &&
    // oxlint-disable-next-line no-control-regex -- Reject unsafe control characters in untrusted input.
    !/[\x00-\x1f<>:"|?*/\\\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(part)
  )
}

export function localPart(part: string): boolean {
  return (
    validPart(part) ||
    /^(?:build|dist|target|coverage|node_modules|vendor|\.gitignore|\.gitattributes|\.editorconfig|\.github|\.vscode|\.prettierrc|\.eslintrc(?:\.json)?)$/i.test(
      part
    )
  )
}

export type LocatedEdit = {
  before: string
  after: string
  start: number
  end: number
  next: string
}

export function normalizeEdit(text: string, before: string, after: string): LocatedEdit | undefined {
  const norm = text.includes('\r\n') ? (s: string) => s.replaceAll(/\r?\n/g, '\r\n') : (s: string) => s
  const a = norm(before)
  const b = norm(after)
  if (!a || a === b || text.indexOf(a) < 0 || text.indexOf(a) !== text.lastIndexOf(a)) return undefined
  const start = text.indexOf(a)
  return { before: a, after: b, start, end: start + a.length, next: text.slice(0, start) + b + text.slice(start + a.length) }
}

export function fuzzyLineEdit(source: string, before: string, after: string): LocatedEdit | undefined {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const srcLines = source.split(/\r?\n/)
  const findLines = before.split(/\r?\n/)
  if (findLines.length < 2) return undefined
  const norm = (s: string) => s.replaceAll(/[ \t]+$/g, '')
  const hits: number[] = []
  for (let i = 0; i <= srcLines.length - findLines.length; i++) {
    let ok = true
    for (let j = 0; j < findLines.length; j++) {
      if (norm(srcLines[i + j]) !== norm(findLines[j])) {
        ok = false
        break
      }
    }
    if (ok) {
      hits.push(i)
      if (hits.length > 1) return undefined
    }
  }
  if (hits.length !== 1) return undefined
  const idx = hits[0]
  const prefix = idx > 0 ? `${srcLines.slice(0, idx).join(eol)}${eol}` : ''
  const matched = srcLines.slice(idx, idx + findLines.length).join(eol)
  const repl = after.replaceAll(/\r?\n/g, eol)
  if (matched === repl) return undefined
  const start = prefix.length
  const end = start + matched.length
  return { before: matched, after: repl, start, end, next: source.slice(0, start) + repl + source.slice(end) }
}

function clipPreview(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max)}\n…`
}

export function diffSummary(before: string, after: string) {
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

export function applyEdits(source: string, edits: { before: string; after: string }[]) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 8) return undefined
  const located: LocatedEdit[] = []
  for (const item of edits) {
    if (!item || typeof item.before !== 'string' || !item.before || typeof item.after !== 'string') return undefined
    const hit = normalizeEdit(source, item.before, item.after) ?? fuzzyLineEdit(source, item.before, item.after)
    if (!hit) return undefined
    located.push(hit)
  }
  located.sort((a, b) => a.start - b.start)
  for (let i = 1; i < located.length; i++) {
    if (located[i].start < located[i - 1].end) return undefined
  }
  let next = source
  let added = 0
  let removed = 0
  const beforeParts: string[] = []
  const afterParts: string[] = []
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

const fixedChecks: Record<string, string[]> = {
  'npm test': ['npm', 'test'],
  'npm run test': ['npm', 'run', 'test'],
  'npm run aidebug': ['npm', 'run', 'aidebug'],
  'npm run lint': ['npm', 'run', 'lint'],
  'npm run check': ['npm', 'run', 'check'],
  'npm run build': ['npm', 'run', 'build'],
  'node --test': ['node', '--test'],
  'python -m pytest': ['python', '-m', 'pytest'],
  'python -m unittest': ['python', '-m', 'unittest'],
  'go test ./...': ['go', 'test', './...'],
  'go vet ./...': ['go', 'vet', './...'],
  'cargo test': ['cargo', 'test'],
  'cargo check': ['cargo', 'check'],
}

function safeRelativeArg(arg: string): boolean {
  if (!arg || arg.startsWith('-') || arg.startsWith('/') || arg.includes('\\') || arg.includes(':')) return false
  if (arg.endsWith('/...')) {
    const base = arg.slice(0, -4).replace(/^\.\//, '')
    return !base || base.split('/').every((p) => p && p !== '.' && p !== '..' && localPart(p))
  }
  const clean = arg.replace(/^\.\//, '').replace(/\/$/, '')
  if (!clean) return false
  return clean.split('/').every((p) => p && p !== '.' && p !== '..' && localPart(p))
}

export function parseCheckCommand(raw: string): { tool: string; args: string[] } | null {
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
  if (
    head === 'go' &&
    (second === 'test' || second === 'vet') &&
    rest.length >= 1 &&
    rest.every((a) => a === './...' || a === '-v' || a === '-race' || safeRelativeArg(a))
  ) {
    return { tool: 'go', args: [second, ...rest] }
  }
  if (head === 'python') {
    if (second === '-m' && (rest[0] === 'pytest' || rest[0] === 'unittest')) {
      const tail = rest.slice(1)
      if (tail.every((a) => a === '-q' || a === '-v' || safeRelativeArg(a))) {
        return { tool: 'python', args: ['-m', rest[0], ...tail] }
      }
    }
    if (second && !rest.length && safeRelativeArg(second) && /(?:^|\/)(?:test[_.-][^/]+|[^/]+[_.-]test)\.py$/i.test(second)) {
      return { tool: 'python', args: [second] }
    }
  }
  return null
}
