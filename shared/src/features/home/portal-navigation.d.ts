import type { Account } from './portal-identity'
export type AccountTab =
  'dashboard' | 'keys' | 'logs' | 'prices' | 'ranking' | 'profile' | 'sponsor'
export type PortalView =
  | 'home'
  | 'login'
  | 'register'
  | 'forgot'
  | 'reset'
  | 'otp'
  | 'account'
  | 'prices'
export type PortalSession = { id: number; role: number }
export type PortalActions = {
  go: (view: PortalView, replace?: boolean) => void
  session: () => Promise<PortalSession | null>
  signedIn: (session: PortalSession) => void
  signedOut: () => void
  reflectAccount: (account: Account) => void
  syncTab: (tab: AccountTab, replace?: boolean) => void
}

