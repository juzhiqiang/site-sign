import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const resourcesDir = path.join(rootDir, 'resources')

/**
 * Encode raw RGBA pixel data (top-down) into a standard Windows 32-bit BGRA DIB
 * (BITMAPINFOHEADER + bottom-up BGRA XOR bitmap + 1-bit AND mask).
 * Required for maximum Win32 LoadImageW / taskbar / Explorer compatibility for < 256px frames.
 */
function buildBmpDibFromRgba(size, rgbaBuffer) {
  const headerSize = 40
  const xorRowStride = size * 4
  const xorSize = xorRowStride * size
  const andRowStride = Math.ceil(size / 32) * 4
  const andSize = andRowStride * size

  const buf = Buffer.alloc(headerSize + xorSize + andSize)
  buf.writeUInt32LE(headerSize, 0) // biSize
  buf.writeInt32LE(size, 4) // biWidth
  buf.writeInt32LE(size * 2, 8) // biHeight (doubled for XOR + AND masks)
  buf.writeUInt16LE(1, 12) // biPlanes
  buf.writeUInt16LE(32, 14) // biBitCount
  buf.writeUInt32LE(0, 16) // biCompression (BI_RGB)
  buf.writeUInt32LE(xorSize + andSize, 20) // biSizeImage

  // Bottom-up BGRA pixels
  let dstRowOffset = headerSize
  for (let y = size - 1; y >= 0; y -= 1) {
    const srcRowOffset = y * size * 4
    for (let x = 0; x < size; x += 1) {
      const si = srcRowOffset + x * 4
      const di = dstRowOffset + x * 4
      buf[di] = rgbaBuffer[si + 2] // B
      buf[di + 1] = rgbaBuffer[si + 1] // G
      buf[di + 2] = rgbaBuffer[si] // R
      buf[di + 3] = rgbaBuffer[si + 3] // A
    }
    dstRowOffset += xorRowStride
  }

  // Bottom-up 1-bit AND mask (bit=1 where alpha===0)
  const andBase = headerSize + xorSize
  for (let y = size - 1; y >= 0; y -= 1) {
    const dstY = size - 1 - y
    const srcRowOffset = y * size * 4
    const rowBase = andBase + dstY * andRowStride
    for (let x = 0; x < size; x += 1) {
      const alpha = rgbaBuffer[srcRowOffset + x * 4 + 3]
      if (alpha === 0) {
        const byteIndex = rowBase + (x >> 3)
        const bitMask = 0x80 >> (x & 7)
        buf[byteIndex] |= bitMask
      }
    }
  }

  return buf
}

/**
 * Pack icon entries (32-bit DIB for <256px, PNG for 256px) into a standard Windows .ico file.
 */
function buildIcoFromEntries(entries) {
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

  async function renderSvg(svgMarkup, size) {
    const result = await win.webContents.executeJavaScript(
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
          const pngBase64 = canvas.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '');
          const rgba = Array.from(ctx.getImageData(0, 0, size, size).data);
          return { pngBase64, rgba };
        } finally {
          URL.revokeObjectURL(url);
        }
      })()`,
      true
    )
    return {
      png: Buffer.from(result.pngBase64, 'base64'),
      rgba: Buffer.from(result.rgba)
    }
  }

  try {
    const iconSvg = fs.readFileSync(path.join(resourcesDir, 'icon.svg'), 'utf-8')
    const traySvg = fs.readFileSync(path.join(resourcesDir, 'tray-icon.svg'), 'utf-8')

    // 1. High-res app icon (512x512 PNG)
    const icon512 = (await renderSvg(iconSvg, 512)).png
    fs.writeFileSync(path.join(resourcesDir, 'icon.png'), icon512)

    // 2. Crisp HiDPI system tray icon (64x64 PNG)
    const tray64 = (await renderSvg(traySvg, 64)).png
    fs.writeFileSync(path.join(resourcesDir, 'tray-icon.png'), tray64)

    // 3. Standard multi-resolution Windows ICO (DIB BMP for <=128px, PNG for 256px)
    const icoSizes = [16, 24, 32, 48, 64, 128, 256]
    const icoEntries = []
    for (const size of icoSizes) {
      const source = size <= 32 ? traySvg : iconSvg
      const rendered = await renderSvg(source, size)
      const buffer = size >= 256 ? rendered.png : buildBmpDibFromRgba(size, rendered.rgba)
      icoEntries.push({ size, buffer })
    }
    const icoBuffer = buildIcoFromEntries(icoEntries)
    fs.writeFileSync(path.join(resourcesDir, 'icon.ico'), icoBuffer)

    console.log(
      `Generated icons: icon.png (${icon512.length} B), tray-icon.png (${tray64.length} B), icon.ico (${icoBuffer.length} B, ${icoSizes.length} frames: DIB+PNG)`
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
