import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version
const distDir = path.join(root, 'dist')
const unpackedDir = path.join(distDir, 'win-unpacked')
const outExe = path.join(distDir, `Aieyra-with-${version}-Windows-x64-Setup.exe`)
const stubOnly = process.argv.includes('--stub-only')

function find7za() {
  const candidates = [
    path.join(root, 'artifacts/builder/7zip@1.0.0/7zip-win-x64-a34pt/bin/7za.exe'),
    path.join(root, 'node_modules/7zip-bin/win/x64/7za.exe'),
    'C:\\Program Files\\7-Zip\\7z.exe',
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  throw new Error('找不到 7za.exe，请先确保 artifacts/builder 或 7-Zip 可用')
}

function findCsc() {
  const winRoot = process.env.SystemRoot || 'C:\\Windows'
  const csc = path.join(winRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  if (!fs.existsSync(csc)) throw new Error('找不到 .NET Framework 4.8 csc.exe: ' + csc)
  return csc
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  try {
    let n = 0
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(buf.subarray(0, n))
    }
  } finally {
    fs.closeSync(fd)
  }
  return h.digest()
}

if (process.platform !== 'win32') {
  throw new Error('Windows 安装包构建需要在 Windows 环境中执行')
}

const csc = findCsc()
const sevenZa = find7za()
const sevenZaBytes = fs.readFileSync(sevenZa)
const sevenZaSha = crypto.createHash('sha256').update(sevenZaBytes).digest('hex')
const iconPath = path.join(root, 'build', 'icon.ico')
if (!fs.existsSync(iconPath)) throw new Error('缺少 build/icon.ico，请先运行 node tools/icons.mjs')

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aieyra-installer-build-'))
try {
  // 1. Gzip 7za.exe + prepare crisp monochrome Plana backdrop & Aieyra Seal artwork
  const sevenZaGz = path.join(tmpDir, '7za.exe.gz')
  fs.writeFileSync(sevenZaGz, zlib.gzipSync(sevenZaBytes, { level: 9 }))

  const mediaDir = path.join(root, 'host/public/static/media')
  const planaWebp = path.join(mediaDir, fs.readdirSync(mediaDir).find((f) => /^plana-wide\..+\.webp$/.test(f)))
  const sealWebp = path.join(mediaDir, fs.readdirSync(mediaDir).find((f) => /^aieyra-seal\..+\.webp$/.test(f)))
  const planaPng = path.join(tmpDir, 'plana.png')
  const sealPng = path.join(tmpDir, 'seal.png')
  await sharp(planaWebp).resize(960, 540, { fit: 'cover' }).greyscale().png({ compressionLevel: 9, palette: true, quality: 92 }).toFile(planaPng)
  await sharp(sealWebp).resize(128, 128).png({ compressionLevel: 9, adaptiveFiltering: true, effort: 10 }).toFile(sealPng)

  // 2. Patch version & verified 7za SHA-256 into Setup.cs and manifest
  const rawCs = fs.readFileSync(path.join(root, 'installer', 'Setup.cs'), 'utf8')
  const csPath = path.join(tmpDir, 'Setup.cs')
  fs.writeFileSync(
    csPath,
    rawCs
      .replaceAll('__AIEYRA_VERSION__', version)
      .replaceAll('__AIEYRA_7ZA_SHA256__', sevenZaSha),
    'utf8'
  )

  const rawManifest = fs.readFileSync(path.join(root, 'installer', 'app.manifest'), 'utf8')
  const manifestPath = path.join(tmpDir, 'app.manifest')
  const winVer = version.split('.').concat(['0', '0', '0', '0']).slice(0, 4).join('.')
  fs.writeFileSync(manifestPath, rawManifest.replace('0.4.0.0', winVer), 'utf8')

  // 3. Compile native 64-bit WPF Setup stub with csc.exe
  const winRoot = process.env.SystemRoot || 'C:\\Windows'
  const netDir = path.join(winRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const wpfDir = path.join(netDir, 'WPF')
  const stubExe = path.join(tmpDir, 'AieyraSetupStub.exe')

  const cscArgs = [
    '/nologo',
    '/utf8output',
    '/codepage:65001',
    '/optimize+',
    '/target:winexe',
    '/platform:x64',
    `/out:${stubExe}`,
    `/win32icon:${iconPath}`,
    `/win32manifest:${manifestPath}`,
    `/resource:${sevenZaGz},AieyraSetup.7za.exe.gz`,
    `/resource:${planaPng},AieyraSetup.plana.png`,
    `/resource:${sealPng},AieyraSetup.seal.png`,
    `/reference:${path.join(wpfDir, 'PresentationFramework.dll')}`,
    `/reference:${path.join(wpfDir, 'PresentationCore.dll')}`,
    `/reference:${path.join(wpfDir, 'WindowsBase.dll')}`,
    `/reference:${path.join(netDir, 'System.Xaml.dll')}`,
    `/reference:${path.join(netDir, 'System.Windows.Forms.dll')}`,
    `/reference:${path.join(netDir, 'System.Drawing.dll')}`,
    `/reference:${path.join(netDir, 'Microsoft.CSharp.dll')}`,
    csPath,
  ]
  execFileSync(csc, cscArgs, { stdio: 'inherit', windowsHide: true })
  const stubStat = fs.statSync(stubExe)
  console.log(`Compiled WPF Setup stub: ${(stubStat.size / 1024).toFixed(1)} KB`)

  if (stubOnly) {
    const previewExe = path.join(root, 'artifacts', 'Setup-Preview.exe')
    fs.mkdirSync(path.dirname(previewExe), { recursive: true })
    fs.copyFileSync(stubExe, previewExe)
    console.log(`Preview stub written: ${previewExe}`)
    process.exit(0)
  }

  if (!fs.existsSync(path.join(unpackedDir, 'Aieyra with.exe'))) {
    throw new Error('缺少 dist/win-unpacked，请先运行 npm run pack')
  }

  // 4. Pack dist/win-unpacked with LZMA2 Ultra solid archive (maximum zero-loss ratio)
  const payload7z = path.join(tmpDir, 'app-64.7z')
  console.log('Compressing dist/win-unpacked with LZMA2 Ultra (solid)...')
  execFileSync(
    sevenZa,
    ['a', '-t7z', '-m0=lzma2', '-mx=9', '-md=64m', '-mfb=64', '-ms=on', '-mmt=on', payload7z, '.'],
    { cwd: unpackedDir, stdio: 'inherit', windowsHide: true }
  )
  const payloadStat = fs.statSync(payload7z)
  const payloadSha = sha256File(payload7z)

  // 5. Concatenate [stubExe][payload7z][64-byte AYWSET01 footer] atomically
  fs.mkdirSync(distDir, { recursive: true })
  const tmpOut = `${outExe}.${crypto.randomUUID()}.tmp`
  try {
    const outFd = fs.openSync(tmpOut, 'w')
    try {
      const copyInto = (srcPath) => {
        const inFd = fs.openSync(srcPath, 'r')
        const buf = Buffer.allocUnsafe(1024 * 1024)
        try {
          let n = 0
          while ((n = fs.readSync(inFd, buf, 0, buf.length, null)) > 0) {
            fs.writeSync(outFd, buf, 0, n)
          }
        } finally {
          fs.closeSync(inFd)
        }
      }
      copyInto(stubExe)
      copyInto(payload7z)
      const footer = Buffer.alloc(64)
      footer.write('AYWSET01', 0, 'ascii')
      footer.writeBigUInt64LE(BigInt(stubStat.size), 8)
      footer.writeBigUInt64LE(BigInt(payloadStat.size), 16)
      payloadSha.copy(footer, 24)
      footer.writeBigUInt64LE(BigInt(stubStat.size), 56)
      fs.writeSync(outFd, footer, 0, 64)
    } finally {
      fs.closeSync(outFd)
    }
    fs.renameSync(tmpOut, outExe)
  } finally {
    if (fs.existsSync(tmpOut)) fs.rmSync(tmpOut, { force: true })
  }

  // 6. Self-verify payload integrity right after build
  const verifyOut = execFileSync(outExe, ['--verify-payload'], { encoding: 'utf8', windowsHide: true }).trim()
  if (!verifyOut.startsWith('OK ')) throw new Error('安装包自检失败: ' + verifyOut)

  const finalStat = fs.statSync(outExe)
  console.log(
    JSON.stringify(
      {
        ok: true,
        file: outExe,
        version,
        stubKB: Number((stubStat.size / 1024).toFixed(1)),
        payloadMB: Number((payloadStat.size / (1024 * 1024)).toFixed(2)),
        setupMB: Number((finalStat.size / (1024 * 1024)).toFixed(2)),
        payloadSha256: payloadSha.toString('hex'),
        setupSha256: sha256File(outExe).toString('hex'),
      },
      null,
      2
    )
  )
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
