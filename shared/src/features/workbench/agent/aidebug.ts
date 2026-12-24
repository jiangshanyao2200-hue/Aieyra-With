import type { Call, Reply } from './project'

export type Evidence = {
  command: string
  code: number | null
  ms: number
  passed: boolean
  stopped: boolean
}

export const protocol = [
  'AIDEBUG 验收约定。开发程序、脚本或修改代码库时同步编写或运行可重复断言，优先扩展现有测试，不得删除断言或弱化测试；单文件静态 HTML/SVG 页面直接用内置 preview 工具验证渲染、报错与溢出即可，无需额外生成测试脚本文件。',
  '多文件新项目可为实际入口编写有界启动与行为测试（如 aidebug.test.cjs、test_aidebug.py、*_test.go），不要留常驻开发服务器。',
  '最后一次代码修改后必须运行对应检查并核对结果，失败时据诊断修复复验。仅编译通过不能声称实机验证。没有运行条件时说明阻碍。',
].join('\n')

export async function recipe(read: (input: Call) => Promise<Reply>) {
  const root = await read({ action: 'list', path: '' })
  if (root.error) throw new Error(root.error)
  const files = Array.isArray(root.items) ? (root.items.filter((f) => typeof f === 'string') as string[]) : []
  if (files.includes('package.json')) {
    const info = await read({ action: 'read', path: 'package.json' })
    if (info.error) throw new Error(info.error)
    try {
      const scripts = JSON.parse(String(info.text))?.scripts
      if (typeof scripts?.aidebug === 'string') return 'npm run aidebug'
      if (scripts?.test && !String(scripts.test).includes('no test specified')) return 'npm test'
    } catch {
      /* A partial manifest is not evidence of a test. */
    }
  }
  if (files.includes('go.mod')) return 'go test ./...'
  if (files.includes('Cargo.toml')) return 'cargo test'
  if (files.some((f) => /^test.*\.py$/.test(f))) return 'python -m unittest'
  if (files.includes('pyproject.toml') || files.includes('pytest.ini')) return 'python -m pytest'
  if (files.some((f) => /\.(?:test|spec)\.[cm]?js$/.test(f)) || files.includes('test/')) return 'node --test'
  return ''
}

// Only a standalone test command can satisfy a pending code validation.
export function runsTests(command: string) {
  const trimmed = command.trim()
  if (!trimmed || /[;&|`$<>()\r\n]/.test(trimmed) || /\s(?:--no-run|--collect-only|--list-only)\b/.test(trimmed)) {
    return false
  }
  return /^(?:(?:npm|pnpm|yarn|bun) (?:test|run (?:test|aidebug))(?:\s+[^\s]+)*|npx (?:vitest run|jest)(?:\s+[^\s]+)*|node (?:--test|AIDEBUG run)(?:\s+[^\s]+)*|go test(?:\s+[^\s]+)*|(?:python -m (?:unittest|pytest)|python (?:[^\s/]+\/)*(?:test[_.-][^\s/]+|[^\s/]+[_.-]test)\.py|uv run pytest|pytest)(?:\s+[^\s]+)*|cargo test(?:\s+[^\s]+)*)$/.test(
    trimmed
  )
}

export function evidence(command: string, result: Reply, ms: number): Evidence {
  const code = typeof result.code === 'number' ? result.code : null
  const output = String(result.output || '')
  const noGoTests =
    /\[no test files\]|\[no tests to run\]/.test(output) && !/^ok\s+(?!.*\[no tests to run\])/m.test(output)
  const skipped = /(?:# pass 0\b|# cancelled [1-9]\d*|^ℹ pass 0\b|^Tests:\s+\d+ skipped,\s+\d+ total)/im.test(output)
  const empty =
    (runsTests(command) &&
      (!output.trim() ||
        /^(?:no tests found|no tests ran|no tests collected|ℹ tests 0\b|ℹ cancelled [1-9]\d*)/im.test(output))) ||
    noGoTests ||
    skipped ||
    (/\b0 tests?\b|Ran 0 tests|collected 0 items|# tests 0\b|^running 0 tests\s*$/im.test(String(result.output || '')) &&
      !/(# tests [1-9]|running [1-9]\d* tests?)/i.test(output))
  return {
    command,
    ms,
    code,
    passed: code === 0 && !result.stopped && !result.error && !empty,
    stopped: !!result.stopped,
  }
}
