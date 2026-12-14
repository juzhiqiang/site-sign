import fs from 'fs'
import fsPromises from 'fs/promises'
import path from 'path'

interface WriteQueue {
  generation: number
  tail: Promise<void>
}

const writeQueues = new Map<string, WriteQueue>()
type JsonValidator = (value: unknown) => boolean
const fileValidators = new Map<string, JsonValidator>()
/** Caches the exact last validated raw JSON string per path to skip redundant JSON.parse + recursive schema validation on unmodified files. */
const validatedRawCache = new Map<string, string>()
const pendingAsyncWrites = new Set<Promise<void>>()
const activeFlushes = new Set<unknown[]>()
const warnings: string[] = []
const retryDelays = [20, 50]
let warningHandler: ((message: string) => void) | undefined
let fileSequence = 0

export function setJsonStoreWarningHandler(handler: (message: string) => void): void {
  warningHandler = handler
}

/** Returns a copy of the latest 100 warnings, without JSON contents or raw error messages. */
export function getJsonStoreWarnings(): string[] {
  return [...warnings]
}

function warn(message: string): void {
  warnings.push(message)
  if (warnings.length > 100) warnings.shift()
  try {
    warningHandler?.(message)
  } catch {
    // A notification failure must not hide the original storage result/error.
  }
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? '未知错误'
}

function isMissing(error: unknown): boolean {
  return errorCode(error) === 'ENOENT'
}

function queueKey(filePath: string): string {
  const absolute = path.resolve(filePath)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function invalidateQueuedWrites(filePath: string): void {
  const queue = writeQueues.get(queueKey(filePath))
  if (queue) queue.generation++
}

function temporaryPath(filePath: string): string {
  return `${filePath}.${process.pid}.${Date.now()}.${++fileSequence}.tmp`
}

function corruptPath(filePath: string): string {
  return `${filePath}.corrupt-${Date.now()}-${process.pid}-${++fileSequence}`
}

function cleanTemporarySync(filePath: string): void {
  try {
    fs.unlinkSync(filePath)
  } catch (error) {
    if (!isMissing(error)) warn(`JSON 临时文件清理失败：${filePath}（${errorCode(error)}）`)
  }
}

async function cleanTemporary(filePath: string): Promise<void> {
  try {
    await fsPromises.unlink(filePath)
  } catch (error) {
    if (!isMissing(error)) warn(`JSON 临时文件清理失败：${filePath}（${errorCode(error)}）`)
  }
}

export function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

function parseValidatedJson<T>(raw: string, validator?: JsonValidator): T {
  const value: unknown = JSON.parse(raw)
  if (validator && !validator(value)) throw new TypeError('JSON 数据结构无效')
  return value as T
}

function isolateCorrupt(filePath: string): boolean {
  const isolated = corruptPath(filePath)
  try {
    invalidateQueuedWrites(filePath)
    validatedRawCache.delete(queueKey(filePath))
    fs.renameSync(filePath, isolated)
  } catch (error) {
    warn(`JSON 损坏文件隔离失败：${filePath}（${errorCode(error)}）`)
    return false
  }
  warn(`JSON 损坏文件已隔离保留：${isolated}`)
  return true
}

function restoreBackup<T>(filePath: string, fallback: T, validator?: JsonValidator): T {
  let raw: string
  let recovered: T
  try {
    raw = fs.readFileSync(`${filePath}.bak`, 'utf-8')
  } catch (error) {
    if (!isMissing(error)) warn(`JSON 备份读取失败：${filePath}.bak（${errorCode(error)}）`)
    return fallback
  }
  try {
    recovered = parseValidatedJson<T>(raw, validator)
  } catch {
    warn(`JSON 备份损坏，无法恢复：${filePath}.bak`)
    isolateCorrupt(`${filePath}.bak`)
    return fallback
  }
  try {
    invalidateQueuedWrites(filePath)
    writeSerializedSync(filePath, raw, true)
    warn(`JSON 文件已从备份恢复：${filePath}`)
    return recovered
  } catch (error) {
    warn(`JSON 备份恢复失败：${filePath}（${errorCode(error)}）`)
    return fallback
  }
}

export function readJsonFile<T>(filePath: string, fallback: T, validate?: JsonValidator): T {
  const absolute = path.resolve(filePath)
  const key = queueKey(absolute)
  if (validate) fileValidators.set(key, validate)
  const validator = validate ?? fileValidators.get(key)
  let raw: string
  try {
    raw = fs.readFileSync(absolute, 'utf-8')
  } catch (error) {
    if (isMissing(error)) return restoreBackup(absolute, fallback, validator)
    warn(`JSON 文件读取失败：${absolute}（${errorCode(error)}）`)
    return fallback
  }
  try {
    const parsed = parseValidatedJson<T>(raw, validator)
    validatedRawCache.set(key, raw)
    return parsed
  } catch {
    if (!isolateCorrupt(absolute)) return fallback
    return restoreBackup(absolute, fallback, validator)
  }
}

function serialize<T>(data: T, compact: boolean): string {
  const serialized = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)
  if (serialized === undefined) throw new TypeError('数据无法序列化为 JSON')
  return serialized
}

/** Undefined means absent, null means corrupt; valid JSON is kept verbatim for backup. */
function validPrevious(filePath: string, raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined
  const key = queueKey(filePath)
  if (validatedRawCache.get(key) === raw) return raw
  try {
    parseValidatedJson(raw, fileValidators.get(key))
    validatedRawCache.set(key, raw)
    return raw
  } catch {
    return null
  }
}

/** No await may separate the caller's generation check from these final renames. */
function commitPrepared(
  filePath: string,
  tmpPath: string,
  backupTmpPath: string | undefined,
  corrupt: boolean,
  committedSerialized?: string
): void {
  let isolated: string | undefined
  try {
    if (backupTmpPath) fs.renameSync(backupTmpPath, `${filePath}.bak`)
    if (corrupt) {
      const target = corruptPath(filePath)
      fs.renameSync(filePath, target)
      isolated = target
    }
    fs.renameSync(tmpPath, filePath)
    const key = queueKey(filePath)
    if (committedSerialized !== undefined) {
      validatedRawCache.set(key, committedSerialized)
    } else {
      validatedRawCache.delete(key)
    }
  } finally {
    if (isolated) warn(`JSON 损坏文件已隔离保留：${isolated}`)
  }
}

function writeSerializedSync(
  filePath: string,
  serialized: string,
  trustedSchema: boolean = false
): void {
  const tmpPath = temporaryPath(filePath)
  let backupTmpPath: string | undefined
  try {
    ensureDir(path.dirname(filePath))
    fs.writeFileSync(tmpPath, serialized, 'utf-8')
    let previous: string | undefined
    try {
      previous = fs.readFileSync(filePath, 'utf-8')
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    const valid = validPrevious(filePath, previous)
    if (valid !== undefined && valid !== null) {
      backupTmpPath = temporaryPath(`${filePath}.bak`)
      fs.writeFileSync(backupTmpPath, valid, 'utf-8')
    }
    const cacheable = trustedSchema || !fileValidators.has(queueKey(filePath))
    commitPrepared(filePath, tmpPath, backupTmpPath, valid === null, cacheable ? serialized : undefined)
  } finally {
    cleanTemporarySync(tmpPath)
    if (backupTmpPath) cleanTemporarySync(backupTmpPath)
  }
}

export function writeJsonAtomic<T>(
  filePath: string,
  data: T,
  compact: boolean = false,
  trustedSchema: boolean = false
): void {
  const absolute = path.resolve(filePath)
  try {
    const serialized = serialize(data, compact)
    invalidateQueuedWrites(absolute)
    writeSerializedSync(absolute, serialized, trustedSchema)
  } catch (error) {
    warn(`JSON 文件写入失败：${absolute}（${errorCode(error)}）`)
    throw error
  }
}

async function writePreparedAsync(
  filePath: string,
  serialized: string,
  isCurrent: () => boolean,
  trustedSchema: boolean = false
): Promise<void> {
  const tmpPath = temporaryPath(filePath)
  let backupTmpPath: string | undefined
  try {
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true })
    if (!isCurrent()) return
    await fsPromises.writeFile(tmpPath, serialized, 'utf-8')
    if (!isCurrent()) return
    let previous: string | undefined
    try {
      previous = await fsPromises.readFile(filePath, 'utf-8')
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    if (!isCurrent()) return
    const valid = validPrevious(filePath, previous)
    if (valid !== undefined && valid !== null) {
      backupTmpPath = temporaryPath(`${filePath}.bak`)
      await fsPromises.writeFile(backupTmpPath, valid, 'utf-8')
    }
    // Async filesystem rename can still be in flight when a later sync write runs.
    // Stage all bytes asynchronously, then check and rename synchronously as one commit.
    if (!isCurrent()) return
    const cacheable = trustedSchema || !fileValidators.has(queueKey(filePath))
    commitPrepared(
      filePath,
      tmpPath,
      backupTmpPath,
      valid === null,
      cacheable ? serialized : undefined
    )
  } finally {
    await cleanTemporary(tmpPath)
    if (backupTmpPath) await cleanTemporary(backupTmpPath)
  }
}

async function writeWithRetries(
  filePath: string,
  serialized: string,
  isCurrent: () => boolean,
  trustedSchema: boolean = false
): Promise<void> {
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    if (!isCurrent()) return
    try {
      await writePreparedAsync(filePath, serialized, isCurrent, trustedSchema)
      return
    } catch (error) {
      if (isCurrent() && attempt < retryDelays.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelays[attempt]))
        if (isCurrent()) continue
      }
      // Supersession prevents another write attempt, but cannot hide an observed disk error.
      warn(`JSON 文件写入失败（尝试 ${attempt + 1} 次）：${filePath}（${errorCode(error)}）`)
      throw error
    }
  }
}

/** Stages bytes asynchronously and serializes writes per path; sync writes supersede older work. */
export function writeJsonAtomicAsync<T>(
  filePath: string,
  data: T,
  compact: boolean = false,
  trustedSchema: boolean = false
): Promise<void> {
  const absolute = path.resolve(filePath)
  let serialized: string
  try {
    serialized = serialize(data, compact)
  } catch (error) {
    warn(`JSON 数据序列化失败：${absolute}（${errorCode(error)}）`)
    return Promise.reject(error)
  }
  const key = queueKey(absolute)
  let queue = writeQueues.get(key)
  if (!queue) {
    queue = { generation: 0, tail: Promise.resolve() }
    writeQueues.set(key, queue)
  }
  const currentQueue = queue
  const generation = queue.generation
  const next = queue.tail
    .catch(() => {})
    .then(() =>
      writeWithRetries(
        absolute,
        serialized,
        () => currentQueue.generation === generation,
        trustedSchema
      )
    )
  queue.tail = next
  pendingAsyncWrites.add(next)
  const release = (): void => {
    pendingAsyncWrites.delete(next)
    if (currentQueue.tail === next) writeQueues.delete(key)
  }
  // Observe rejection for queue bookkeeping, while returning the original rejecting promise.
  void next.then(release, (error: unknown) => {
    for (const failures of activeFlushes) failures.push(error)
    release()
  })
  return next
}

/** Drains current writes and any writes queued during the drain, then reports failures together. */
export async function flushPendingJsonWrites(): Promise<void> {
  const failures: unknown[] = []
  activeFlushes.add(failures)
  try {
    while (pendingAsyncWrites.size > 0) {
      await Promise.allSettled([...pendingAsyncWrites])
    }
  } finally {
    activeFlushes.delete(failures)
  }
  if (failures.length > 0) throw new AggregateError(failures, 'JSON 待写入操作失败')
}
