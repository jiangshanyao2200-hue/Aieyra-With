import type { JobResult, RequestTask } from './local'


export type BridgeCall = { action: string; [key: string]: unknown }
export type BridgeReply = {
  name?: string
  directory?: string
  automaticFolder?: boolean
  cancelled?: boolean
  error?: string
  [key: string]: unknown
}

export type BridgeCapabilities = {
  fs: boolean
  terminal: boolean
  preview: boolean
  fetch: boolean
  search: boolean
  ocr: boolean
}

export interface HostBridge {
  readonly kind: 'desktop'
  readonly version: string
  readonly capabilities: BridgeCapabilities
  project?: (scope: string, call: BridgeCall) => Promise<BridgeReply>
  readPublicPage?: (url: string, id?: string) => Promise<string>
  publicSearch?: (query: string, id?: string) => Promise<string>
  cancelSearch?: (id: string) => Promise<void>
  opticalText?: (dataUrl: string) => Promise<string>
  openTarget?: (page: string) => Promise<void>
  observeIdentity?: (callback: () => void) => () => void
  observeProjectOutput?: (callback: (payload: { scope: string; action: string; output: string }) => void) => () => void
}

export type PersistedRunLog = {
  id: string
  threadId: string
  updated: number
  state: 'running' | 'paused' | 'done'
  summary: Record<string, unknown>
}

export interface HostExtras {
  mcpRequest?: (text: string) => boolean
  mcpRun?: (scope: string, job: RequestTask) => Promise<JobResult & { localNotice?: string }>
  mcpList?: (scope: string) => { name: string; description?: string; inputSchema: Record<string, unknown> }[]
  mcpCall?: (scope: string, name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<{ output?: string; error?: string }>
  computerTarget?: (text: string) => string | undefined
  recordRunLog?: (user: number, entry: PersistedRunLog) => Promise<void>
}

type DesktopLike = {
  project?: ((scope: string, call: BridgeCall) => Promise<BridgeReply>) | boolean
  readPublicPage?: (url: string, id?: string) => Promise<string>
  publicSearch?: (query: string, id?: string) => Promise<string>
  cancelSearch?: (id: string) => Promise<void>
  opticalText?: (value: string) => Promise<string>
  open?: (page: string) => Promise<void>
  observeIdentity?: (callback: () => void) => () => void
  observeProjectOutput?: (callback: (payload: { scope: string; action: string; output: string }) => void) => () => void
}

let hostExtras: HostExtras = {}
export function registerHostExtras(extras: HostExtras) {
  hostExtras = { ...hostExtras, ...extras }
}

export function getHostExtras(): HostExtras {
  return hostExtras
}

function readDesktopShell(): DesktopLike | undefined {
  const win = (globalThis as { window?: { withDesktop?: DesktopLike } }).window
  return win?.withDesktop
}

function wrapDesktop(shell: DesktopLike): HostBridge {
  const hasFs = !!shell.project
  const projectFn = typeof shell.project === 'function' ? shell.project : undefined
  return {
    kind: 'desktop',
    version: 'desktop',
    capabilities: {
      fs: hasFs,
      terminal: hasFs,
      preview: hasFs,
      fetch: !!shell.readPublicPage,
      search: !!shell.publicSearch,
      ocr: !!shell.opticalText,
    },
    project: projectFn ? (scope, call) => projectFn(scope, call) : undefined,
    readPublicPage: typeof shell.readPublicPage === 'function' ? shell.readPublicPage.bind(shell) : undefined,
    publicSearch: typeof shell.publicSearch === 'function' ? shell.publicSearch.bind(shell) : undefined,
    cancelSearch: typeof shell.cancelSearch === 'function' ? shell.cancelSearch.bind(shell) : undefined,
    opticalText: typeof shell.opticalText === 'function' ? shell.opticalText.bind(shell) : undefined,
    openTarget: typeof shell.open === 'function' ? shell.open.bind(shell) : undefined,
    observeIdentity: typeof shell.observeIdentity === 'function' ? shell.observeIdentity.bind(shell) : undefined,
    observeProjectOutput:
      typeof shell.observeProjectOutput === 'function' ? shell.observeProjectOutput.bind(shell) : undefined,
  }
}

let cachedDesktopShell: DesktopLike | undefined
let cachedDesktopBridge: HostBridge | undefined

export function getHostBridge(): HostBridge | undefined {
  const shell = readDesktopShell()
  if (shell) {
    if (shell !== cachedDesktopShell || !cachedDesktopBridge) {
      cachedDesktopShell = shell
      cachedDesktopBridge = wrapDesktop(shell)
    }
    return cachedDesktopBridge
  }
  cachedDesktopShell = undefined
  cachedDesktopBridge = undefined
  return undefined
}
