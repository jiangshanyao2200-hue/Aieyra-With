import {containsCredential} from './intents'

export type WebRequest = {kind:'search';query:string}|{kind:'fetch';url:string}
export type WebHit = {url:string;title?:string;snippet:string}

// Never forward a login link, a local address or a URL containing a credential.
export function pageUrl(raw:unknown):string|undefined {
    // oxlint-disable-next-line no-control-regex -- Reject unsafe control characters in untrusted input.
  if(typeof raw!=='string'||raw.length>2048||!/^https:\/\//i.test(raw)||/[\s\\\u0000-\u001f]/.test(raw))return
  try{
    const u=new URL(raw)
    if(u.protocol!=='https:'||u.port||u.username||u.password||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i.test(u.hostname)||
      /\.(?:localhost|internal|lan|home|local|localdomain|intranet|corp|onion|arpa)$/i.test(u.hostname))return
    const decoded=decodeURIComponent(u.href)
    if(containsCredential(decoded)||/[\\\r\n]|(?:token|password|signature|session|auth|key|code|secret|credential|sig|jwt|ticket|bearer)=|\/(?:oauth|login|reset-password|invite)\b/i.test(decoded))return
    u.hash=''
    return u.href
  }catch{return}
}
export function linkInputs(text:string){
  return (text.match(/https?:\/\/[^\s<>"'，。！？；、（）【】「」]+/gi)??[]).map(s=>s.replaceAll(/[),.?!;:\]]+$/g,''))
}
export function requestPages(text:string):string[]{
  const links=linkInputs(text)
  if(!links.length||links.length>4)return []
  const instruction=links.reduce((s,link)=>s.replace(link,' '),text)
  if(/(?:不要|不用|无需|禁止|别|不能|不许|勿|避免)\s*(?:打开|读取|阅读|访问|查看|点开)|(?:do not|don't|never)\s+(?:open|read|visit|fetch)/iu.test(instruction))return []
  if(!/(?:查阅|读取|阅读|打开|访问|看下|看一下|看看|浏览|总结|概括|提取|核实|核对|对比|分析|查一下|网页|页面|这个链接|read[_ ]url|read_url_content|\b(?:read|open|fetch|browse|summari[sz]e|review|compare)\b)/iu.test(instruction))return []
  const pages=links.map(pageUrl)
  return pages.every((s):s is string=>!!s)?[...new Set(pages)]:[]
}

// Dedicated DeepSeek tools accept exactly one public query or URL. Never forward
// the original question, previous turns, local context or model-selected paths.
export function deepseekWeb(base:string,op:WebRequest) {
  if(base!=='https://api.deepseek.com'&&base!=='https://api.deepseek.com/v1')throw new Error('当前服务没有网页工具。')
  const path=`${base.endsWith('/v1')?'':'/v1'}/tools/`
  if(op.kind==='search' && typeof op.query==='string' && op.query.trim() && op.query.length<=260 &&
    !containsCredential(op.query)&&!/(?:[\r\n]|:\/\/|[a-z]:\\|\S+@\S+|\d{11})/i.test(op.query))
    {return {path:path+'search',body:{query:op.query.trim(),count:6,need_content:false}}}
  if(op.kind==='fetch'){
    const url=pageUrl(op.url)
    if(url)return {path:`${path}fetch`,body:{url}}
  }
  throw new Error('请使用简短的公开检索词或公开 HTTPS 网址。')
}
function clean(s:unknown,max:number){
  if(typeof s!=='string')return ''
  const value=s.trim().slice(0,max)
  return containsCredential(value)?'':value
}
export function deepseekHits(op:WebRequest,data:unknown):WebHit[]{
  if(!data||typeof data!=='object')return []
  const body=data as Record<string,unknown>
  if(op.kind==='fetch'){
    const url=pageUrl(op.url),snippet=clean(body.content,8000)
    return url&&snippet?[{url,title:clean(body.title,180),snippet}]:[]
  }
  const urls=new Set<string>(),hits:WebHit[]=[]
  if(Array.isArray(body.results)){for(const row of body.results.slice(0,10)){
    const url=pageUrl(row?.url)
    const snippet=clean(row?.summary,900)||clean(row?.snippet,560)
    if(!url||!snippet||urls.has(url))continue
    urls.add(url)
    hits.push({url,title:clean(row.title,180),snippet})
    if(hits.length>=6)break
  }}
  return hits
}
