import fs from 'fs'
import fsPromises from 'fs/promises'
import path from 'path'

const pendingAsyncWrites = new Map<string, Promise<void>>()
let asyncWriteSeq = 0

export function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

export function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback
    const raw = fs.readFileSync(filePath, 'utf-8')
    if (!raw.trim()) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeJsonAtomic<T>(filePath: string, data: T, compact: boolean = false): void {
  ensureDir(path.dirname(filePath))
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++asyncWriteSeq}.tmp`
  const serialized = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)
  fs.writeFileSync(tmpPath, serialized, 'utf-8')
  try {
    fs.renameSync(tmpPath, filePath)
  } catch {
    // Windows fallback if destination is briefly held
    fs.copyFileSync(tmpPath, filePath)
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // ignore cleanup error
    }
  }
}

/** Non-blocking serialized atomic JSON write to keep Electron main event loop responsive */
export function writeJsonAtomicAsync<T>(
  filePath: string,
  data: T,
  compact: boolean = false
): Promise<void> {
  const serialized = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)
  const prev = pendingAsyncWrites.get(filePath) ?? Promise.resolve()
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fsPromises.mkdir(path.dirname(filePath), { recursive: true })
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++asyncWriteSeq}.tmp`
      await fsPromises.writeFile(tmpPath, serialized, 'utf-8')
      try {
        await fsPromises.rename(tmpPath, filePath)
      } catch {
        await fsPromises.copyFile(tmpPath, filePath)
        await fsPromises.unlink(tmpPath).catch(() => {})
      }
    })
    .catch(() => {
      // ignore transient disk write errors
    })
  pendingAsyncWrites.set(filePath, next)
  return next
}
