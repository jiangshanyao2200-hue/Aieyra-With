import {
  Camera,
  Check,
  Heart,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react'
import { useRef, useState } from 'react'

import { Face } from './answer'
import {
  MEMORY_LIMIT,
  detail,
  eyra,
  type Persona,
  type Preferences,
} from './companion'
import { Dialog } from './dialog'
import { containsCredential } from './intents'
import { sensitive } from './snippet'

export function PersonaPanel({
  initial,
  startOnMemory = false,
  close,
  save,
}: {
  startOnMemory?: boolean
  initial: Preferences
  close: () => void
  save: (p: Preferences) => Promise<boolean>
}) {
  const source = useRef(initial)
  const [draft, set] = useState(initial)
  const [tab, show] = useState(startOnMemory)
  const [confirm, ask] = useState('')
  const [busy, working] = useState(false)
  const [problem, fail] = useState('')
  const pick = useRef<HTMLInputElement>(null)
  const [slots] = useState(() =>
    Array.from({ length: MEMORY_LIMIT }, () => crypto.randomUUID())
  )
  const [search, filter] = useState('')
  const meta = draft.notes.map((_, i) => detail(draft.detail?.[i]))
  const role = draft.roles[draft.active]
  const patch = (fields: Partial<Preferences>) => {
    set({ ...draft, ...fields })
    fail('')
    ask('')
  }
  const update = (fields: Partial<Persona>) =>
    patch({
      roles: draft.roles.map((r, i) =>
        i === draft.active ? { ...r, ...fields } : r
      ),
    })
  async function portrait(file?: File) {
    if (!file || busy) return
    working(true)
    try {
      if (
        file.size > 8 * 1024 * 1024 ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
      ) {
        throw new Error()
      }
      const img = await createImageBitmap(file)
      try {
        if (img.width * img.height > 24000000) throw new Error()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 256
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error()
        ctx.fillStyle = '#312c46'
        ctx.fillRect(0, 0, 256, 256)
        const side = Math.min(img.width, img.height)
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(
          img,
          (img.width - side) / 2,
          (img.height - side) / 2,
          side,
          side,
          0,
          0,
          256,
          256
        )
        const avatar = canvas.toDataURL('image/jpeg', 0.88)
        if (avatar.length > 99000) throw new Error()
        update({ avatar })
      } finally {
        img.close()
      }
    } catch {
      fail('换一张小于 8 MB 的 PNG、JPEG 或 WebP 吧。')
    } finally {
      working(false)
    }
  }
  async function submit() {
    if (busy) return
    if (source.current !== initial) {
      return fail('另一页面刚更新了设置，请关闭后重新打开。')
    }
    if (
      draft.roles.some(
        (r) => !r.name.trim() || containsCredential(`${r.name} ${r.prompt}`)
      )
    ) {
      return fail('检查角色名字和设定吧，不要填写密码或密钥。')
    }
    if (draft.notes.some((n) => sensitive(n))) {
      return fail('请移除记忆里的敏感信息。')
    }
    const trimmed = draft.notes.map((n) => n.trim())
    const notes = [...new Set(trimmed.filter(Boolean))]
    const metadata = notes.map((n) => meta[trimmed.indexOf(n)])
    const changed = initial.notes.some((n) => !notes.includes(n))
    working(true)
    if (
      await save({
        ...draft,
        roles: draft.roles.map((r) => ({
          ...r,
          name: r.name.trim(),
          prompt: r.prompt.trim(),
        })),
        notes,
        detail: metadata,
        since: changed ? Date.now() : draft.since,
      })
    ) {
      close()
    } else {
      working(false)
      fail('没有保存成功，请检查本机空间或重新打开设置。')
    }
  }
  return (
    <Dialog title='角色与记忆' close={close}>
      <div className='persona-panel'>
        <div className='role-tabs'>
          <button
            type='button'
            aria-pressed={!tab}
            onClick={() => {
              show(false)
              ask('')
            }}
          >
            <Sparkles />
            角色
          </button>
          <button
            type='button'
            aria-pressed={tab}
            onClick={() => {
              show(true)
              ask('')
            }}
          >
            <Heart />
            共同记忆
          </button>
        </div>
        {!tab ? (
          <section key={draft.active}>
            <div className='role-list'>
              {draft.roles.map((r, i) => (
                <button
                  type='button'
                  disabled={busy}
                  aria-pressed={draft.active === i}
                  key={slots[i]}
                  onClick={() => patch({ active: i })}
                >
                  {r.name || '未命名'}
                </button>
              ))}
            </div>
            <div className='role-card'>
              <button
                type='button'
                aria-label='更换头像'
                disabled={busy}
                onClick={() => pick.current?.click()}
              >
                <Face person={role.avatar ? role : undefined} />
                <i>
                  <Camera />
                </i>
              </button>
              <input
                type='file'
                ref={pick}
                hidden
                accept='image/png,image/jpeg,image/webp'
                onChange={(e) => {
                  void portrait(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <label>
                角色名字
                <input
                  aria-label='角色名字'
                  maxLength={24}
                  value={role.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
              </label>
              {role.avatar && (
                <button
                  type='button'
                  aria-label='恢复默认头像'
                  onClick={() => update({ avatar: '' })}
                >
                  <RotateCcw />
                </button>
              )}
            </div>
            <label className='character'>
              相处方式 <small>{role.prompt.length} / 1200</small>
              <textarea
                aria-label='角色提示词'
                value={role.prompt}
                maxLength={1200}
                placeholder='比如，叫我小陈。平时可以互相吐槽，我说累了就先听我讲。'
                onChange={(e) => update({ prompt: e.target.value })}
              />
            </label>
            <p>留空沿用 Eyra 的语气。保存后，新回复都用这个角色。</p>
            <div className='role-edit'>
              <button
                type='button'
                onClick={() =>
                  confirm === 'reset' ? update(eyra()) : ask('reset')
                }
              >
                <RotateCcw />
                {confirm === 'reset' ? '确认恢复默认' : '恢复默认'}
              </button>
              {draft.active > 0 && (
                <button
                  type='button'
                  onClick={() =>
                    confirm === 'remove'
                      ? patch({
                          roles: draft.roles.filter(
                            (_, i) => i !== draft.active
                          ),
                          active: 0,
                        })
                      : ask('remove')
                  }
                >
                  {confirm === 'remove' ? '确认删除角色' : '删除角色'}
                </button>
              )}
            </div>
          </section>
        ) : (
          <section>
            <label className='mem-switch'>
              跨会话记忆
              <input
                type='checkbox'
                checked={draft.memory}
                onChange={(e) => patch({ memory: e.target.checked })}
              />
            </label>
            <p>
              说“记住，我喜欢短回答”。仅保存在此账号本机，长期保留。置顶和相关条目会随消息发送，暂停后不再注入。说「临时对话」可跳过本轮记忆。
            </p>
            <label className='mem-switch'>
              参考其他对话
              <input
                type='checkbox'
                checked={draft.recall && draft.memory}
                disabled={!draft.memory}
                onChange={(e) =>
                  patch({ recall: e.target.checked, since: Date.now() })
                }
              />
            </label>
            <p>
              仅从开启后产生的普通问答中选取，单次最多引用两段。文件、项目、临时对话和外部模型记录不参与。
            </p>
            <div className='role-edit'>
              <b>
                记下的事　{draft.notes.length} / {MEMORY_LIMIT}
              </b>
              <button
                type='button'
                disabled={draft.notes.length >= MEMORY_LIMIT}
                onClick={() => {
                  filter('')
                  patch({
                    notes: ['', ...draft.notes],
                    detail: [
                      detail({ at: Date.now(), origin: '手动' }),
                      ...meta,
                    ],
                  })
                }}
              >
                <Plus />
                添加记忆
              </button>
            </div>
            <input
              className='mem-filter'
              type='search'
              aria-label='搜索记忆'
              placeholder='搜索记忆内容'
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            {search &&
              !draft.notes.some((n) =>
                n.toLowerCase().includes(search.toLowerCase())
              ) && <p>没有找到这条记忆</p>}
            <div className='mem-list'>
              {draft.notes.map(
                (note, i) =>
                  note.toLowerCase().includes(search.toLowerCase()) && (
                    <div className='mem-row' key={slots[i]}>
                      <div className='mem-tools'>
                        <small>
                          {meta[i].origin}{' '}
                          {meta[i].at
                            ? new Date(meta[i].at).toLocaleDateString()
                            : ''}
                        </small>
                        <button
                          type='button'
                          aria-pressed={meta[i].pinned}
                          onClick={() =>
                            patch({
                              detail: meta.map((m, j) =>
                                j === i ? { ...m, pinned: !m.pinned } : m
                              ),
                            })
                          }
                        >
                          {meta[i].pinned ? '已置顶' : '置顶'}
                        </button>
                        <button
                          type='button'
                          aria-pressed={meta[i].muted}
                          onClick={() =>
                            patch({
                              detail: meta.map((m, j) =>
                                j === i ? { ...m, muted: !m.muted } : m
                              ),
                            })
                          }
                        >
                          {meta[i].muted ? '已暂停' : '暂停'}
                        </button>
                      </div>
                      <textarea
                        aria-label={`记忆 ${i + 1}`}
                        maxLength={200}
                        rows={2}
                        value={note}
                        onChange={(e) =>
                          patch({
                            detail: meta.map((m, j) =>
                              j === i
                                ? {
                                    ...m,
                                    at: Date.now(),
                                    origin: '手动' as const,
                                  }
                                : m
                            ),
                            notes: draft.notes.map((n, j) =>
                              i === j ? e.target.value : n
                            ),
                          })
                        }
                      />
                      <button
                        type='button'
                        aria-label={`移除记忆 ${i + 1}`}
                        onClick={() =>
                          patch({
                            detail: meta.filter((_, j) => i !== j),
                            notes: draft.notes.filter((_, j) => i !== j),
                            since: Date.now(),
                          })
                        }
                      >
                        <X />
                      </button>
                    </div>
                  )
              )}
            </div>
            <button
              className='reset-memory'
              type='button'
              onClick={() =>
                confirm === 'forget'
                  ? patch({ notes: [], detail: [], since: Date.now() })
                  : ask('forget')
              }
            >
              {confirm === 'forget'
                ? '确认清空共同记忆，保留聊天原文'
                : '清空共同记忆'}
            </button>
          </section>
        )}
        {problem && <div role='alert'>{problem}</div>}
        <footer>
          <button type='button' onClick={close}>
            取消
          </button>
          <button type='button' disabled={busy} onClick={submit}>
            <Check />
            保存
          </button>
        </footer>
      </div>
    </Dialog>
  )
}
