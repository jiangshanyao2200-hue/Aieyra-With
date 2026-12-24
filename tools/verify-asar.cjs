'use strict'
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const asar = require('@electron/asar')
const root = path.resolve(__dirname,'..')
const published = ['clients.cjs','feed.cjs','icon.png','main.cjs','preload.cjs','project-policy.cjs','project.cjs','public-page.cjs','shell.cjs','update-key.txt','updates.cjs']
function verify(file) {
  const entries=asar.listPackage(file).map(p=>p.replaceAll('\\','/')).sort()
  assert.deepEqual(entries,['/app',...published.map(f=>'/app/'+f),'/package.json'])
  for(const f of published){
    assert.deepEqual(asar.extractFile(file,'app/'+f),fs.readFileSync(path.join(root,'app',f)),f)
  }
  const {scripts,devDependencies,...meta}=require('../package.json')
  assert.deepEqual(JSON.parse(asar.extractFile(file,'package.json').toString()),meta)
  return crypto.createHash('sha256').update(asar.getRawHeader(file).headerString).digest('hex')
}
if(require.main===module)console.log(verify(process.argv[2]))
module.exports=verify
