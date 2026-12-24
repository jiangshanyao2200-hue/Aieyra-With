'use strict'
// Trusted desktop entry only. Key material never enters process arguments or generated profiles.
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const win = process.platform === 'win32'
const packages = Object.freeze({
  codex: '@openai/codex',
  claude: '@anthropic-ai/claude-code',
  dsh: '@deepseek-ai/dsh',
})
const dirs = () =>
  [
    ...(process.env.PATH || '').split(path.delimiter),
    ...(win ? [] : ['/usr/local/bin', '/opt/homebrew/bin']),
  ].filter((d) => path.isAbsolute(d))
function exists(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}
const binary = (tool) =>
  dirs()
    .map((d) => path.join(d, tool + (win ? '.exe' : '')))
    .find(exists)
const npm = () =>
  dirs()
    .flatMap((d) => [
      path.join(d, 'node_modules/npm/bin/npm-cli.js'),
      path.resolve(d, '../lib/node_modules/npm/bin/npm-cli.js'),
    ])
    .find(exists)
function find(tool, install) {
  const node = binary('node')
  if (node)
    for (const folder of [install, ...dirs()]) {
      const root = path.resolve(folder, 'node_modules', packages[tool])
      try {
        const pkg = JSON.parse(
          fs.readFileSync(path.join(root, 'package.json'), 'utf8')
        )
        const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[tool]
        if (pkg.name !== packages[tool] || typeof entry !== 'string') continue
        const file = path.resolve(root, entry)
        if (file.startsWith(root + path.sep) && exists(file)) {
          if (/\.[cm]?js$/i.test(file)) return { program: node, script: file }
          if (!win || file.endsWith('.exe')) return { program: file }
        }
      } catch {}
    }
  const program = binary(tool)
  return program ? { program } : null
}
function validate(url, model, key) {
  const u = new URL(url)
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    u.port ||
    !/^\/[a-zA-Z0-9_./-]*$/.test(u.pathname) ||
    u.href.length > 256
  )
    throw Error()
  if (
    typeof key !== 'string' ||
    !/^[!-~]{8,1024}$/.test(key) ||
    typeof model !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,127}$/.test(model)
  )
    throw Error()
  return { url: u.href.replace(/\/+$/, ''), model, key }
}
function profile(tool, dir, config) {
  const { url, model, key } = config
  const base = url.endsWith('/v1') ? url : url + '/v1'
  if (tool === 'codex')
    return {
      env: { CODEX_HOME: dir, AIEYRA_API_KEY: key },
      file: 'config.toml',
      content:
        'model = ' +
        JSON.stringify(model) +
        '\nmodel_provider = "aieyra"\n[model_providers.aieyra]\nname = "Aieyra"\nbase_url = ' +
        JSON.stringify(base) +
        '\nenv_key = "AIEYRA_API_KEY"\nwire_api = "responses"\n',
    }
  if (tool === 'claude')
    return {
      env: {
        CLAUDE_CONFIG_DIR: dir,
        ANTHROPIC_BASE_URL: url.replace(/\/v1$/, ''),
        ANTHROPIC_AUTH_TOKEN: key,
        ANTHROPIC_MODEL: model,
      },
    }
  if (tool === 'dsh')
    return {
      env: { DSH_HOME: dir, AIEYRA_API_KEY: key },
      file: 'cordis.patch.yml',
      content: JSON.stringify(
        [
          {
            insert: [
              {
                id: 'llm-pi-ai-aieyra',
                name: '@deepseek-ai/dsh-llm-pi-ai/provider',
                config: {
                  provider: 'aieyra',
                  displayName: 'Aieyra',
                  apiKeyEnv: 'AIEYRA_API_KEY',
                  api: 'openai-completions',
                  baseURL: base,
                  models: [{ id: model }],
                },
              },
            ],
          },
        ],
        null,
        2
      ),
    }
  throw Error()
}
function atomic(file, data) {
  const tmp = file + '.' + crypto.randomUUID()
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    if (exists(tmp)) fs.unlinkSync(tmp)
  }
}
function environment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|SYSTEMROOT|COMSPEC|WINDIR|USERPROFILE|TEMP|TMP|TMPDIR|LANG|APPDATA|LOCALAPPDATA|PROGRAMFILES|PATHEXT|HOMEDRIVE|HOMEPATH|SHELL|TERM|USERNAME|NUMBER_OF_PROCESSORS)$/i.test(
        k
      )
    )
  )
}
function installTo(folder, tool) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary('node'),
      [
        npm(),
        'install',
        '--prefix',
        folder,
        '--no-fund',
        '--no-audit',
        '--registry=https://registry.npmjs.org',
        packages[tool] + '@latest',
      ],
      {
        cwd: folder,
        windowsHide: true,
        stdio: 'ignore',
        shell: false,
        env: environment(),
        timeout: 240000,
      }
    )
    child.once('error', reject)
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error())
    )
  })
}
function launchCli(tool, located, profile, cwd) {
  const env = { ...environment(), ...profile.env }
  let program = located.program,
    args = located.script ? [located.script] : []
  if (tool === 'dsh') args.push('web')
  if (tool !== 'dsh') {
    if (!win) throw Error()
    env.WITH_TOOL_PROGRAM = program
    env.WITH_TOOL_SCRIPT = located.script || ''
    program = path.join(
      process.env.SystemRoot,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )
    args = [
      '-NoLogo',
      '-NoProfile',
      '-NoExit',
      '-Command',
      'if ($env:WITH_TOOL_SCRIPT) { & $env:WITH_TOOL_PROGRAM $env:WITH_TOOL_SCRIPT } else { & $env:WITH_TOOL_PROGRAM }',
    ]
  }
  return new Promise((resolve, reject) => {
    const p = spawn(program, args, {
      cwd,
      env,
      shell: false,
      detached: true,
      windowsHide: false,
      stdio: 'ignore',
    })
    p.once('error', reject)
    p.once('spawn', () => {
      p.unref()
      resolve()
    })
  })
}
function manager({ app, dialog, safeStorage }, identify) {
  let busy = false
  return async function manage(win, body) {
    if (busy) return { error: '正在处理另一项配置。' }
    busy = true
    try {
      const { tool, action } = body || {}
      if (typeof tool !== 'string' || !Object.hasOwn(packages, tool))
        throw Error()
      const user = await identify(win)
      if (!Number.isSafeInteger(user) || user <= 0 || user !== body.user)
        throw Error()
      const base = path.join(
        app.getPath('userData'),
        'Connections',
        String(user),
        tool
      )
      const install = path.join(base, 'client')
      const file = path.join(base, 'key.enc')
      const secured =
        safeStorage.isEncryptionAvailable() &&
        ['win32', 'darwin'].includes(process.platform)
      const read = () => {
        if (!secured) throw Error()
        const cfg = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)))
        return validate(cfg.url, cfg.model, cfg.key)
      }
      const allow = async (message, detail) => {
        const choice = await dialog.showMessageBox(win, {
          message,
          detail,
          type: 'question',
          buttons: ['取消', '允许'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        })
        return (
          choice.response === 1 &&
          !win.isDestroyed() &&
          (await identify(win)) === user
        )
      }
      const found = find(tool, install)
      if (action === 'install') {
        if (!binary('node') || !npm())
          return { error: '请先安装 Node.js 和 npm，重启应用后再试。' }
        if (
          !(await allow(
            '安装或更新 ' + packages[tool] + '？',
            '从 npm 官方仓库安装到当前账号专用目录。安装包可能执行安装脚本，不修改全局配置。'
          ))
        )
          return { cancelled: true }
        await installTo(install, tool)
        if (!find(tool, install)) throw Error()
      } else if (action === 'forget') {
        if (
          !(await allow(
            '移除 ' + tool + ' 的连接？',
            '删除本机加密密钥。已启动的程序需要单独关闭。'
          ))
        )
          return { cancelled: true }
        if (exists(file)) fs.unlinkSync(file)
      } else if (action === 'save') {
        if (!secured) return { error: '系统加密不可用，未保存。' }
        const cfg = validate(body.url, body.model, body.key)
        if (
          !(await allow(
            '保存 ' + tool + ' 的独立连接？',
            '目标 ' +
              cfg.url +
              '\n模型 ' +
              cfg.model +
              '\n仅在此账号下加密保存，启动时交给这个程序。'
          ))
        )
          return { cancelled: true }
        fs.mkdirSync(base, { recursive: true, mode: 0o700 })
        atomic(file, safeStorage.encryptString(JSON.stringify(cfg)))
      } else if (action === 'launch') {
        if (!found) return { error: '请先安装工具。' }
        if (!winPlatform() && tool !== 'dsh')
          return { error: '本版仅支持在 Windows 打开交互终端。' }
        const config = read()
        if (
          !(await allow(
            '使用独立配置启动 ' + tool + '？',
            '目标 ' +
              config.url +
              '\n程序 ' +
              (found.script || found.program) +
              '\n程序及其子进程能使用这份密钥。退出工作台后请单独关闭它。'
          ))
        )
          return { cancelled: true }
        const dir = path.join(base, 'profile')
        const cwd = path.join(base, 'workspace')
        for (const d of [dir, cwd])
          fs.mkdirSync(d, { recursive: true, mode: 0o700 })
        const item = profile(tool, dir, config)
        if (item.file) atomic(path.join(dir, item.file), item.content)
        await launchCli(tool, found, item, cwd)
      } else if (action !== 'status') throw Error()
      let current = null
      if (exists(file)) {
        try {
          current = read()
        } catch {
          if (action === 'save' || action === 'launch') throw Error()
        }
      }
      return {
        installed: !!find(tool, install),
        node: !!binary('node') && !!npm(),
        connected: !!current,
        secured,
        url: current?.url,
        model: current?.model,
      }
    } catch {
      return {
        error: '操作未完成。请核对登录状态、HTTPS 地址、模型、密钥和工具环境。',
      }
    } finally {
      busy = false
    }
  }
}
function winPlatform() {
  return win
}
module.exports = { manager, profile, validate }
