import path from 'node:path'
import fs from 'node:fs'
import sharp from 'sharp'
const media='host/public/static/media'
const logo=path.join(media,fs.readdirSync(media).find(p=>/^aieyra-seal\..+\.webp$/.test(p)))
const pngOpts = { compressionLevel: 9, adaptiveFiltering: true, effort: 10 }
// Preserve the website's artwork. Encode the product icon in OS package formats.
const icon=await sharp(logo).resize(512,512).png(pngOpts).toBuffer()
fs.writeFileSync('app/icon.png',icon)
const sizes=[16,24,32,48,64,128,256]
fs.mkdirSync('build',{recursive:true})
async function windowsIcon(web){
const header=Buffer.alloc(6+16*sizes.length)
header.writeUInt16LE(1,2)
header.writeUInt16LE(sizes.length,4)
let offset=header.length
const frames=[header]
for (const [i,size] of sizes.entries()){
 const layer=sharp(logo).resize(size,size)
 if(web){
   const badge=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+size+'" height="'+size+'" viewBox="0 0 256 256"><g stroke="#f4e4c6" stroke-width="9" fill="none" stroke-linecap="round"><circle fill="#292535" cx="186" cy="186" r="65"/><ellipse cx="186" cy="186" rx="27" ry="64"/><path d="M124 186h124M137 149q49 18 98 0M137 223q49-18 98 0"/></g></svg>')
   layer.composite([{input:badge}])
 }
 const data=await layer.png(pngOpts).toBuffer()
 const start=6+i*16
 header[start]=header[start+1]=size%256
 header.writeUInt16LE(1,start+4)
 header.writeUInt16LE(32,start+6)
 header.writeUInt32LE(data.length,start+8)
 header.writeUInt32LE(offset,start+12)
 offset+=data.length
 frames.push(data)
}
return Buffer.concat(frames)
}
const desktopIcon=await windowsIcon(false)
fs.writeFileSync('build/icon.ico',desktopIcon)
fs.writeFileSync('installer/With.ico',desktopIcon)
fs.writeFileSync('installer/WebUI.ico',await windowsIcon(true))
const tag=(name,bytes)=>{
 const info=Buffer.alloc(8)
 info.write(name)
 info.writeUInt32BE(bytes.length+8,4)
 return Buffer.concat([info,bytes])
}
const mac=[]
for(const [name,size] of Object.entries({icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024})){
 mac.push(tag(name,await sharp(logo).resize(size,size).png(pngOpts).toBuffer()))
}
fs.writeFileSync('build/icon.icns',tag('icns',Buffer.concat(mac)))
