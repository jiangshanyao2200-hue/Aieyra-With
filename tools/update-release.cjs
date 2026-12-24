'use strict'
const {deflateRawSync} = require('node:zlib')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const feed = require('../app/feed.cjs')
const {validateHost} = require('../app/updates.cjs')
const root = path.resolve(__dirname,'..')
const built = path.join(root,'build',feed.target,feed.files[0])
const readFiles = (host=built)=>Object.fromEntries(feed.files.map((name,i)=>[
  name,fs.readFileSync(i?path.join(root,'app',name):host)
]))
function sign(data,key) {
  const bytes=Buffer.from(JSON.stringify(data))
  return Buffer.from(JSON.stringify({
    payload:bytes.toString('base64'),
    signature:crypto.sign(null,feed.signingBytes(bytes),key).toString('base64')
  })+'\n')
}
function build({contents,version,base,serial,rollout,note,key,issued=Date.now(),days=60}) {
  const blobs=new Map()
  const files=feed.files.map(name=>{
    const data=contents[name]
    const blocks=[]
    for(const raw of feed.split(data)) {
      const sha=feed.digest(raw)
      const packed=deflateRawSync(raw,{level:7})
      blocks.push([sha,raw.length,packed.length])
      blobs.set('blocks/'+sha+'.deflate',packed)
    }
    return {name,size:data.length,sha:feed.digest(data),blocks}
  })
  const raw={format:1,app:'cn.aieyra.with',target:feed.target,channel:feed.channel,
    serial,issued,expires:issued+days*86400000,version,base,rollout,note,files}
  const envelope=sign(raw,key)
  const manifest=feed.readManifest(envelope,crypto.createPublicKey(key),issued)
  return {blobs,manifest,envelope,raw}
}
module.exports={readFiles,build,sign}
