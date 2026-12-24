'use strict'
const https=require('node:https')
const dns=require('node:dns').promises
const {BlockList,isIPv4}=require('node:net')
const blocked=new BlockList()
for(const [host,bits] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3],
])blocked.addSubnet(host,bits)
function routable(address){return isIPv4(address)&&!blocked.check(address)}
function allowed(raw){
  if(typeof raw!=='string'||raw.length>2048||!/^https:\/\//i.test(raw)||/[\s\\\u0000-\u001f]/.test(raw))return
  try{
    const u=new URL(raw)
    if(u.protocol!=='https:'||u.port||u.username||u.password||
      !/^(?:[a-z0-9-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(u.hostname)||
      /\.(?:localhost|internal|lan|home|local|localdomain|intranet|corp|onion|arpa)$/i.test(u.hostname)||
      /[\\\r\n]|(?:token|password|signature|session|auth|key|code|secret|credential|sig|jwt|ticket|bearer)=|\/(?:oauth|login|reset-password|invite)\b|sk-[\w-]{14,}|[a-f0-9]{32}/i.test(decodeURIComponent(u.href)))return
    u.hash=''
    return u
  }catch{}
}
function plain(raw,html){
  if(html){
    // Scan monotonically, even if a page has an unterminated script or comment.
    const text=[],lower=raw.replace(/[A-Z]/g,c=>c.toLowerCase())
    for(let i=0;i<raw.length;){
      const start=raw.indexOf('<',i)
      if(start===-1){text.push(raw.slice(i));break}
      if(start>i)text.push(raw.slice(i,start))
      if(raw.startsWith('<!--',start)){
        const end=raw.indexOf('-->',start+4)
        if(end===-1)break
        i=end+3
        continue
      }
      const close=raw.indexOf('>',start+1)
      if(close===-1)break
      i=close+1
      const tag=/^<(script|style|noscript|svg|template|head|nav|footer)\b/.exec(lower.slice(start,start+16))
      if(!tag||raw[close-1]==='/')continue
      const end=lower.indexOf('</'+tag[1]+'>',i)
      if(end===-1)break
      i=end+tag[1].length+3
    }
    raw=text.join(' ')
      .replace(/&(nbsp|amp|lt|gt|quot|#39);/g,(_,key)=>({nbsp:' ',amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[key]))
      .replace(/&#x([0-9a-f]{1,6});/gi,(_,hex)=>{const cp=parseInt(hex,16);return cp>=32&&cp<=0x10ffff?String.fromCodePoint(cp):''})
      .replace(/&#(\d{1,7});/g,(_,dec)=>{const cp=Number(dec);return cp>=32&&cp<=0x10ffff?String.fromCodePoint(cp):''})
  }
  return raw.replace(/\s+/g,' ').trim().slice(0,8000)
}
async function resolveHost(hostname,signal){
  signal.throwIfAborted()
  let abort
  const cancelled=new Promise((_,reject)=>{
    abort=()=>reject(signal.reason)
    signal.addEventListener('abort',abort,{once:true})
  })
  try{return await Promise.race([dns.lookup(hostname,{family:4,all:true}),cancelled])}
  finally{signal.removeEventListener('abort',abort)}
}
// Isolated HTTPS GET. No browser session, cookies, subresources or automatic redirects.
// Resolve once per hop, dial the verified IPv4 address and verify TLS for the original host.
async function readPage(input,stop){
  let url=allowed(input)
  if(!url)return ''
  const signal=AbortSignal.any([stop,AbortSignal.timeout(15000)])
  for(let redirects=0;redirects<=2;redirects++){
    signal.throwIfAborted()
    const addresses=await resolveHost(url.hostname,signal)
    if(!addresses.length||addresses.some(a=>!routable(a.address)))return ''
    signal.throwIfAborted()
    let res, lastErr
    for(const entry of addresses.slice(0,3)){
      signal.throwIfAborted()
      try{
        res=await new Promise((resolve,reject)=>{
          https.get(url,{signal,agent:false,family:4,lookup:(_,options,cb)=>options?.all?cb(null,[{address:entry.address,family:4}]):cb(null,entry.address,4),
            headers:{Accept:'text/html, text/plain, text/markdown','Accept-Encoding':'identity','User-Agent':'Aieyra-with/Agent'}},
            resolve).once('error',reject)
        })
        break
      }catch(err){lastErr=err}
    }
    if(!res)throw lastErr||Error('unreachable')
    try{
      if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){
        const next=allowed(new URL(res.headers.location,url).href)
        if(!next||next.origin!==url.origin)return ''
        url=next
        continue
      }
      const mime=(res.headers['content-type']||'').split(';')[0].trim().toLowerCase()
      if(res.statusCode!==200||!['text/html','text/plain','text/markdown'].includes(mime)||
        Number(res.headers['content-length'])>2_097_152)return ''
      const chunks=[]
      let size=0
      for await(const chunk of res){
        if((size+=chunk.length)>2_097_152)return ''
        chunks.push(chunk)
      }
      signal.throwIfAborted()
      return plain(Buffer.concat(chunks).toString('utf8'),mime==='text/html')
    }finally{res.destroy()}
  }
  return ''
}
module.exports={readPage,routable,allowed,plain}
