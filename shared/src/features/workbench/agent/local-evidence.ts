import type { Call, Reply } from './project'

const noWritePattern =
  /(?:不用|不要|禁止|无需|先别|别)(?:改|保存|写入|动手|修改)|只(?:需|要|给我|输出|返回|展示|看).{0,16}(?:代码|示例)|^(?:如何|怎么|怎样|为什么|什么是)|\bhow\s+to\b|教程/iu
const writeGoalPattern =
  /(?:新建|写入|创建|另存|保存到|导出到|写个|写一个|改成|改为|修改|修复|写份|(?:画|做)(?:一?个)?.{0,14}(?:html|svg)|生成.{0,12}(?:文件|网页)|\b(?:write|create|edit|fix|save)\b)/iu
const commandGoalPattern =
  /(?:运行|执行).{0,6}(?:测试|检查|脚本|命令|程序|npm|node|python|git|pwsh)|(?:用|通过).{0,4}(?:终端|命令行|powershell)|\brun (?:tests?|npm|node|git|python)\b/iu
const inspectGoalPattern =
  /(?:看看|查看|读取|列出|扫描|检查|分析|排查|搜索|查找|读一下|翻一下|看下).{0,16}(?:文件|目录|代码|项目|仓库|日志|桌面|标签页|截图|图片|\.[a-z]{1,8}\b)|(?:当前|这个)(?:项目|仓库|目录|文件夹|标签页)|(?:(?<![a-z])[a-z]:[\\/]|~[\\/])/iu

// Unbuilt HTML templates containing substitution tokens (e.g. src="@@day", {{hero}}, <% ... %>)
// are intermediate build inputs rather than standalone offline pages.
const templateTokenPattern = /(?:(?:src|href)=["']@@[\w.-]+["']|\{\{\s*[\w.-]+\s*\}\}|<%[\s\S]{1,120}?%>)/u

function looksLikeTemplate(c: Call): boolean {
  const sample = [c.text, c.after].filter((s): s is string => typeof s === 'string').join('\n')
  return sample.length > 0 && templateTokenPattern.test(sample)
}

// Only real host replies supply evidence. Ordinary conversation and Q&A do not
// require local tool calls; only explicit write, command, or local inspection
// goals are checked for missing receipts.
export class LocalEvidence {
  private observed = false
  private terminal = false
  private changed = false
  private failed = false
  private pages = new Set<string>()
  private templates = new Set<string>()
  readonly needsWrite: boolean
  readonly needsCommand: boolean
  readonly needsObserve: boolean

  constructor(goal: string, standalone = false) {
    this.needsWrite = standalone || (!noWritePattern.test(goal) && writeGoalPattern.test(goal))
    this.needsCommand = commandGoalPattern.test(goal)
    this.needsObserve = this.needsWrite || this.needsCommand || inspectGoalPattern.test(goal)
  }

  record(c: Call, r: Reply) {
    if (
      ![
        'read',
        'list',
        'find',
        'view_image',
        'search',
        'read_url',
        'read_tab',
        'write',
        'edit',
        'check',
        'terminal',
        'preview',
        'mcp',
        'delegate',
      ].includes(c.action)
    ) {
      return
    }
    const ok = !r.error && !r.cancelled && !r.stopped && (r.code === undefined || r.code === 0)
    this.failed = !ok
    if (!ok) return
    const name = String(r.path || r.saved || c.path || '').replaceAll('\\', '/')
    if (c.action === 'write' || c.action === 'edit') {
      if (!r.saved || r.readBack === false) return
      this.changed = true
      if (/\.(?:html|svg)$/i.test(name)) {
        if (looksLikeTemplate(c)) {
          this.templates.add(name)
          this.pages.delete(name)
        } else if (!this.templates.has(name)) {
          this.pages.add(name)
        }
      }
    }
    if (c.action === 'check' || c.action === 'terminal') {
      if (r.code !== 0) return
      this.terminal = true
      // If a build/test script compiled and verified the deliverable after a template edit,
      // do not force previewing unbuilt template sources.
      if (this.templates.size > 0 && /\b(?:unittest|pytest|playwright|test_aidebug)\b/i.test(String(c.command || ''))) {
        this.pages.clear()
      }
    }
    if (c.action === 'preview' && r.rendered === true && !r.errors) {
      const broken = (r.images as { broken?: number } | undefined)?.broken ?? 0
      if (broken === 0) this.pages.delete(name)
    }
    this.observed = true
  }

  get preview() {
    return this.pages.values().next().value
  }

  missing() {
    if (this.failed) {
      return '上一次实际操作没有成功。请修复根因重试；若仍无法完成，立即调用 blocked 简明说明失败原因，严禁把未写入的文件正文贴到回复里让用户复制。'
    }
    if (this.needsWrite && !this.changed) {
      return '没有文件写入回执。请实际调用 change 新建或修改文件；若无可用写入工具或无法写入，请立即调用 blocked 说明原因，不要把整篇文件正文输出到对话中让用户手动复制。'
    }
    if (this.needsCommand && !this.terminal) {
      return '还没有成功执行命令的回执。请实际运行用户要求的命令并核对结果；无法执行时请直接调用 blocked 说明原因。'
    }
    if (this.needsObserve && !this.observed) {
      return '尚无实际工具回执。请按需调用本机工具核实，缺少信息或不具备条件时用 blocked 说明原因。'
    }
    return ''
  }
}
