import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const release = path.resolve('release', version)
const candidates =
  process.platform === 'win32'
    ? [path.join(release, 'win-unpacked', 'SiteSign.exe')]
    : process.platform === 'darwin'
      ? (process.arch === 'arm64'
          ? ['mac-arm64', 'mac-universal']
          : ['mac', 'mac-x64', 'mac-universal']
        ).map((folder) =>
          path.join(release, folder, 'SiteSign.app', 'Contents', 'MacOS', 'SiteSign')
        )
      : [path.join(release, 'linux-unpacked', 'site-sign')]
const executable = candidates.find((candidate) => fs.existsSync(candidate))
if (!executable) throw new Error('未找到当前版本的未安装目录，请先运行 pnpm run package:dir')
const resources =
  process.platform === 'darwin'
    ? path.resolve(path.dirname(executable), '..', 'Resources')
    : path.join(path.dirname(executable), 'resources')
for (const asset of [
  'app.asar',
  'resources/icon.png',
  'resources/icon.ico',
  'resources/tray-icon.png'
]) {
  if (!fs.existsSync(path.join(resources, asset))) throw new Error('打包资源缺失：' + asset)
}
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-package-smoke-'))
const env = {
  ...process.env,
  SITESIGN_PACKAGE_SMOKE: '1',
  SITESIGN_E2E: '1',
  SITESIGN_DISABLE_TRAY: '1',
  SITESIGN_DISABLE_STARTUP_CATCHUP: '1',
  SITESIGN_USER_DATA_DIR: dataDir
}
delete env.ELECTRON_RUN_AS_NODE
try {
  await new Promise((resolve, reject) => {
    let output = ''
    let errorOutput = ''
    const child = spawn(executable, ['--hidden'], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('安装包启动超时'))
    }, 30_000)
    child.stdout.on('data', (chunk) => {
      output += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      errorOutput += chunk.toString()
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0 || !output.includes('SITESIGN_PACKAGE_SMOKE_READY'))
        reject(new Error('安装包未完成界面启动：' + errorOutput.slice(-2000)))
      else resolve()
    })
  })
  console.log('安装包资源、真实启动与正常退出冒烟通过：' + path.basename(executable))
} finally {
  if (path.resolve(path.dirname(dataDir)) === path.resolve(os.tmpdir()))
    fs.rmSync(dataDir, { recursive: true, force: true })
}
