import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const resourcesDir = path.join(rootDir, 'resources')

/**
 * Pack PNG buffers into a standard multi-resolution Windows ICO (PNG-in-ICO).
 */
function buildIcoFromPngs(entries) {
  const count = entries.length
  const headerSize = 6
  const dirEntrySize = 16
  let offset = headerSize + count * dirEntrySize

  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  const dirBuffers = []
  const dataBuffers = []

  for (const { size, buffer } of entries) {
    const dir = Buffer.alloc(dirEntrySize)
    dir.writeUInt8(size >= 256 ? 0 : size, 0)
    dir.writeUInt8(size >= 256 ? 0 : size, 1)
    dir.writeUInt8(0, 2)
    dir.writeUInt8(0, 3)
    dir.writeUInt16LE(1, 4)
    dir.writeUInt16LE(32, 6)
    dir.writeUInt32LE(buffer.length, 8)
    dir.writeUInt32LE(offset, 12)
    dirBuffers.push(dir)
    dataBuffers.push(buffer)
    offset += buffer.length
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers])
}

async function runInsideElectron() {
  const { app, BrowserWindow } = await import('electron')
  app.disableHardwareAcceleration()
  await app.whenReady()

  const win = new BrowserWindow({
    width: 600,
    height: 600,
    show: false,
    transparent: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  await win.loadURL('data:text/html;charset=utf-8,<!doctype html><html><body></body></html>')

  async function renderSvgToPng(svgMarkup, size) {
    const dataUrl = await win.webContents.executeJavaScript(
      `(async () => {
        const svg = ${JSON.stringify(svgMarkup)};
        const size = ${size};
        const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          img.decoding = 'sync';
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
          });
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.clearRect(0, 0, size, size);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, size, size);
          return canvas.toDataURL('image/png');
        } finally {
          URL.revokeObjectURL(url);
        }
      })()`,
      true
    )
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
    return Buffer.from(base64, 'base64')
  }

  try {
    const iconSvg = fs.readFileSync(path.join(resourcesDir, 'icon.svg'), 'utf-8')
    const traySvg = fs.readFileSync(path.join(resourcesDir, 'tray-icon.svg'), 'utf-8')

    // 1. High-res app icon (512x512 PNG)
    const icon512 = await renderSvgToPng(iconSvg, 512)
    fs.writeFileSync(path.join(resourcesDir, 'icon.png'), icon512)

    // 2. Crisp HiDPI system tray icon (64x64 PNG)
    const tray64 = await renderSvgToPng(traySvg, 64)
    fs.writeFileSync(path.join(resourcesDir, 'tray-icon.png'), tray64)

    // 3. Multi-resolution Windows ICO (16..256)
    const icoSizes = [16, 24, 32, 48, 64, 128, 256]
    const icoEntries = []
    for (const size of icoSizes) {
      const source = size <= 24 ? traySvg : iconSvg
      const buffer = await renderSvgToPng(source, size)
      icoEntries.push({ size, buffer })
    }
    const icoBuffer = buildIcoFromPngs(icoEntries)
    fs.writeFileSync(path.join(resourcesDir, 'icon.ico'), icoBuffer)

    console.log(
      `Generated icons: icon.png (${icon512.length} B), tray-icon.png (${tray64.length} B), icon.ico (${icoBuffer.length} B, ${icoSizes.length} frames)`
    )
  } finally {
    win.destroy()
    app.quit()
  }
}

if (process.versions.electron) {
  runInsideElectron().catch((err) => {
    console.error(err)
    process.exit(1)
  })
} else {
  // Spawn local Electron binary to run this exact script
  const require = createRequire(import.meta.url)
  const electronBinary = require('electron')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const result = spawnSync(electronBinary, [fileURLToPath(import.meta.url)], {
    stdio: 'inherit',
    env
  })
  process.exit(result.status ?? 1)
}
