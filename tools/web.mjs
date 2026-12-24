import path from 'node:path'
import {spawn} from 'node:child_process'
const bin=path.resolve('build',process.platform+'-'+process.arch,'with-host'+(process.platform==='win32'?'.exe':''))
const web=spawn(bin,[process.argv.includes('--no-open')?'--no-open':'--web'],{stdio:'inherit'})
web.on('exit',code=>{process.exitCode=code||0})
