const rawBasePath = (
  typeof import.meta.env === 'undefined'
    ? ''
    : (import.meta.env.VITE_AIEYRA_BASE_PATH ?? '')
).trim()

function normalizeBasePath(value: string): string {
  if (value === '' || value === '/') return ''
  if (
    !/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(value) ||
    value.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error('VITE_AIEYRA_BASE_PATH must be an absolute path')
  }
  return value
}

export const ADMIN_WORKSPACE_PATH = '/admin'
export const API_BASE_PATH = normalizeBasePath(rawBasePath)

export function isAdminWorkspacePath(pathname: string): boolean {
  return (
    pathname === ADMIN_WORKSPACE_PATH ||
    pathname.startsWith(`${ADMIN_WORKSPACE_PATH}/`)
  )
}

export const IS_ADMIN_WORKSPACE =
  !API_BASE_PATH &&
  typeof window !== 'undefined' &&
  isAdminWorkspacePath(window.location.pathname)

export const IS_USER_CONSOLE =
  !API_BASE_PATH &&
  typeof window !== 'undefined' &&
  /^\/console(?:\/|$)/.test(window.location.pathname)
const workspaceRoot = IS_ADMIN_WORKSPACE ? ADMIN_WORKSPACE_PATH : API_BASE_PATH
export const APP_BASE_PATH = IS_USER_CONSOLE ? '/console' : workspaceRoot

export function portalSignInPath(): string {
  return `/sign-in?${new URLSearchParams({ redirect: window.location.pathname + window.location.search })}`
}

export function appPath(path: string): string {
  if (
    !APP_BASE_PATH ||
    path === '' ||
    path.startsWith('#') ||
    path.startsWith('?')
  ) {
    return path
  }
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(path)) return path
  if (!path.startsWith('/')) return path
  if (
    (IS_ADMIN_WORKSPACE || IS_USER_CONSOLE) &&
    (/^\/(?:api|pg|v1|v1beta|mj|assets|static)(?:[/?#]|$)/.test(path) ||
      /\.[a-z0-9]{1,8}(?:[?#]|$)/i.test(path))
  ) {
    return path
  }
  if (path === APP_BASE_PATH || path.startsWith(`${APP_BASE_PATH}/`)) {
    return path
  }
  return `${APP_BASE_PATH}${path}`
}

export function appPathname(pathname: string): string {
  if (!APP_BASE_PATH) return pathname
  if (pathname === APP_BASE_PATH) return '/'
  if (pathname.startsWith(`${APP_BASE_PATH}/`)) {
    return pathname.slice(APP_BASE_PATH.length) || '/'
  }
  return pathname
}
