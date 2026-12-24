import desktopState from './desktop-state.cjs'
import path from 'node:path'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const web=path.join(root,'shared')
const out=path.join(root,'host/public')
const require=createRequire(import.meta.url)
const { createRsbuild, rspack }=require('@rsbuild/core')
const { pluginReact }=require('@rsbuild/plugin-react')
const fromWeb=(p)=>path.resolve(web,p)
const sourceStamp=desktopState.source()
const config={
 mode:'production',
 plugins:[pluginReact()],
 source:{define:{__WITH_VERSION__:JSON.stringify(JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version)},entry:{studio:path.join(root,'ui/entry.ts'),home:fromWeb('src/features/home/portal.ts')}},
 resolve:{alias:{
   '@':fromWeb('src'),
   // The installed shell supplies the window navigation and account presentation.
   // Absolute imports in the adapter still load the original workbench menu on WebUI.
   './portal-navigation$':path.join(root,'ui/home-links.ts'),
   './user-menu$':path.join(root,'ui/account.tsx'),
 }},
 html:{template:({entryName})=>fromWeb(entryName==='home'?'portal.html':'studio.html')},
 output:{distPath:{root:out},assetPrefix:'/',cleanDistPath:true,target:'web',sourceMap:{js:'hidden-source-map',css:false},copy:[]},
 server:{publicDir:false},
 performance:{buildCache:false,removeConsole:['log','debug']},
 tools:{
   cssLoader:{url:{filter:url=>!url.startsWith('/static/')}},
   rspack:{
     plugins:[
       new rspack.ProvidePlugin({fetch:[path.join(root,'ui/transport.ts'),'desktopFetch']}),
       // PptxGenJS writes a Blob in the renderer. Skip its Node-only file paths.
       new rspack.IgnorePlugin({resourceRegExp:/^node:(fs|https)$/,contextRegExp:/pptxgenjs/})
     ],
     resolve:{modules:[fromWeb('../node_modules'),'node_modules']},
     output:{chunkLoadTimeout:15000}
   }
 }
}
const builder=await createRsbuild({cwd:web,rsbuildConfig:config})
await builder.build()
// Use the same minifier mode as AIDEBUG. Never embed development maps.
for(const rel of fs.readdirSync(out,{recursive:true})){
  if(!rel.endsWith('.js.map')) continue
  const file=path.resolve(out,rel)
  if(!file.startsWith(out+path.sep)||fs.realpathSync(file)!==file) throw Error('Unexpected source map path')
  fs.unlinkSync(file)
}
const html=path.join(out,'studio.html')
fs.writeFileSync(html,fs.readFileSync(html,'utf8').replace(/<title>[^<]+<\/title>/,'<title>Aieyra with</title>'))
const home=path.join(out,'home.html')
const landing=fs.readFileSync(home,'utf8')
  .replace(/<div class="portal-user-menu"[\s\S]*?<\/div>/,'')
  .replace(/<dialog[^>]*id="studio-gate"[\s\S]*?<\/dialog>/,'')
  .replaceAll('/aieyra-qq-group-20260827.png','/static/media/with-community.png')
if(landing.includes('data-admin-link')||!landing.includes('data-aieyra-home-owner'))throw Error('Review public home template')
fs.writeFileSync(home,landing)
fs.mkdirSync(path.join(out,'static/media'),{recursive:true})
fs.copyFileSync(fromWeb('public/aieyra-qq-group-20260827.png'),path.join(out,'static/media/with-community.png'))
const files=fs.readdirSync(out,{recursive:true}).filter(f=>/\.(js|css|html)$/.test(f))
const assets=new Set()
for(const f of files){
 const source=fs.readFileSync(path.join(out,f),'utf8')
 for(const m of source.matchAll(/\/static\/(?:font|media)\/[\w.-]+\.(?:woff2|webp|mp4|avif)/g)){
   assets.add(m[0].slice(1))
 }
}
for(const rel of assets){
 const src=fromWeb('public/'+rel)
 const dest=path.join(out,rel)
 fs.mkdirSync(path.dirname(dest),{recursive:true})
 fs.copyFileSync(src,dest)
 if (rel.endsWith('.woff2')) fs.copyFileSync(src.replace('.woff2','.LICENSE.txt'),dest.replace('.woff2','.LICENSE.txt'))
}
if(![...assets].some(a=>a.endsWith('.mp4'))||!fs.existsSync(path.join(out,'studio.html'))||fs.existsSync(path.join(out,'index.html')))throw Error('Unexpected studio bundle')
fs.copyFileSync(fromWeb('preview.html'),path.join(out,'preview.html'))
fs.copyFileSync(fromWeb('preview.js'),path.join(out,'static/preview.js'))
fs.copyFileSync(path.join(root,'LICENSE'),path.join(out,'static/LICENSE.txt'))
desktopState.built(sourceStamp)
