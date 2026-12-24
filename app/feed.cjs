'use strict'
const {createHash, verify} = require('node:crypto')
const path = require('node:path')
const fs = require('node:fs')

const origin = 'https://aieyra.cn/with-updates/v1/'
const target = 'win32-x64'
const channel = 'stable'
const indexName = target + '-' + channel + '.json'
const files = Object.freeze(['with-host.exe','shell.cjs','preload.cjs','clients.cjs','project.cjs','project-policy.cjs','public-page.cjs','icon.png'])
const domain = Buffer.from('cn.aieyra.with/stable/manifest/v1\0')
const limit = 512 * 1024
const maxBlock = 1024 * 1024
const digest = data => createHash('sha256').update(data).digest('hex')
const validHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const validVersion = s => typeof s === 'string' && /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(s)
const inRange = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
const signingBytes = bytes => Buffer.concat([domain, bytes])
function compare(a, b) {
  if (!validVersion(a) || !validVersion(b)) throw Error('Invalid release number')
  const other = b.split('.')
  for (const [i,v] of a.split('.').entries()) if (+v !== +other[i]) return +v - +other[i]
  return 0
}

// Rolling hash resets on a boundary. Insertions in an embedded web asset only
// affect the adjacent blocks, even when the Go linker's offsets have moved.
const gear = new Uint32Array(256)
for (let i=0; i<gear.length; i++) gear[i] = createHash('sha256').update(Buffer.from([i])).digest().readUInt32LE()
function *split(data) {
  let h=0, start=0
  for (let i=0; i<data.length; i++) {
    h=((h<<1)+gear[data[i]])>>>0
    const size=i-start+1
    if (size<65536 || ((h & 0x3ffff)!==0 && size<maxBlock)) continue
    yield data.subarray(start,i+1)
    start=i+1
    h=0
  }
  if (start<data.length) yield data.subarray(start)
}
function reject() {throw Object.assign(Error('Invalid update'),{code:'INTEGRITY'})}
function readManifest(input, key, now=Date.now(), installed=false) {
  if (!Buffer.isBuffer(input) || !input.length || input.length>limit) reject()
  try {
    const {payload,signature}=JSON.parse(input)
    const bytes=Buffer.from(payload,'base64')
    const proof=Buffer.from(signature,'base64')
    if (proof.length!==64 || bytes.toString('base64')!==payload ||
        proof.toString('base64')!==signature || !verify(null,signingBytes(bytes),key,proof)) reject()
    const m=JSON.parse(bytes)
    if (m.format!==1 || m.app!=='cn.aieyra.with' || m.target!==target || m.channel!==channel ||
        !inRange(m.serial,1,Number.MAX_SAFE_INTEGER) || !validVersion(m.version) || !validVersion(m.base) ||
        !inRange(m.rollout,0,100) || typeof m.note!=='string' || m.note.length>140 ||
        !inRange(m.issued,1,Number.MAX_SAFE_INTEGER) || !inRange(m.expires,m.issued+1,m.issued+90*86400000) ||
        (!installed && (m.issued>now+300000 || now>=m.expires)) ||
        !Array.isArray(m.files) || m.files.length!==files.length) reject()
    let blocks=0
    for (const [i,f] of m.files.entries()) {
      if (f.name!==files[i] || !validHash(f.sha) || !inRange(f.size,1,i===0?96*1024*1024:4*1024*1024) ||
          !Array.isArray(f.blocks) || !(f.blocks.length>0) || (blocks+=f.blocks.length)>2400) reject()
      let size=0
      for (const row of f.blocks) {
        if (!Array.isArray(row) || row.length!==3 || !validHash(row[0]) ||
            !inRange(row[1],1,maxBlock) || !inRange(row[2],1,maxBlock+4096)) reject()
        size+=row[1]
      }
      if (size!==f.size) reject()
    }
    return {...m,id:digest(bytes)}
  } catch {reject()}
}
function pinned() {return fs.readFileSync(path.join(__dirname,'update-key.txt'))}
module.exports={origin,target,channel,indexName,files,limit,validHash,validVersion,digest,signingBytes,
  compare,split,readManifest,reject,pinned}
