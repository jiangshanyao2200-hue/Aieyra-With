import { ShieldCheck } from 'lucide-react'
import { AccountPanel } from './account'
import type { Preferences } from './companion'
import { Viewer } from './controls'
import type { Period } from './intents'
import { local as installed } from './local'
import { ContextPanel, Dialog } from './panels'
import { PersonaPanel } from './persona-panel'
import { Picker } from './picker'
import type { ProviderPoolState } from './provider'
import { ProviderPanel } from './provider-panel'
import type { Panel } from './run-flow'
import type { Model, Settings, Thread } from './session'

export function WorkbenchDialogs(props: {
  user: number
  panel?: Panel
  preview: string
  closePreview: () => void
  consent?: { hosts: string; send: () => void; planning?: boolean }
  clearConsent: () => void
  withPicture: boolean
  focusGroup: boolean
  catalogError: string
  settings: Settings
  chat?: Model
  image?: Model
  directChoice?: Model
  chats: Model[]
  images: Model[]
  guided?: 'vision' | 'edit'
  loading: boolean
  busy: boolean
  persistent: boolean
  period: Period
  prefs: Preferences
  pool: ProviderPoolState
  thread: Thread
  deleteTitle?: string
  count: number
  compactable: boolean
  close: () => void
  change: (patch: Partial<Settings>) => void
  refreshModels: () => void
  fail: (msg: string) => void
  savePrefs: (next: Preferences) => Promise<boolean>
  onPoolChange: (next: ProviderPoolState) => void
  onPoolFinish: (focusGroup?: string, kind?: 'chat' | 'image') => void
  onOpenProviders: () => void
  onCompact: () => void
  onUndoSummary: () => void
  onDeleteThread: () => void
}) {
  const {
    user, panel, preview, closePreview, consent, clearConsent, withPicture, focusGroup,
    catalogError, settings, chat, image, directChoice, chats, images, guided, loading,
    busy, persistent, period, prefs, pool, thread, deleteTitle, count, compactable,
    close, change, refreshModels, fail, savePrefs, onPoolChange, onPoolFinish, onOpenProviders, onCompact, onUndoSummary, onDeleteThread,
  } = props
  return (
    <>
      {(panel === 'chat' || panel === 'image') && (
        <Picker
          kind={panel}
          withPicture={withPicture}
          focusGroup={focusGroup}
          failure={catalogError}
          favorites={settings.favorites ?? []}
          favorite={(favorites) => change({ favorites })}
          selected={directChoice ?? (panel === 'image' ? image : chat)}
          settings={settings}
          models={
            {
              chat: guided === 'vision' ? chats.filter((m) => m.capabilities?.vision) : chats,
              image: guided === 'edit' ? images.filter((m) => m.capabilities?.edit) : images,
            }[panel]
          }
          loading={loading}
          refresh={refreshModels}
          close={close}
          onManageProviders={onOpenProviders}
          apply={({ settings: patch }) => {
            change(patch)
            close()
            fail('')
          }}
        />
      )}
      {preview && <Viewer picture={preview} close={closePreview} />}
      {(panel === 'usage' || panel === 'private') && (
        <AccountPanel user={user} model={chat?.external ? undefined : chat} period={period} mode={panel} close={close} />
      )}
      {consent && (
        <Dialog title="发送至自定义服务" close={clearConsent}>
          <h3>{consent.hosts}</h3>
          <p>这次会把所需的上下文、角色偏好、共同记忆和附件发给你选择的服务。</p>
          {consent.planning && (
            <p>
              生成的提示词和参考图还会发送给 {image?.group} 的 {image?.name}。
            </p>
          )}
          <div className="sheet-foot">
            <button type="button" className="plain" onClick={clearConsent}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                clearConsent()
                consent.send()
              }}
            >
              确认发送
            </button>
          </div>
        </Dialog>
      )}
      {(panel === 'companion' || panel === 'memories') && (
        <PersonaPanel startOnMemory={panel === 'memories'} initial={prefs} close={close} save={savePrefs} />
      )}
      {panel === 'provider' && (
        <ProviderPanel
          user={user}
          pool={pool}
          close={close}
          onPoolChange={onPoolChange}
          onFinish={onPoolFinish}
        />
      )}
      {panel === 'storage' && (
        <Dialog title="隐私" close={close}>
          <div className="privacy-mark">
            <ShieldCheck />
          </div>
          <p className="private-line">
            {persistent ? (
              <>
                <strong>聊天记录只存本机</strong>
                <span>平台不保存聊天正文</span>
                <span>发送时会把必要内容交给所选模型</span>
              </>
            ) : (
              <>
                本机存储不可用
                <br />
                请在关闭前保存对话
              </>
            )}
          </p>
          {installed && (
            <button className="plain with-leave" type="button" disabled={busy} onClick={() => void installed?.signOut()}>
              退出登录
            </button>
          )}
          <button type="button" className="primary" onClick={close}>
            知道了
          </button>
        </Dialog>
      )}
      {panel === 'context' && (
        <ContextPanel
          settings={settings}
          count={count}
          change={change}
          thread={thread}
          close={close}
          working={busy}
          canCompact={compactable && !!chat && !loading}
          compact={onCompact}
          undo={onUndoSummary}
        />
      )}
      {panel === 'delete' && (
        <Dialog title="删除这段对话？" close={close}>
          <p>
            将从这台设备移除「{deleteTitle || thread.title}
            」和其中的图片。此操作无法撤销。
          </p>
          <div className="sheet-foot">
            <button type="button" className="plain" onClick={close}>
              取消
            </button>
            <button type="button" className="primary danger" onClick={onDeleteThread}>
              确认删除
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
