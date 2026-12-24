import type { ComponentType, ReactNode } from 'react'
import type { HistoryDB, Thread, Message, Model, Turn } from './session'
import type { Preferences } from './companion'

// The browser uses IndexedDB by default. Only an installed host entry registers
// an adapter. No URL, user role or remote response can switch the data source.
export type RequestTask = {
  user: number
  thread: Thread
  prompt: string
  model: Model
  messages: Message[]
  images?: string[]
  budget: number
  effort: string
  signal: AbortSignal
  task: import('./progress').Progress
  update: (value: string) => void
  onChange: (data: unknown, title?: string) => void
}
export type JobResult = Awaited<ReturnType<typeof import('./generate').generate>>
export type Bundle = {user:number;thread:Thread;budget:number;signal:AbortSignal;model:Model;task:import('./progress').Progress}
export interface LocalWorkbench {
  rail?: ComponentType<{
    thread:Thread; count:number; budget:number; busy:boolean; locked:boolean; expanded:boolean
    toggle:()=>void; create:()=>void; remove:()=>void; inspect:()=>void
    reveal:import('react').Ref<HTMLButtonElement>
  }>
  budgetEditor?: ComponentType<{value:number; apply:(n:number)=>void; busy?:boolean}>
  frame?: ComponentType<{
    task?: import('./progress').Progress
  }>
  opticalText?: boolean
  capability?: (args:{user:number;thread:Thread;model:Model;image?:Model;request:string})=>string|undefined
  conversation?: (args: {
    user:number;
    request:string; model:Model; image?:Model; search:boolean; photos:string[]; budget:number
    thread:Thread; task:import('./progress').Progress; signal:AbortSignal
  })=>Promise<{context:string;supplementary?:string;ocr?:boolean}>
  version?: string
  Release?: ComponentType
  accessory?: ComponentType<{busy:boolean;user:number;thread:Thread}>
  timeline?: ComponentType<{thread:Thread}>
  receipt?: ComponentType<{turn:Turn}>
  activity?: ComponentType<{task:import('./progress').Progress}>
  run?: (job:RequestTask) => Promise<JobResult>
  handles?: (prompt:string,thread:Thread) => boolean
  consolidate?: (state:Bundle, range:{text:string;through:number}) => Promise<Thread>
  support?:ComponentType<{user:number;busy:boolean;empty:boolean;usage:()=>void}>
  setup?: (prompt:string)=>void
  title: string
  Welcome: ComponentType<{ children: ReactNode }>
  prepare: (user: number) => Promise<void>
  history: (user: number) => HistoryDB
  get: (user: number, key: 'prefs' | 'last' | 'companion') => string | null
  set: (user: number, key: 'prefs' | 'last', value: string) => Promise<void>
  save: (user: number, next: Preferences) => Promise<boolean>
  listen: (user: number, update: (prefs: string | null) => void) => () => void
  signOut: () => Promise<void>
}

// Only the bundled Aieyra with entry point installs a local host.
// A website tab has no extension handshake or late capability upgrades.
export let local: LocalWorkbench | undefined

export function installWorkbench(host: LocalWorkbench) {
  local = host
}
