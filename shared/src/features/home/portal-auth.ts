import type {
  RegistrationCaptcha,
  RegistrationDocuments,
  SystemStatus,
} from '../auth/types'
import {
  errorText,
  panelButton,
  PortalError,
  portalRequest,
} from './portal-api'
import { requiredElement } from './portal-dom'
import type { PortalActions, PortalView } from './portal-navigation'

type AuthView = Exclude<PortalView, 'home' | 'account' | 'prices'>
type Policy = NonNullable<SystemStatus['data']>
type ChallengeWidget = NonNullable<Window['turnstile']>
let widgetScript: Promise<ChallengeWidget> | undefined
let registeredName = ''
function loadWidget() {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  return (widgetScript ??= new Promise<ChallengeWidget>((resolve, reject) => {
    const script = document.createElement('script')
    const failed = () => {
      clearTimeout(timer)
      script.remove()
      widgetScript = undefined
      reject(new Error('验证服务未能载入，请重试。'))
    }
    const timer = setTimeout(failed, 12000)
    script.addEventListener('load', () => {
      if (!window.turnstile) {
        failed()
        return
      }
      clearTimeout(timer)
      resolve(window.turnstile)
    })
    script.addEventListener('error', failed)
    script.src =
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    document.head.append(script)
  }))
}
// A summary applies only to the exact text currently approved by the operator.
const documentSummaries: Record<string, string> = {
  f2b5cf910e872906467d6174a5f9628afd08fccad68d0d26e56526e722143e27:
    '我们会处理提供服务所需的账号、使用记录和系统日志。',
  '8ab05526d6176bc2f842bf312578362077738004ea97976e9176041909b3ffb7':
    '请自行评估使用服务的财产风险，依法不能免除的责任仍按法律处理。',
}
async function showDocument(
  title: string,
  content: string,
  signal: AbortSignal
) {
  if (signal.aborted) return
  const dialog = document.createElement('dialog')
  dialog.className = 'legal-dialog'
  dialog.setAttribute('aria-label', title)
  const head = document.createElement('h2')
  head.textContent = title
  const article = document.createElement('article')
  if (/^https?:\/\/[^\s]+$/i.test(content.trim())) {
    const link = document.createElement('a')
    link.href = content.trim()
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.textContent = '打开条款原文'
    article.append(link)
  } else if (/<[a-z][\s\S]*>/i.test(content)) {
    const template = document.createElement('template')
    template.innerHTML = content
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        article.append(node.textContent || '')
        return
      }
      if (
        !(node instanceof Element) ||
        /^(STYLE|SCRIPT|LINK|META|IFRAME|NOSCRIPT|TEMPLATE)$/i.test(
          node.tagName
        )
      ) {
        return
      }
      for (const child of node.childNodes) walk(child)
      if (/^(P|H[1-6]|LI|BR|SECTION|DIV|TR)$/i.test(node.tagName)) {
        article.append('\n')
      }
    }
    for (const child of template.content.childNodes) walk(child)
  } else article.textContent = content
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(content.trim())
  )
  if (signal.aborted) return
  const version = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  dialog.append(head)
  const summary = documentSummaries[version]
  if (summary) {
    const sentence = document.createElement('p')
    sentence.className = 'legal-summary'
    sentence.textContent = summary
    const details = document.createElement('details')
    const toggle = document.createElement('summary')
    toggle.textContent = '查看完整条款'
    details.append(toggle, article)
    dialog.append(sentence, details)
  } else dialog.append(article)
  dialog.append(panelButton('关闭', () => dialog.close(), 'panel-secondary'))
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close()
  })
  document.body.append(dialog)
  dialog.addEventListener('close', () => dialog.remove())
  signal.addEventListener(
    'abort',
    () => {
      if (dialog.open) dialog.close()
    },
    { once: true }
  )
  dialog.showModal()
}

const field = (name: string, label: string, attrs: string) =>
  `<label class="field">${label}<input name="${name}" ${attrs} required></label>`
const username = (register: boolean) =>
  field(
    'username',
    register ? '用户名' : '用户名或邮箱',
    'autocomplete="username" autocapitalize="none" spellcheck="false"'
  )
const password = (register: boolean) =>
  field(
    'password',
    '密码',
    register
      ? 'type="password" autocomplete="new-password" placeholder="8 至 20 个字符"'
      : 'type="password" autocomplete="current-password"'
  )
const labels: Record<AuthView, string> = {
  login: '登录',
  register: '创建账户',
  otp: '验证并登录',
  forgot: '发送重置邮件',
  reset: '确认重置密码',
}

export async function renderAuth(
  panel: HTMLElement,
  view: AuthView,
  actions: Pick<PortalActions, 'go' | 'session' | 'signedIn'>,
  signal: AbortSignal,
  policy: Policy
) {
  const request = <T>(path: string, body?: unknown) =>
    portalRequest<T>(path, signal, { body })
  if (signal.aborted) return
  const register = view === 'register'
  const canRegister =
    policy.register_enabled !== false &&
    policy.password_register_enabled !== false
  const params = new URLSearchParams(location.search)
  const disabled =
    (register && !canRegister) ||
    (view === 'login' && policy.password_login_enabled === false) ||
    (view === 'reset' && (!params.get('email') || !params.get('token')))
  const docsForLogin =
    view === 'login' &&
    (policy.user_agreement_enabled || policy.privacy_policy_enabled)
  const links = register
    ? ['隐私政策', '免责声明']
    : [
        ...(policy.user_agreement_enabled ? ['用户协议'] : []),
        ...(policy.privacy_policy_enabled ? ['隐私政策'] : []),
      ]
  const consent = `<div class="panel-consent"><input name="consent" id="portal-consent" type="checkbox" required><div><label for="portal-consent">我已阅读并同意</label> ${links.map((label) => `<button type="button" class="panel-link" data-document="${label}">${label}</button>`).join(' 和 ')}</div></div>`
  const captcha = `<div class="panel-field-row">${field('captcha', '图形验证码', 'autocomplete="off" autocapitalize="characters" spellcheck="false" minlength="6" maxlength="6" placeholder="输入图中的 6 个字符"')}<button class="captcha-refresh" type="button" title="更换图形验证码" aria-label="更换图形验证码">载入图片</button></div>`
  const email = field(
    'email',
    '邮箱',
    'type="email" autocomplete="email" placeholder="name@example.com"'
  )
  const emailFields = `${email}<div class="panel-field-row">${field('verification_code', '邮箱验证码', 'autocomplete="one-time-code"')}<button type="button" class="panel-secondary" data-send>发送验证码</button></div>`
  const forms: Record<AuthView, string> = {
    login: username(false) + password(false) + (docsForLogin ? consent : ''),
    register:
      username(true) +
      password(true) +
      field(
        'confirm',
        '确认密码',
        'type="password" autocomplete="new-password"'
      ) +
      (policy.email_verification ? emailFields : '') +
      captcha +
      consent,
    otp: field(
      'code',
      '验证器动态码或备用码',
      'autocomplete="one-time-code" placeholder="6 位动态码或 XXXX-XXXX"'
    ),
    forgot: email,
    reset: '<p>确认后将生成新的登录密码，请妥善保存。</p>',
  }
  const challengeEnabled =
    !!policy.turnstile_check && ['login', 'register', 'forgot'].includes(view)
  const reminder = register
    ? '<p class="registration-reminder">请您遵守当地法律法规，不要违法。</p>'
    : ''
  panel.innerHTML = `<form class="panel-form"><fieldset>${disabled ? '' : `${forms[view] + (challengeEnabled ? '<div data-widget></div>' : '') + reminder}<button type="submit" class="panel-primary">${labels[view]}</button>`}</fieldset><p class="panel-feedback" role="status"></p></form><div class="panel-footer"></div>`
  const form = requiredElement(panel, 'form')
  for (const field of form.querySelectorAll<HTMLInputElement>(
    'input[type=password]'
  )) {
    const label = field.parentElement
    if (!label) continue
    const wrap = document.createElement('div')
    wrap.className = 'password-control'
    label.before(wrap)
    const reveal = panelButton(
      '显示',
      () => setVisible(field.type === 'password'),
      'password-toggle'
    )
    function setVisible(visible: boolean) {
      field.type = visible ? 'text' : 'password'
      reveal.textContent = visible ? '隐藏' : '显示'
      reveal.setAttribute(
        'aria-label',
        reveal.textContent + (field.name === 'confirm' ? '确认密码' : '密码')
      )
    }
    setVisible(false)
    field.spellcheck = false
    field.autocapitalize = 'off'
    wrap.append(label, reveal)
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) setVisible(false)
      },
      { signal }
    )
    form.addEventListener('submit', () => setVisible(false), { signal })
  }
  const controls = requiredElement(form, 'fieldset')
  const message = requiredElement<HTMLElement>(form, '.panel-feedback')
  const footer = requiredElement<HTMLElement>(panel, '.panel-footer')
  const input = (name: string) =>
    form.elements.namedItem(name) as HTMLInputElement
  const link = (label: string, to: PortalView) =>
    panelButton(label, () => actions.go(to))
  if (view === 'login') {
    if (canRegister) {
      const invitation = document.createElement('span')
      invitation.append('还没有账号？', link('注册账号', 'register'))
      footer.append(invitation)
    }
    if (policy.email_verification) footer.append(link('忘记密码', 'forgot'))
    if (registeredName && !disabled) {
      input('username').value = registeredName
      registeredName = ''
      message.textContent = '账户已创建，请登录。'
    }
  } else {
    footer.append(
      link(view === 'register' ? '已有账号，去登录' : '返回登录', 'login')
    )
  }
  if (disabled) {
    message.textContent =
      view === 'reset'
        ? '重置链接不完整，请重新申请。'
        : '当前暂未开放此登录或注册方式。'
    return
  }

  let documents: RegistrationDocuments | undefined
  let captchaData: RegistrationCaptcha | undefined
  let captchaEpoch = 0
  let expires = 0
  let token = ''
  let widget: ChallengeWidget | undefined
  let widgetId: string | undefined
  let busy = false
  let confirming = 0
  const submit = requiredElement<HTMLButtonElement>(form, '[type=submit]')
  function availability() {
    submit.disabled =
      busy ||
      (register && (!captchaData || !documents)) ||
      (challengeEnabled && !token && !confirming)
  }
  const notice = (value: string) => {
    if (!signal.aborted) message.textContent = value
  }
  async function refreshCaptcha() {
    const button = requiredElement<HTMLButtonElement>(form, '.captcha-refresh')
    const epoch = ++captchaEpoch
    captchaData = undefined
    input('captcha').value = ''
    button.disabled = true
    button.textContent = '载入图片'
    availability()
    try {
      const data = await request<RegistrationCaptcha>(
        '/api/user/register/captcha'
      )
      if (signal.aborted || epoch !== captchaEpoch) return
      if (!data.id || !data.image.startsWith('data:image/png;base64,')) {
        throw new Error()
      }
      captchaData = data
      expires = Date.now() + data.expires_in * 1000
      const img = document.createElement('img')
      img.alt = '六位图形验证码，点击换一张'
      img.src = data.image
      button.replaceChildren(img)
    } catch {
      if (!signal.aborted) {
        button.textContent = '重新获取'
        notice('验证码暂时无法载入，点击重新获取。')
      }
    } finally {
      if (!signal.aborted && epoch === captchaEpoch) {
        button.disabled = false
        availability()
      }
    }
  }
  async function loadDocuments() {
    documents = await request<RegistrationDocuments>('/api/user/register/legal')
    if (!documents?.privacy?.version || !documents.disclaimer?.version) {
      throw new Error('暂时无法载入注册条款，请重试。')
    }
    availability()
  }
  for (const b of form.querySelectorAll<HTMLButtonElement>('[data-document]')) {
    b.addEventListener('click', async () => {
      const title = b.dataset.document
      if (!title) return
      try {
        const content = register
          ? documents?.[title === '隐私政策' ? 'privacy' : 'disclaimer'].content
          : await request<string>(
              title === '隐私政策'
                ? '/api/privacy-policy'
                : '/api/user-agreement'
            )
        if (content) await showDocument(title, content, signal)
        else notice('条款暂时无法读取，请稍后重试。')
      } catch (err) {
        notice(errorText(err))
      }
    })
  }
  if (register) {
    requiredElement<HTMLButtonElement>(
      form,
      '.captcha-refresh'
    ).addEventListener('click', () => void refreshCaptcha())
    await Promise.all([loadDocuments(), refreshCaptcha()])
    if (signal.aborted) return
  }
  if (challengeEnabled) {
    availability()
    widget = await loadWidget()
    if (signal.aborted) return
    widgetId = widget.render(requiredElement(form, '[data-widget]'), {
      sitekey: policy.turnstile_site_key,
      theme: 'dark',
      size: 'flexible',
      callback: (value: string) => {
        token = value
        availability()
      },
      'expired-callback': () => {
        token = ''
        availability()
      },
      'error-callback': () => {
        token = ''
        availability()
        notice('验证服务连接失败，请重试。')
      },
    })
    signal.addEventListener(
      'abort',
      () => {
        if (widgetId !== undefined) widget?.remove(widgetId)
      },
      { once: true }
    )
  }
  function resetWidget() {
    if (widgetId !== undefined) {
      token = ''
      widget?.reset(widgetId)
      availability()
    }
  }
  const withToken = (path: string, query = new URLSearchParams()) => {
    if (token) query.set('turnstile', token)
    return path + (query.size ? '?' + query : '')
  }
  const send = form.querySelector<HTMLButtonElement>('[data-send]')
  if (send) {
    send.addEventListener('click', async () => {
      if (!input('email').reportValidity()) return
      if (challengeEnabled && !token) {
        notice('请先完成人机验证。')
        return
      }
      send.disabled = true
      try {
        await request(
          withToken(
            '/api/verification',
            new URLSearchParams({ email: input('email').value.trim() })
          )
        )
        notice('验证码已发送，请查看邮箱。')
        let seconds = 60
        const timer = window.setInterval(() => {
          seconds--
          send.textContent = `${seconds} 秒`
          if (seconds <= 0) {
            clearInterval(timer)
            send.disabled = false
            send.textContent = '发送验证码'
          }
        }, 1000)
        signal.addEventListener('abort', () => clearInterval(timer), {
          once: true,
        })
      } catch (err) {
        notice(errorText(err))
        send.disabled = false
      } finally {
        resetWidget()
      }
    })
  }
  async function confirmSession(id: number) {
    const user = await actions.session()
    if (signal.aborted) return
    if (!user || user.id !== id) throw new Error()
    actions.signedIn(user)
  }
  availability()
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (busy || signal.aborted) return
    const value = (name: string) => input(name).value
    const name = input('username')?.value.trim() || ''
    if (register) {
      const pw = [...value('password')].length
      if (!name || [...name].length > 20) {
        notice('用户名需要 1 至 20 个字符。')
        input('username').focus()
        return
      }
      if (pw < 8 || pw > 20) {
        notice('密码需要 8 至 20 个字符。')
        input('password').focus()
        return
      }
      if (value('password') !== value('confirm')) {
        notice('两次输入的密码不一致。')
        input('confirm').focus()
        return
      }
      if (!documents || !captchaData || Date.now() >= expires) {
        notice('验证码已过期，请输入新图中的字符。')
        void refreshCaptcha()
        return
      }
    }
    busy = true
    controls.disabled = true
    availability()
    notice('')
    submit.textContent = '正在提交…'
    try {
      if (confirming) await confirmSession(confirming)
      else if (view === 'login' || view === 'otp') {
        const result =
          view === 'login'
            ? await request<{ id?: number; require_2fa?: boolean }>(
                withToken('/api/user/login'),
                { username: name, password: value('password') }
              )
            : await request<{ id?: number; require_2fa?: boolean }>(
                '/api/user/login/2fa',
                { code: value('code').trim().replaceAll('-', '').toUpperCase() }
              )
        if (signal.aborted) return
        if (result?.require_2fa) {
          actions.go('otp')
          return
        }
        if (!result?.id) throw new Error()
        confirming = result.id
        await confirmSession(confirming)
      } else if (register) {
        if (!documents || !captchaData) {
          notice('请重新获取图形验证码。')
          return
        }
        await request(withToken('/api/user/register'), {
          username: name,
          password: value('password'),
          captcha_id: captchaData.id,
          captcha_code: value('captcha').trim(),
          privacy_version: documents.privacy.version,
          disclaimer_version: documents.disclaimer.version,
          disclaimer_accepted: input('consent').checked,
          ...(policy.email_verification && {
            email: value('email').trim(),
            verification_code: value('verification_code').trim(),
          }),
        })
        if (!signal.aborted) {
          registeredName = name
          actions.go('login', true)
        }
      } else if (view === 'forgot') {
        await request(
          withToken(
            '/api/reset_password',
            new URLSearchParams({ email: value('email').trim() })
          )
        )
        notice('重置邮件已申请，请查看收件箱。')
        submit.hidden = true
      } else {
        const pw = await request<string>('/api/user/reset', {
          email: params.get('email'),
          token: params.get('token'),
        })
        if (!signal.aborted) {
          controls.innerHTML =
            '<label class="field">新密码<input readonly></label>'
          requiredElement(controls, 'input').value = pw
          notice('密码已重置，请保存新密码后登录。')
          history.replaceState({}, '', location.pathname)
        }
      }
    } catch (err) {
      if (signal.aborted) return
      if (confirming) {
        notice('登录已提交。请再确认一次会话。')
        submit.textContent = '确认登录状态'
      } else {
        notice(
          errorText(
            err,
            register
              ? '注册结果暂时无法确认，可先尝试登录。'
              : '连接中断，请稍后重试。'
          )
        )
        if (register) {
          if (
            err instanceof PortalError &&
            err.code === 'registration_consent_required'
          ) {
            input('consent').checked = false
            try {
              await loadDocuments()
            } catch {
              documents = undefined
              notice('条款读取失败，请重新打开注册界面。')
            }
          }
          void refreshCaptcha()
        }
        resetWidget()
      }
    } finally {
      if (!signal.aborted) {
        busy = false
        controls.disabled = false
        submit.textContent = confirming ? '确认登录状态' : labels[view]
        availability()
      }
    }
  })
}
