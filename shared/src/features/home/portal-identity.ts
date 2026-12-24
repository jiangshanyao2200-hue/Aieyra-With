export interface Appearance {
  username?: string
  avatar?: string
  signature?: string
}
export interface Account {
  username: string
  display_name: string
  group: string
  quota: number
  used_quota: number
  total_requests?: number
  total_tokens?: number
  legacy_rebate_percent?: number
  aieyra_profile?: Appearance
}
export function displayName(account: Account) {
  return (
    account.aieyra_profile?.username || account.display_name || account.username
  )
}
export function avatar(name: string, source?: string) {
  if (source && /^data:image\/(?:jpeg|png|webp);base64,/i.test(source)) {
    const image = document.createElement('img')
    image.className = 'user-avatar'
    image.alt = ''
    image.src = source
    return image
  }
  const badge = document.createElement('span')
  badge.className = 'user-avatar'
  badge.setAttribute('aria-hidden', 'true')
  badge.textContent = [...name][0]?.toLocaleUpperCase() || '·'
  return badge
}
