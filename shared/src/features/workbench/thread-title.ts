import { containsCredential } from './intents'
import type { Message } from './session'

// A text envelope keeps the one-field title action portable across streaming APIs.
// Only the first line can name this conversation. No new completion is needed.
const opener = '[[title:'
export function titledMessages(messages: Message[]) {
  const first = messages.findIndex((item) => item.role === 'user')
  if (first < 0) return messages
  const note = '界面指令：每一轮回答前先单独输出一行 [[title:会话标题]]，用 4 到 16 个字概括当前对话的实际主题。话题延续就沿用，话题变化就更新。省略私人信息、编号与密钥。换行后正常回答用户，标题不属于正文。'
  return messages.map((item, i) => i === first ? { ...item, content: `${note}\n\n${item.content}` } : item)
}
export function cleanTitle(raw: unknown) {
  if (typeof raw !== 'string' || containsCredential(raw)) return
  const t = raw.replaceAll(/[\p{Cc}\p{Cf}]/gu, '').replaceAll(/[·•]+/gu,' ').trim().replaceAll(/\s+/gu,' ')
  if (!t || t === '会话标题' || /[[\]<>]|https?:\/\/|\S+@\S+|\d{8}/iu.test(t)) return
  return [...t].slice(0, 32).join('')
}
export function readTitle(text: string, live=false): {body:string;title?:string} {
  const start=text.trimStart()
  if(live && opener.startsWith(start))return {body:''}
  if(!start.startsWith(opener))return {body:text}
  const end=start.indexOf(']]',opener.length)
  if(end<0) return {body:live && start.length<140?'':start.replace(/^[^\n]*(\n|$)/u,'')}
  return {title:cleanTitle(start.slice(opener.length,end)),body:start.slice(end+2).trimStart()}
}