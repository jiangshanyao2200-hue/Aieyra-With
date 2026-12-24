'use strict'
// Only the signed-in desktop frame can dispatch actions for the current project.
const fs = require('node:fs/promises')
const path = require('node:path')
const {randomUUID,createHash} = require('node:crypto')
const {spawn} = require('node:child_process')
const os = require('node:os')
const {bytes,validPart,localPart,sensitive,diffSummary,applyEdits,parseCheckCommand}=require('./project-policy.cjs')
const fingerprint = b => createHash('sha256').update(b).digest('hex')
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const seenKey = name => process.platform === 'win32' ? name.toLowerCase() : name
function scrubPath(text, target, replacement) {
  if (!target) return text
  if (process.platform !== 'win32') return text.replaceAll(target, replacement)
  return text.replace(new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), () => replacement)
}
function ensure(ok, message='路径不可用，请检查文件名、链接或敏感文件限制'){if(!ok)throw new Error(message)}
// Bind edit receipts to an absolute location, including when a file is read
// by its absolute path and then edited relative to the current directory.
const fileKey=(root,name)=>seenKey(path.resolve(root,name))
function address(ctx,raw){
  // The Windows Desktop may be redirected to another drive or to OneDrive.
  // Resolve only an explicit alias. Never enumerate it when attaching a home.
  if(ctx.desktop && typeof raw==='string' && /^~[\\/]Desktop(?:[\\/]|$)/i.test(raw)){
    const name=raw.slice(9).replace(/^[\\/]/,'').replaceAll('\\','/')
    return {root:ctx.desktop(),name,external:true,alias:'~/Desktop/'}
  }
  if(!ctx.local)return {root:ctx.root,name:raw,external:false}
  ensure(typeof raw==='string'&&raw.length<1024&&!raw.includes('\0'))
  const win=process.platform==='win32'
  let value=win?raw.replaceAll('\\','/'):raw
  ensure(!value.startsWith('//')&&!(win&&/^[a-z]:(?!\/)/i.test(value)),'请使用本机路径或带盘符的绝对路径')
  if(value==='~'||value.startsWith('~/'))value=path.join(ctx.home,value.slice(1))
  const full=path.resolve(ctx.root,value)
  const rel=path.relative(ctx.root,full)
  const external=path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)
  const root=external?path.parse(full).root:ctx.root
  const name=path.relative(root,full).split(path.sep).join('/')
  return {root,name,external}
}
function parts(name) {
  ensure(typeof name==='string' && name.length<420)
  if(!name || name==='.')return []
  const list=name.split('/')
  ensure(list.every(localPart) && list.length<=64)
  return list
}
async function exists(p) {
  try{return await fs.lstat(p)}catch(e){if(e.code!=='ENOENT')throw e}
}
async function resolve(root,name,creating=false,parents=false) {
  ensure(samePath(await fs.realpath(root), root))
  const list=parts(name)
  let file=root
  for(const [i,part] of list.entries()){
    file=path.join(file,part)
    const last=i===list.length-1
    let stat=await exists(file)
    if(!stat && creating){
      if(last || !parents)return file
      await fs.mkdir(file)
      stat=await fs.lstat(file)
    }
    ensure(stat, '文件或目录不存在')
    ensure(!stat.isSymbolicLink() && (stat.isDirectory()||last&&stat.isFile()&&stat.nlink===1))
    ensure(samePath(await fs.realpath(file), file))
  }
  return file
}
async function read(root,name,signal,needHash=true) {
  const file=await resolve(root,name)
  const stat=await fs.stat(file)
  ensure(stat.isFile()&&stat.size<=bytes,'仅支持 1 MB 以内的文本文件')
  const data=await fs.readFile(file,{signal})
  signal?.throwIfAborted()
  const payload=data.length>=3&&data[0]===0xef&&data[1]===0xbb&&data[2]===0xbf?data.subarray(3):data
  const text=payload.toString('utf8')
  ensure(!text.includes('\0')&&Buffer.from(text).equals(payload)&&!sensitive.test(text),'跳过二进制文件或含敏感值的文件')
  return {file,text,hash:needHash?fingerprint(data):'',mode:stat.mode}
}
// Image data takes a separate path from text, logs and editable file snapshots.
async function viewImage(root,name,signal) {
  const file=await resolve(root,name)
  const ext=path.extname(file).toLowerCase()
  const mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif'}[ext]
  ensure(mime,'仅支持项目中的 PNG、JPEG、GIF 和 WebP 图片')
  const handle=await fs.open(file,'r')
  try{
    const stat=await handle.stat()
    ensure(stat.isFile()&&stat.nlink===1&&stat.size>12&&stat.size<=10*1024*1024,'图片须小于 10 MB 且不是链接')
    const data=Buffer.alloc(stat.size)
    let offset=0
    while(offset<data.length){
      signal.throwIfAborted()
      const {bytesRead}=await handle.read(data,offset,Math.min(data.length-offset,128*1024),offset)
      ensure(bytesRead>0,'图片读取中断')
      offset+=bytesRead
    }
    const valid=mime==='image/png'?data.subarray(0,8).toString('hex')==='89504e470d0a1a0a':
      mime==='image/gif'?['GIF87a','GIF89a'].includes(data.toString('latin1',0,6)):
      mime==='image/jpeg'?data[0]===255&&data[1]===216&&data[2]===255:
      data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'
    ensure(valid,'图片内容与文件类型不符')
    const current=await fs.stat(await resolve(root,name))
    ensure(current.dev===stat.dev&&current.ino===stat.ino&&current.mtimeMs===stat.mtimeMs&&current.size===stat.size,'图片已变化，请重新查看')
    signal.throwIfAborted()
    return {image:data.buffer,mime}
  }finally{await handle.close()}
}
const ignoredSearchDirs=new Set(['node_modules','.git','dist','build','artifacts','.next','target','__pycache__','.venv','vendor'])
function globMatch(pattern,name){
  if(!pattern)return true
  const p=pattern.slice(0,120).toLowerCase(), s=String(name||'').toLowerCase()
  let pi=0, si=0, star=-1, match=0
  while(si<s.length){
    if(pi<p.length && (p[pi]==='?' || p[pi]===s[si])){pi++;si++}
    else if(pi<p.length && p[pi]==='*'){star=pi++;match=si}
    else if(star!==-1){pi=star+1;si=++match}
    else return false
  }
  while(pi<p.length && p[pi]==='*')pi++
  return pi===p.length
}
function safeRegex(source){
  if(typeof source!=='string'||!source||source.length>160)throw new Error('正则表达式无效或过长')
  // Reject nested quantifiers / catastrophic backtracking patterns before compiling.
  if(/\([^)]*(?:[+*]|\{\d+,?\d*\})[^)]*\)(?:[+*]|\{\d+,?\d*\})/.test(source)||/(?:[+*]|\{\d+,?\d*\})\s*(?:[+*]|\{\d+,?\d*\})/.test(source)){
    throw new Error('正则表达式存在复杂度风险，请改用更简单的表达式')
  }
  try{return new RegExp(source,'i')}
  catch{throw new Error('正则表达式无效')}
}
async function browse(root,name,signal,query,opts={}) {
  const items=[],queue=[name==='.'?'':name]
  let checked=0,size=0
  const maxChecked=query?1600:450
  const glob=typeof opts.glob==='string'?opts.glob.trim():''
  let matcher=null
  if(query&&opts.regex){
    matcher=safeRegex(opts.rawQuery||query)
  }
  const deadline=Date.now()+4000
  while(queue.length){
    signal.throwIfAborted()
    if(query&&Date.now()>deadline)return {items,partial:true}
    const current=queue.shift()
    const folder=await resolve(root,current)
    const entries=await fs.opendir(folder)
    for await(const e of entries){
      signal.throwIfAborted()
      if(checked>=maxChecked||size>7000||items.length>=120||(query&&Date.now()>deadline))return {items,partial:true}
      if(e.isSymbolicLink()||!(query?validPart:localPart)(e.name))continue
      if(query&&e.isDirectory()&&ignoredSearchDirs.has(e.name))continue
      const key=current?current+'/'+e.name:e.name
      if(key.length>=420||key.split('/').length>64)continue
      checked++
      if(!query){
        if(!glob||e.isDirectory()||globMatch(glob,e.name)){
          items.push(key+(e.isDirectory()?'/':''));size+=key.length
        }
      }else if(e.isDirectory())queue.push(key)
      else if(e.isFile()){
        if(glob&&!globMatch(glob,e.name)&&!globMatch(glob,key))continue
        try{
          const {text}=await read(root,key,signal,false)
          const lines=text.split('\n')
          let hits=0
          for(let idx=0;idx<lines.length&&hits<4;idx++){
            const lineText=lines[idx]
            const probe=lineText.length>4096?lineText.slice(0,4096):lineText
            const matched=matcher?matcher.test(probe):lineText.toLowerCase().includes(query)
            if(matched){
              const row=key+'#'+(idx+1)+' '+lineText.trim().slice(0,180)
              size+=row.length;items.push(row);hits++
              if(size>7000||items.length>=120)break
            }
          }
          if(!hits&&(matcher?matcher.test(key):key.toLowerCase().includes(query))){
            size+=key.length;items.push(key)
          }
        }catch{signal.throwIfAborted()}
      }
    }
  }
  signal.throwIfAborted()
  return {items,partial:false}
}
async function program(tool){
  const win=process.platform==='win32'
  for(const d of (process.env.PATH||'').split(path.delimiter)){
    if(!path.isAbsolute(d))continue
    const file=path.join(d,tool==='npm'?(win?'node_modules/npm/bin/npm-cli.js':'npm'):tool+(win?'.exe':''))
    if((await exists(file))?.isFile() || (await exists(file))?.isSymbolicLink())return file
  }
  throw new Error('电脑上没有找到 '+tool)
}
function formatStreamOutput(head,tail,totalChars,headMax,tailMax,root){
  const output=totalChars<=headMax+tailMax
    ? (totalChars<=tailMax?tail:head+tail.slice(Math.max(0,tail.length-(totalChars-head.length))))
    : `${head}\n…（已省略中间 ${totalChars-head.length-tail.length} 字符，完整保留首错与末尾汇总）…\n${tail}`
  return sensitive.test(output)?'输出含敏感值，已隐藏':scrubPath(scrubPath(output,root,'.'),os.homedir(),'~')
}
async function run(root,cmd,signal,terminal=false,onProgress) {
  let exe,args
  if(terminal){
    ensure(typeof cmd==='string' && cmd.trim() && cmd.length<=6000 && !cmd.includes('\0') && !sensitive.test(cmd),'终端命令无效或含敏感内容')
    if(process.platform==='win32'){
      exe=await program('pwsh').catch(()=>path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'))
      args=['-NoLogo','-NoProfile','-NonInteractive','-Command',
        "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Text.UTF8Encoding]::new($false);$ErrorActionPreference='Stop';$global:LASTEXITCODE=$null;\n"+cmd+"\nif($null -ne $LASTEXITCODE){exit $LASTEXITCODE}"]
    }else{exe='/bin/sh';args=['-c',cmd]}
  }else{
    const parsed=parseCheckCommand(cmd)
    ensure(parsed,'请选择支持的项目检查')
    const {tool,args:fields}=parsed
    exe=await program(tool==='npm'?'node':tool)
    args=[...fields]
    if(tool==='npm')args.unshift(await program('npm'))
  }
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_ALL|HOME|HOMEPATH|HOMEDRIVE|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|NUMBER_OF_PROCESSORS|GOPATH|GOROOT|NODE_ENV|VIRTUAL_ENV|CONDA_PREFIX|CARGO_HOME|RUSTUP_HOME|JAVA_HOME|NVM_HOME|NVM_SYMLINK|PNPM_HOME|BUN_INSTALL|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY|GIT_AUTHOR_NAME|GIT_AUTHOR_EMAIL|GIT_COMMITTER_NAME|GIT_COMMITTER_EMAIL)$/i.test(key)))
  env.CI='1';env.NO_COLOR='1';env.PYTHONUTF8='1';env.PYTHONIOENCODING='utf-8'
  signal.throwIfAborted()
  return new Promise((done,reject)=>{
    let head='',tail='',totalChars=0,stopped=false,flushTimer
    const headMax=2400,tailMax=4800
    const win=process.platform==='win32'
    const child=spawn(exe,args,{cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true,shell:false,env,detached:!win})
    const emitProgress=()=>{
      flushTimer=undefined
      if(!onProgress||signal.aborted||!totalChars)return
      onProgress(formatStreamOutput(head,tail,totalChars,headMax,tailMax,root))
    }
    const stop=()=>{
      if(!child.pid||stopped||child.exitCode!==null)return
      stopped=true
      if(win)spawn(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'}).on('error',()=>child.kill())
      else {try{process.kill(-child.pid,'SIGKILL')}catch{child.kill()}}
    }
    const timer=setTimeout(stop,90000)
    signal.addEventListener('abort',stop,{once:true})
    for(const s of [child.stdout,child.stderr]){
      s.setEncoding('utf8')
      s.on('data',data=>{
        totalChars+=data.length
        if(head.length<headMax)head+=data.slice(0,headMax-head.length)
        tail=(tail+data).slice(-tailMax)
        if(onProgress&&!flushTimer)flushTimer=setTimeout(emitProgress,120)
      })
    }
    child.once('error',()=>{clearTimeout(flushTimer);reject(new Error('未能启动项目检查'))})
    child.once('close',code=>{
      clearTimeout(timer);clearTimeout(flushTimer);signal.removeEventListener('abort',stop)
      done({code,stopped,output:formatStreamOutput(head,tail,totalChars,headMax,tailMax,root)})
    })
  })
}
function lineCount(text) {
  if (!text) return 0
  let count = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++
  return count
}
async function apply(state,input,confirm,signal){
  const {root,seen}=state,{path:name,action}=input
  ensure(parts(name).length)
  let next,prior,preview,diff
  if(action==='write'){
    const existing=await exists(await resolve(root,name,true))
    if(existing){
      ensure(input.overwrite===true,'文件已存在，先读取后使用 edit，或传 overwrite:true 覆盖')
      prior=await read(root,name,signal)
    }
    next=input.text
    preview=next
    if(prior)diff=diffSummary(prior.text,next)
  }else{
    prior=await read(root,name,signal)
    ensure(prior.hash===seen.get(fileKey(root,name)),'文件已变动或未经读取，请重新读取')
    const hunks=Array.isArray(input.edits)&&input.edits.length
      ? input.edits
      : (typeof input.before==='string'&&input.before&&typeof input.after==='string'?[{before:input.before,after:input.after}]:null)
    ensure(hunks,'请提供准确的替换片段')
    const change=applyEdits(prior.text,hunks)
    ensure(change,'旧文本需恰好命中一处且修改应有效（可先按行范围读取确认原文）')
    next=change.next
    diff=change.diff
    preview='− '+change.before.slice(0,620)+'\n\n+ '+change.after.slice(0,800)
  }
  ensure(typeof next==='string'&&Buffer.byteLength(next)<=bytes&&!next.includes('\0')&&!sensitive.test(next),'内容过大或含敏感信息')
  signal.throwIfAborted()
  ensure(await confirm((prior?'修改 ':'新建 ')+name,preview.slice(0,1450)+(preview.length>1450?'\n…':'')),'用户取消')
  signal.throwIfAborted()
  const target=await resolve(root,name,!prior,!prior)
  const tmp=path.join(path.dirname(target),'.with-'+randomUUID()+'.tmp')
  signal.throwIfAborted()
  const handle=await fs.open(tmp,'wx',prior?.mode??0o644)
  try{
    try{await handle.writeFile(next,{signal})}finally{await handle.close()}
    if(prior){
      const current=await read(root,name,signal)
      ensure(current.hash===prior.hash,'确认期间文件已变动，请重新读取')
      signal.throwIfAborted()
      await fs.rename(tmp,target)
    }else{
      signal.throwIfAborted()
      await fs.link(tmp,target)
    }
  }finally{await fs.unlink(tmp).catch(()=>{})}
  const result=await read(root,name)
  ensure(result.text===next,'回读结果有变化，请核对文件')
  seen.set(fileKey(root,name),result.hash)
  return {saved:name,bytes:Buffer.byteLength(next),lines:lineCount(next),readBack:true,...(diff?{diff}:{})}
}
const defaultHomeActions=new Set(['deliver','list','read','view_image','find','edit','write','preview','terminal','check'])
const readingActions=new Set(['read','list','find','view_image'])
function projects(dialog,workspace,desktop,{local=false,preview,onProgress}={}){
  let project,turn=0,active
  let publishing,opening
  const describe=ctx=>({name:ctx.automaticFolder?'用户主目录':path.basename(ctx.root)||ctx.root,
    automaticFolder:ctx.automaticFolder, directory:ctx.root})
  const readers=new Set()
  function stopProject(){
    active?.abort()
    for(const reader of readers)reader.abort()
  }
  const revoke=()=>{turn++;opening=undefined;stopProject();publishing?.controller.abort();project=undefined}
  const makeConfirm=window=>async(message,detail)=> (await dialog.showMessageBox(window,{
    type:'question',title:'Aieyra with',message,detail,defaultId:0,cancelId:0,buttons:['取消','允许'],noLink:true
  })).response===1
  function stopScope(scope){
    if(scope===project?.scope)stopProject()
    if(scope===opening?.scope){turn++;opening=undefined}
    if(scope===publishing?.scope)publishing.controller.abort()
    return {ok:true}
  }
  async function attachWorkspace(scope){
    const version=turn
    const owner=scope.split('/')[0]
    ensure(/^[1-9][0-9]{0,15}$/.test(owner))
    if(project?.scope===scope)return describe(project)
    const folder=workspace(owner)
    await fs.mkdir(folder,{recursive:true})
    const root=await fs.realpath(folder)
    ensure(samePath(root, path.resolve(folder))&&version===turn,'本机文件夹发生变化，请重新选择项目。')
    revoke()
    project={root,scope,seen:new Map(),automaticFolder:true,local,home:root,desktop}
    return describe(project)
  }
  async function ensureDefaultHome(window,scope){
    if(project?.scope!==scope){
      if(!opening||opening.scope!==scope){
        opening={scope,ready:execute(window,scope,{action:'workspace'})}
      }
      const first=opening
      const folder=await first.ready
      if(first===opening)opening=undefined
      ensure(!folder.error&&project?.scope===scope,folder.error||'工作目录已变化')
    }
    ensure(project.automaticFolder,'工作目录已切换，请重新发起任务。')
  }
  // Single-file delivery never attaches the Desktop as a project or enumerates it.
  async function deliverFile(scope,input,confirm,auto){
    const name=input.path||''
    const owner=scope.split('/')[0]
    ensure(/^[1-9][0-9]{0,15}$/.test(owner)&&!publishing,'另一个文件正在交付')
    ensure(parts(name).length===1 && name.length<128 && /\.(?:html|svg)$/i.test(name),'请使用单个 HTML 或 SVG 文件名')
    const version=turn,controller=new AbortController()
    publishing={scope,controller}
    try{
      const target=input.desktop===true?desktop():workspace(owner)
      await fs.mkdir(target,{recursive:true})
      const root=await fs.realpath(target)
      ensure(samePath(root, path.resolve(target))&&version===turn,'保存位置已改变')
      const ext=path.extname(name),base=path.basename(name,ext)
      let file=name
      for(let i=2;await exists(path.join(root,file));i++){
        ensure(i<=100,'重名文件过多，请指定不同的文件名')
        file=base+' ('+i+')'+ext
      }
      const seen=project?.scope===scope?project.seen:new Map()
      const result=await apply({root,seen},{action:'write',path:file,text:input.text},
        (label,data)=>auto||confirm(label,root+'\n\n'+data),controller.signal)
      controller.signal.throwIfAborted()
      const location=input.desktop===true?'桌面':'用户主目录'
      const pathHint=(input.desktop===true?'~/Desktop/':'')+file
      return {...result,location,path:pathHint}
    }finally{publishing=undefined}
  }
  async function chooseFolder(window,scope,confirm,auto){
    const version=turn
    const selected=await dialog.showOpenDialog(window,{title:'选择 Agent 工作目录',properties:['openDirectory']})
    if(selected.canceled||version!==turn)return {cancelled:true}
    const root=await fs.realpath(selected.filePaths[0])
    ensure(local ? !root.startsWith('\\\\') : root!==path.parse(root).root && root!==os.homedir()&&validPart(path.basename(root)),'请选择本机工作目录')
    ensure(!root.split(path.sep).some(n=>/^\.(?:ssh|aws|config|gnupg|azure|kube|git)$/i.test(n)))
    if(!auto&&!await confirm('允许 Eyra 读取这个项目？',root+'\n\n当前对话可将相关文件片段和图片发给所选模型。写入文件和运行项目检查会分别向你确认。切换项目、退出或刷新会断开连接。')||version!==turn)return {cancelled:true}
    revoke()
    const home=local?workspace(scope.split('/')[0]):root
    project={root,scope,seen:new Map(),automaticFolder:local&&samePath(home,root),local,home,desktop}
    return describe(project)
  }
  async function runReadAction(ctx,action,input,target,signal){
    const {root,name,external,alias}=target
    if(action==='view_image'){
      const photo=await viewImage(root,name,signal)
      signal.throwIfAborted()
      ensure(ctx===project,'项目授权已改变')
      return photo
    }
    if(action==='list'||action==='find'){
      if(action==='find')ensure(typeof input.query==='string'&&input.query.trim()&&input.query.length<=150,'请输入搜索词')
      const results=await browse(root,name,signal,action==='find'?input.query.toLowerCase():undefined,{
        regex:input.regex===true,
        rawQuery:typeof input.query==='string'?input.query.trim():'',
        glob:typeof input.glob==='string'?input.glob:'',
      })
      signal.throwIfAborted()
      if(external)results.items=results.items.map(item=>(alias||root.split(path.sep).join('/'))+item)
      return results
    }
    const file=await read(root,name,signal)
    signal.throwIfAborted()
    ctx.seen.set(fileKey(root,name),file.hash)
    const totalLines=lineCount(file.text)
    const totalBytes=Buffer.byteLength(file.text)
    if(input.startLine!==undefined||input.endLine!==undefined){
      const all=file.text.split(/\r?\n/)
      const start=Math.max(1,Math.min(all.length,Math.floor(Number(input.startLine)||1)))
      const end=Math.max(start,Math.min(all.length,Math.floor(Number(input.endLine)||start+199)))
      let text='',lastLine=start-1
      for(let ln=start;ln<=end;ln++){
        const row=`${ln}: ${all[ln-1]}\n`
        if(text.length+row.length>10000&&text.length>0)break
        text+=row;lastLine=ln
      }
      return {text:text.replace(/\n$/,''),next:lastLine<all.length?lastLine+1:null,startLine:start,endLine:lastLine,lines:totalLines,bytes:totalBytes}
    }
    const offset=Math.max(0,Math.floor(Number(input.offset)||0))
    return {text:file.text.slice(offset,offset+8000),next:offset+8000<file.text.length?offset+8000:null,lines:totalLines,bytes:totalBytes}
  }
  async function runWriteOrExec(ctx,action,input,target,confirm,auto,signal){
    const {root,name}=target
    const raw=input.path||''
    if(action==='preview'&&preview){
      ensure(/\.(?:html|svg)$/i.test(name),'仅支持 HTML 或 SVG')
      const page=await read(root,name,signal)
      ensure(ctx.seen.get(fileKey(root,name))===page.hash,'需要先读入当前版本的文件')
      if(!auto)ensure(await confirm('在离线预览中打开页面？',page.file),'用户取消')
      signal.throwIfAborted()
      const check=await preview(page.text,name,signal)
      signal.throwIfAborted()
      ensure((await read(root,name,signal)).hash===page.hash,'预览期间文件已变化')
      return check
    }
    const ask=(label,data)=>auto?true:confirm(label,ctx.root+'\n\n'+data)
    if(action==='terminal'){
      ensure(typeof input.command==='string'&&input.command.length<=6000&&!sensitive.test(input.command),'命令无效或包含敏感信息')
      ensure(await ask('运行终端命令？',input.command+'\n\n以当前系统用户权限运行，可访问项目外文件及网络。输出将交给当前模型。'),'用户取消')
      signal.throwIfAborted()
      return await run(ctx.root,input.command,signal,true,onProgress?out=>onProgress(ctx.scope,'terminal',out):undefined)
    }
    if(action==='write'||action==='edit'){
      const result=await apply({root,seen:ctx.seen},{...input,path:name},
        (label,data)=>auto||confirm(label,path.resolve(root,name)+'\n\n'+data),signal)
      return {...result,saved:raw}
    }
    if(action==='check'){
      ensure(parseCheckCommand(input.command),'不支持该检查命令')
      ensure(await ask('运行 '+input.command+'？','将以你的本机权限执行项目代码，可能访问项目外文件或网络。仅对可信项目允许。检查输出会发送给当前模型。'),'用户取消')
      return await run(ctx.root,input.command,signal,false,onProgress?out=>onProgress(ctx.scope,'check',out):undefined)
    }
    throw Error('未知工具')
  }
  async function dispatchScoped(ctx,input,confirm,auto){
    const {action,path:raw=''}=input
    const target=address(ctx,raw)
    const reading=readingActions.has(action)
    ensure(!active&&(reading?readers.size<4:!readers.size),'上次操作仍在进行')
    const controller=new AbortController()
    if(reading)readers.add(controller)
    else active=controller
    try{
      await resolve(ctx.root,'')
      const signal=controller.signal
      signal.throwIfAborted()
      if(!auto&&reading&&(target.external||ctx.automaticFolder)){
        ensure(await confirm('允许读取本机资料？',path.resolve(target.root,target.name)+'\n\n相关内容将交给当前模型。'),'用户取消')
        signal.throwIfAborted()
      }
      return reading
        ? await runReadAction(ctx,action,input,target,signal)
        : await runWriteOrExec(ctx,action,input,target,confirm,auto,signal)
    }finally{
      readers.delete(controller)
      if(active===controller)active=undefined
    }
  }
  async function execute(window,scope,input){
    try{
      ensure(typeof scope==='string'&&scope.length>0&&scope.length<=128&&input&&typeof input.action==='string')
      const {action}=input
      if(action==='forget'){revoke();return {ok:true}}
      if(action==='stop')return stopScope(scope)
      if(action==='status')return project?.scope===scope?describe(project):{name:''}
      const confirm=makeConfirm(window)
      const auto=input.automatic===true
      if(input.defaultHome===true&&workspace&&defaultHomeActions.has(action))await ensureDefaultHome(window,scope)
      if(action==='deliver'&&desktop&&workspace)return await deliverFile(scope,input,confirm,auto)
      if(action==='workspace'&&workspace)return await attachWorkspace(scope)
      if(action==='choose')return await chooseFolder(window,scope,confirm,auto)
      ensure(project?.scope===scope,'本次工作目录已失效，请重试任务')
      return await dispatchScoped(project,input,confirm,auto)
    }catch(err){
      if(err?.name==='AbortError')return {cancelled:true,error:'操作已停止'}
      return {error:err.code?'项目操作未完成，请检查路径和文件权限':String(err.message).slice(0,150)}
    }
  }
  return {execute,revoke}
}
module.exports={projects}
