// The same landing page and motion as the website, with navigation owned by the desktop.
export function startPortalNavigation(onChange: () => void) {
  const tell = (page: string) => parent.postMessage({ app: 'with-home', page }, location.origin)
  const login = document.querySelector<HTMLAnchorElement>('[data-login]')!
  const workspace = document.querySelector<HTMLAnchorElement>('[data-workspace]')!
  const brand = document.querySelector<HTMLAnchorElement>('.portal-brand')!
  const entries = document.querySelectorAll<HTMLAnchorElement>('[data-studio]')
  const dashboard = document.querySelector<HTMLAnchorElement>('[data-dashboard]')!
  const ranking = document.querySelector<HTMLAnchorElement>('[data-ranking]')!
  document.querySelector('.portal-burger')?.remove()
  document.querySelector('.portal-user-nav [data-studio]')?.remove()
  brand.setAttribute('aria-label','打开艾拉 API 官网')
  window.addEventListener('keydown',event=>{
    if (event.altKey && (event.key==='2'||event.key==='3') && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      tell(event.key==='2'?'workbench':'canvas')
    }
  })
  brand.title = '打开艾拉 API 官网'
  for (const a of entries) {
    a.removeAttribute('target')
    const label=a.querySelector('span') || a
    if(label.textContent?.trim()==='工作台')label.textContent='Agent'
  }
  const destinations: Record<string, string> = {
    '/': 'website', '/model-prices': 'prices', '/dashboard': 'account', '/dashboard?tab=ranking': 'ranking',
    '/workbench': 'workbench', '/sign-in': 'login', 'https://os.aieyra.cn/': 'cloud', '/cloud-computer': 'cloud',
    'https://pay.ldxp.cn/shop/aieyra': 'store', 'https://qm.qq.com/q/vBtTlvQ2Ag': 'community',
  }
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = a.getAttribute('href') || ''
    const page = Object.hasOwn(destinations, href) ? destinations[href] : undefined
    if (page && !['workbench','website','login'].includes(page)) a.title = '打开'
  }
  let signedIn = false
  const scene = document.querySelector<HTMLElement>('.resource-home')!
  let sleeping=false
  window.addEventListener('message', e => {
    if (e.source !== parent || e.origin !== location.origin || e.data?.app !== 'with-title') return
    const nextSleep = !e.data.active
    if (sleeping !== nextSleep) {
      sleeping=nextSleep
      scene.toggleAttribute('data-panel', sleeping)
      onChange()
    }
    signedIn = e.data.signedIn === true
    login.hidden = signedIn
    login.style.display=signedIn?'none':''
    dashboard.hidden = !signedIn
    ranking.hidden = !signedIn
    workspace.title = signedIn ? '打开仪表盘' : '先登录艾拉 Token'
  })
  window.addEventListener('click', (e) => {
    const anchor = e.target instanceof Element && e.target.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href') || ''
    const page = Object.hasOwn(destinations, href) ? destinations[href] : undefined
    e.preventDefault()
    e.stopImmediatePropagation()
    if (page) tell(page === 'account' && !signedIn ? 'login' : page)
  }, true)
  onChange()
  tell('ready')
}
