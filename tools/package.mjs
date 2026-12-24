import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import './icons.mjs'
const require=createRequire(import.meta.url)
const {build,Platform,Arch}=require('electron-builder')
const mac=process.platform==='darwin'
if(!mac && process.platform!=='win32') throw Error('Package on Windows or macOS')
const version=require('electron/package.json').version
const arch=process.arch
const zip='electron-v'+version+'-'+process.platform+'-'+arch+'.zip'
const local=path.resolve('artifacts/electron',zip)
const cache=fs.existsSync(local)
if(cache){
 const digest=crypto.createHash('sha256')
 for await(const chunk of fs.createReadStream(local))digest.update(chunk)
 if(digest.digest('hex')!==require('electron/checksums.json')[zip])throw Error('Invalid Electron archive')
}
const name='with-host'+(mac?'':'.exe')
const dir=process.argv.includes('--dir')
// A newer workbench can be tested without replacing the public update base.
let output='dist'
const stage=process.argv.indexOf('--staging')
if(stage!==-1){
 if(!dir || mac || !process.argv[stage+1]) throw Error('Expected --dir --staging <empty Windows build directory>')
 output=fs.realpathSync(process.argv[stage+1])
 if(path.dirname(output)!==fs.realpathSync('artifacts') || fs.readdirSync(output).length) {
  throw Error('Staging requires a new empty directory under artifacts')
 }
}
if(!process.env.ELECTRON_BUILDER_CACHE)process.env.ELECTRON_BUILDER_CACHE=path.resolve('artifacts/builder')
// Calling the NSIS binary directly preserves Unicode and quoted metadata
// through paths containing spaces. Keep the same verified builder toolset.
if (!mac && !dir && process.argv.includes('--nsis') && !process.env.ELECTRON_BUILDER_NSIS_DIR) {
 const {getMakeNsisPath}=require('app-builder-lib/out/toolsets/windows')
 const entry=await getMakeNsisPath('1.2.1')
 const nsis=path.join(path.dirname(entry.path),'windows')
 fs.copyFileSync(path.join(nsis,'..','elevate.exe'),path.join(nsis,'elevate.exe'))
 process.env.ELECTRON_BUILDER_NSIS_DIR=nsis
 process.env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR=nsis
}
const config={
 appId:'cn.aieyra.with',productName:'Aieyra with',electronVersion:version,
 ...(cache?{electronDist:local}:{}),
 directories:{output,buildResources:'build'},
 files:['app/updates.cjs','app/feed.cjs','app/update-key.txt','app/clients.cjs','app/main.cjs','app/project.cjs','app/project-policy.cjs','app/public-page.cjs','app/shell.cjs','app/preload.cjs','app/icon.png','package.json'],
 extraResources:[{from:path.join('build',process.platform+'-'+arch,name),to:name}],
 npmRebuild:false, asar:true,compression:'maximum',
 afterPack:async ({appOutDir})=>{
   // Cached Electron ZIPs can retain the development welcome application.
   const resources=mac?'Aieyra with.app/Contents/Resources':'resources'
   const dir=path.join(appOutDir,resources)
   if(!fs.existsSync(path.join(dir,'app.asar')))throw Error('Missing application archive')
   fs.rmSync(path.join(dir,'default_app.asar'),{force:true})
   // Keep only Simplified/Traditional Chinese and English Chromium locale paks (zero quality loss, saves ~47 MiB unpacked).
   if(!mac){
     const localesDir=path.join(appOutDir,'locales')
     const keepLocales=new Set(['zh-CN.pak','zh-TW.pak','en-US.pak'])
     if(fs.existsSync(localesDir)){
       for(const file of fs.readdirSync(localesDir)){
         if(file.endsWith('.pak') && !keepLocales.has(file)){
           fs.rmSync(path.join(localesDir,file),{force:true})
         }
       }
     }
     // Provide direct WebUI launcher alongside Aieyra with.exe inside the portable/installed directory.
     const webUiBat = [
       '@echo off',
       'chcp 65001 >nul',
       'setlocal',
       'set "DIR=%~dp0"',
       'if not exist "%DIR%resources\\with-host.exe" (',
       '  echo [Aieyra with] 未找到 resources\\with-host.exe',
       '  pause',
       '  exit /b 1',
       ')',
       'start "Aieyra with WebUI" "%DIR%resources\\with-host.exe" --web',
       '',
     ].join('\r\n')
     fs.writeFileSync(path.join(appOutDir, 'Start-WebUI.bat'), webUiBat, 'utf8')
   }
 },
 toolsets:{winCodeSign:'1.1.0',nsis:'1.2.1'},
 win:{target:['nsis'],icon:'build/icon.ico'},
 nsis:{oneClick:true,perMachine:false,deleteAppDataOnUninstall:false,createDesktopShortcut:true,createStartMenuShortcut:true,artifactName:'Aieyra-with-${version}-Windows-${arch}-Setup.${ext}'},
 mac:{target:['dmg'],icon:'build/icon.icns',category:'public.app-category.productivity',artifactName:'Aieyra-with-${version}-macOS-${arch}.${ext}',binaries:['Contents/Resources/with-host']},
}
const useLegacyNsis = process.argv.includes('--nsis')
const buildDirOnly = dir || (!mac && !useLegacyNsis)
await build({targets:(mac?Platform.MAC:Platform.WINDOWS).createTarget(buildDirOnly?'dir':(mac?'dmg':'nsis'),Arch[arch]),config,publish:'never'})
if (!mac && !dir && !useLegacyNsis) {
  execFileSync(process.execPath, [path.resolve('tools/installer.mjs')], { stdio: 'inherit', windowsHide: true })
}
