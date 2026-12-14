import fs from 'fs'
import fsPromises from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as jsonStore from '../../src/main/storage/json-store'

let dir: string
let file: string
const diskError = (code = 'EIO'): NodeJS.ErrnoException =>
  Object.assign(new Error('injected disk failure'), { code })

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function temporaryFiles(): string[] {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))
}

function corruptFiles(): string[] {
  return fs.readdirSync(dir).filter((name) => name.startsWith('state.json.corrupt-'))
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-json-'))
  file = path.join(dir, 'state.json')
})

afterEach(async () => {
  vi.restoreAllMocks()
  if ('flushPendingJsonWrites' in jsonStore) {
    await jsonStore.flushPendingJsonWrites().catch(() => {})
    jsonStore.setJsonStoreWarningHandler(() => {})
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('JSON atomic storage', () => {
  it('returns the fallback without warning on the first missing file', () => {
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    const fallback = { initial: true }
    expect(jsonStore.readJsonFile(file, fallback)).toBe(fallback)
    expect(handler).not.toHaveBeenCalled()
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it.each([false, null, 0, [], { saved: true }])('reads valid JSON %j', (value) => {
    fs.writeFileSync(file, JSON.stringify(value))
    expect(jsonStore.readJsonFile(file, 'fallback')).toEqual(value)
  })

  const stringList = (value: unknown): boolean =>
    Array.isArray(value) && value.every((item) => typeof item === 'string')

  it.each([{}, null, ['valid', 3]])(
    'isolates wrong-shaped JSON %j and restores a schema-valid backup',
    (value) => {
      fs.writeFileSync(file, JSON.stringify(value))
      fs.writeFileSync(file + '.bak', '["restored"]')
      expect(jsonStore.readJsonFile(file, [] as string[], stringList)).toEqual(['restored'])
      expect(corruptFiles()).toHaveLength(1)
      expect(fs.readFileSync(path.join(dir, corruptFiles()[0]), 'utf-8')).toBe(
        JSON.stringify(value)
      )
      expect(fs.readFileSync(file + '.bak', 'utf-8')).toBe('["restored"]')
    }
  )

  it('isolates wrong-shaped backups and retains both pieces of evidence when recovery is impossible', () => {
    fs.writeFileSync(file, '{}')
    fs.writeFileSync(file + '.bak', 'null')
    const fallback: string[] = []
    expect(jsonStore.readJsonFile(file, fallback, stringList)).toBe(fallback)
    expect(corruptFiles()).toHaveLength(1)
    const backups = fs.readdirSync(dir).filter((name) => name.startsWith('state.json.bak.corrupt-'))
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, backups[0]), 'utf-8')).toBe('null')
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(file + '.bak')).toBe(false)
  })

  it.each(['sync', 'async'])(
    'protects a valid backup from wrong-shaped previous data on %s writes',
    async (mode) => {
      jsonStore.readJsonFile(file, [] as string[], stringList)
      fs.writeFileSync(file, '{}')
      fs.writeFileSync(file + '.bak', '["retained"]')
      if (mode === 'sync') jsonStore.writeJsonAtomic(file, ['fresh'])
      else await jsonStore.writeJsonAtomicAsync(file, ['fresh'])
      expect(fs.readFileSync(file + '.bak', 'utf-8')).toBe('["retained"]')
      expect(corruptFiles()).toHaveLength(1)
      expect(jsonStore.readJsonFile(file, [] as string[], stringList)).toEqual(['fresh'])
    }
  )

  it('preserves directory creation and compact/default serialization interfaces', async () => {
    const nested = path.join(dir, 'nested', 'state.json')
    jsonStore.ensureDir(path.dirname(nested))
    jsonStore.ensureDir(path.dirname(nested))
    jsonStore.writeJsonAtomic(nested, { a: 1 })
    expect(fs.readFileSync(nested, 'utf-8')).toBe('{\n  "a": 1\n}')
    await jsonStore.writeJsonAtomicAsync(nested, { a: 2 }, true)
    expect(fs.readFileSync(nested, 'utf-8')).toBe('{"a":2}')
  })

  it('atomically backs up only the previous valid sync snapshot', () => {
    const rename = vi.spyOn(fs, 'renameSync')
    const copy = vi.spyOn(fs, 'copyFileSync')
    jsonStore.writeJsonAtomic(file, { revision: 1 })
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
    jsonStore.writeJsonAtomic(file, { revision: 2 })
    jsonStore.writeJsonAtomic(file, { revision: 3 })
    expect(jsonStore.readJsonFile(`${file}.bak`, null)).toEqual({ revision: 2 })
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 3 })
    expect(
      rename.mock.calls.some(
        ([source, target]) => String(source).endsWith('.tmp') && target === `${file}.bak`
      )
    ).toBe(true)
    expect(copy).not.toHaveBeenCalled()
    expect(temporaryFiles()).toEqual([])
  })

  it('serializes async writes and snapshots input when enqueued', async () => {
    const data = { revision: 1 }
    const first = jsonStore.writeJsonAtomicAsync(file, data)
    data.revision = 99
    const second = jsonStore.writeJsonAtomicAsync(file, { revision: 2 })
    const third = jsonStore.writeJsonAtomicAsync(file, { revision: 3 })
    await first
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 1 })
    await Promise.all([second, third])
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 3 })
    expect(jsonStore.readJsonFile(`${file}.bak`, null)).toEqual({ revision: 2 })
    expect(temporaryFiles()).toEqual([])
  })

  it('propagates sync rename failure without copying or damaging the main file', () => {
    fs.writeFileSync(file, '{"revision":1}')
    const realRename = fs.renameSync.bind(fs)
    const failure = diskError('EBUSY')
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (target === file) throw failure
      return realRename(source, target)
    })
    const copy = vi.spyOn(fs, 'copyFileSync')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(() => jsonStore.writeJsonAtomic(file, { revision: 2 })).toThrow(failure)
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"revision":1}')
    expect(copy).not.toHaveBeenCalled()
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('EBUSY'))
    expect(temporaryFiles()).toEqual([])
  })

  it('retries transient async disk errors exactly after 20/50ms', async () => {
    const write = vi
      .spyOn(fsPromises, 'writeFile')
      .mockRejectedValueOnce(diskError('EBUSY'))
      .mockRejectedValueOnce(diskError('EPERM'))
    const timeout = vi.spyOn(globalThis, 'setTimeout')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    await jsonStore.writeJsonAtomicAsync(file, { saved: true })
    expect(write).toHaveBeenCalledTimes(3)
    expect(timeout.mock.calls.map((call) => call[1])).toEqual([20, 50])
    expect(jsonStore.readJsonFile(file, null)).toEqual({ saved: true })
    expect(handler).not.toHaveBeenCalled()
    expect(temporaryFiles()).toEqual([])
  })

  it('rejects the final async error, warns, and cleans partially written temp files', async () => {
    fs.writeFileSync(file, '{"old":true}')
    const failure = diskError('ENOSPC')
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    const write = vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (...args) => {
      await realWrite(...args)
      throw failure
    })
    const copy = vi.spyOn(fsPromises, 'copyFile')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    await expect(jsonStore.writeJsonAtomicAsync(file, { fresh: true })).rejects.toBe(failure)
    expect(write).toHaveBeenCalledTimes(3)
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('ENOSPC'))
    expect(copy).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"old":true}')
    expect(temporaryFiles()).toEqual([])
  })

  it('does not poison a path queue after a failed write', async () => {
    const failure = diskError('EACCES')
    vi.spyOn(fsPromises, 'mkdir')
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
    const failed = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    const rejection = expect(failed).rejects.toBe(failure)
    const saved = jsonStore.writeJsonAtomicAsync(file, { revision: 2 })
    await rejection
    await saved
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
    await jsonStore.flushPendingJsonWrites()
  })

  it.each(['main', 'backup'])(
    'retries %s rename failures without a copy fallback',
    async (target) => {
      fs.writeFileSync(file, '{"revision":1}')
      const failure = diskError('EPERM')
      const realRename = fs.renameSync.bind(fs)
      let failedRenames = 0
      vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (destination === (target === 'main' ? file : `${file}.bak`)) {
          failedRenames++
          throw failure
        }
        return realRename(source, destination)
      })
      const syncCopy = vi.spyOn(fs, 'copyFileSync')
      const asyncCopy = vi.spyOn(fsPromises, 'copyFile')
      await expect(jsonStore.writeJsonAtomicAsync(file, { revision: 2 })).rejects.toBe(failure)
      expect(failedRenames).toBe(3)
      expect(fs.readFileSync(file, 'utf-8')).toBe('{"revision":1}')
      expect(syncCopy).not.toHaveBeenCalled()
      expect(asyncCopy).not.toHaveBeenCalled()
      expect(temporaryFiles()).toEqual([])
    }
  )

  it('isolates corrupt main data and restores a valid backup atomically with warnings', () => {
    fs.writeFileSync(file, '{broken-secret')
    fs.writeFileSync(`${file}.bak`, '{"restored":true}')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(jsonStore.readJsonFile(file, null)).toEqual({ restored: true })
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"restored":true}')
    expect(fs.readFileSync(`${file}.bak`, 'utf-8')).toBe('{"restored":true}')
    expect(corruptFiles()).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, corruptFiles()[0]), 'utf-8')).toBe('{broken-secret')
    expect(handler.mock.calls.flat().join(' ')).toContain('恢复')
    expect(handler.mock.calls.flat().join(' ')).not.toContain('broken-secret')
    expect(temporaryFiles()).toEqual([])
  })

  it.each(['{broken', '', '  \n'])('isolates corrupt JSON %j without a backup', (raw) => {
    fs.writeFileSync(file, raw)
    expect(jsonStore.readJsonFile(file, 'fallback')).toBe('fallback')
    expect(fs.existsSync(file)).toBe(false)
    expect(corruptFiles()).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, corruptFiles()[0]), 'utf-8')).toBe(raw)
  })

  it('recovers a missing primary from backup and warns', () => {
    fs.writeFileSync(`${file}.bak`, '{"backup":true}')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(jsonStore.readJsonFile(file, null)).toEqual({ backup: true })
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"backup":true}')
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('恢复'))
  })

  it('isolates an invalid backup and keeps corrupt evidence when neither is usable', () => {
    fs.writeFileSync(file, '{broken-main')
    fs.writeFileSync(`${file}.bak`, '{broken-backup')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(jsonStore.readJsonFile(file, 'fallback')).toBe('fallback')
    const backups = fs.readdirSync(dir).filter((name) => name.startsWith('state.json.bak.corrupt-'))
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, backups[0]), 'utf-8')).toBe('{broken-backup')
    expect(corruptFiles()).toHaveLength(1)
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('备份'))
  })

  it('does not overwrite corrupt data if quarantine rename fails', () => {
    fs.writeFileSync(file, '{broken')
    fs.writeFileSync(`${file}.bak`, '{"backup":true}')
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw diskError('EACCES')
    })
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(jsonStore.readJsonFile(file, 'fallback')).toBe('fallback')
    expect(fs.readFileSync(file, 'utf-8')).toBe('{broken')
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('EACCES'))
  })

  it('reports restoration failure and retains backup/evidence without temp files', () => {
    fs.writeFileSync(file, '{broken')
    fs.writeFileSync(`${file}.bak`, '{"backup":true}')
    const realRename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (destination === file) throw diskError('EIO')
      return realRename(source, destination)
    })
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(jsonStore.readJsonFile(file, 'fallback')).toBe('fallback')
    expect(corruptFiles()).toHaveLength(1)
    expect(fs.readFileSync(`${file}.bak`, 'utf-8')).toBe('{"backup":true}')
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('恢复失败'))
    expect(temporaryFiles()).toEqual([])
  })

  it('reports read permission errors without mistaking a valid file for corrupt JSON', () => {
    fs.writeFileSync(file, '{"valid":true}')
    const realRead = fs.readFileSync.bind(fs)
    vi.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      if (args[0] === file) throw diskError('EACCES')
      return realRead(...args)
    })
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    expect(jsonStore.readJsonFile(file, 'fallback')).toBe('fallback')
    expect(corruptFiles()).toEqual([])
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('EACCES'))
  })

  it.each(['sync', 'async'])(
    'preserves corrupt main and existing valid backup on %s write',
    async (mode) => {
      fs.writeFileSync(file, '{broken')
      fs.writeFileSync(`${file}.bak`, '{"previous":true}')
      if (mode === 'sync') jsonStore.writeJsonAtomic(file, { fresh: true })
      else await jsonStore.writeJsonAtomicAsync(file, { fresh: true })
      expect(jsonStore.readJsonFile(file, null)).toEqual({ fresh: true })
      expect(jsonStore.readJsonFile(`${file}.bak`, null)).toEqual({ previous: true })
      expect(corruptFiles()).toHaveLength(1)
      expect(temporaryFiles()).toEqual([])
    }
  )

  it('invalidates queued async snapshots after a later sync write, including normalized paths', async () => {
    const alias = path.join(dir, 'nested', '..', 'state.json')
    const old = jsonStore.writeJsonAtomicAsync(alias, { revision: 1 })
    jsonStore.writeJsonAtomic(file, { revision: 2 })
    await old
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
    expect(temporaryFiles()).toEqual([])
  })

  it('prevents an in-flight async temp write from overwriting a later sync write', async () => {
    const started = deferred()
    const release = deferred()
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    vi.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      return realWrite(...args)
    })
    const old = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    await started.promise
    jsonStore.writeJsonAtomic(file, { revision: 2 })
    const newest = jsonStore.writeJsonAtomicAsync(file, { revision: 3 })
    release.resolve()
    await Promise.all([old, newest])
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 3 })
    expect(jsonStore.readJsonFile(`${file}.bak`, null)).toEqual({ revision: 2 })
    expect(temporaryFiles()).toEqual([])
  })

  it('reports disk failure on a superseded async write without retrying over the sync result', async () => {
    const started = deferred()
    const release = deferred()
    const failure = diskError('EIO')
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    vi.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      throw failure
    })
    const old = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    await started.promise
    jsonStore.writeJsonAtomic(file, { revision: 2 })
    release.resolve()
    await expect(old).rejects.toBe(failure)
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('EIO'))
    await jsonStore.flushPendingJsonWrites()
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
  })

  it('protects both main and backup from stale async backup staging', async () => {
    fs.writeFileSync(file, '{"revision":0}')
    const started = deferred()
    const release = deferred()
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (...args) => {
      if (String(args[0]).startsWith(`${file}.bak.`)) {
        started.resolve()
        await release.promise
      }
      return realWrite(...args)
    })
    const old = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    await started.promise
    jsonStore.writeJsonAtomic(file, { revision: 2 })
    jsonStore.writeJsonAtomic(file, { revision: 3 })
    release.resolve()
    await old
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 3 })
    expect(jsonStore.readJsonFile(`${file}.bak`, null)).toEqual({ revision: 2 })
    expect(temporaryFiles()).toEqual([])
  })

  it('preserves a disk rejection when sync invalidation occurs during the retry delay', async () => {
    const scheduled = deferred()
    const release = deferred()
    const failure = diskError('EIO')
    vi.spyOn(fsPromises, 'writeFile').mockRejectedValueOnce(failure)
    const realTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce((callback, _delay, ...args) => {
      scheduled.resolve()
      return realTimeout(() => {
        void release.promise.then(() => callback(...args))
      }, 0)
    })
    const old = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    await scheduled.promise
    jsonStore.writeJsonAtomic(file, { revision: 2 })
    release.resolve()
    await expect(old).rejects.toBe(failure)
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
    expect(temporaryFiles()).toEqual([])
  })

  it('fences queued snapshots even if a newer sync disk write fails', async () => {
    fs.writeFileSync(file, '{"revision":0}')
    const old = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    const failure = diskError('ENOSPC')
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw failure
    })
    expect(() => jsonStore.writeJsonAtomic(file, { revision: 2 })).toThrow(failure)
    await old
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 0 })
    expect(temporaryFiles()).toEqual([])
  })

  it('backup restoration fences earlier queued async snapshots', async () => {
    fs.writeFileSync(file, '{broken')
    fs.writeFileSync(`${file}.bak`, '{"revision":2}')
    const old = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
    await old
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
    expect(corruptFiles()).toHaveLength(1)
  })

  it('flush waits for all paths and writes enqueued while it is waiting', async () => {
    expect(jsonStore.flushPendingJsonWrites).toBeTypeOf('function')
    const started = deferred()
    const release = deferred()
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    vi.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      return realWrite(...args)
    })
    const first = jsonStore.writeJsonAtomicAsync(file, { revision: 1 })
    await started.promise
    let flushed = false
    const flush = jsonStore.flushPendingJsonWrites().then(() => {
      flushed = true
    })
    const second = jsonStore.writeJsonAtomicAsync(file, { revision: 2 })
    const other = path.join(dir, 'other.json')
    const third = jsonStore.writeJsonAtomicAsync(other, { revision: 3 })
    await Promise.resolve()
    expect(flushed).toBe(false)
    release.resolve()
    await flush
    expect(jsonStore.readJsonFile(file, null)).toEqual({ revision: 2 })
    expect(jsonStore.readJsonFile(other, null)).toEqual({ revision: 3 })
    await Promise.all([first, second, third])
    expect(temporaryFiles()).toEqual([])
    await jsonStore.flushPendingJsonWrites()
  })

  it('flush drains other paths before rejecting an in-flight write failure', async () => {
    expect(jsonStore.flushPendingJsonWrites).toBeTypeOf('function')
    const started = deferred()
    const release = deferred()
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    const failure = diskError('ENOSPC')
    vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (...args) => {
      if (String(args[0]).startsWith(file)) throw failure
      started.resolve()
      await release.promise
      return realWrite(...args)
    })
    const failed = jsonStore.writeJsonAtomicAsync(file, { saved: false })
    const rejection = expect(failed).rejects.toBe(failure)
    const other = path.join(dir, 'other.json')
    const saved = jsonStore.writeJsonAtomicAsync(other, { saved: true })
    await started.promise
    let flushed = false
    const flush = jsonStore.flushPendingJsonWrites().finally(() => {
      flushed = true
    })
    const flushRejection = expect(flush).rejects.toThrow()
    await rejection
    expect(flushed).toBe(false)
    release.resolve()
    await saved
    await flushRejection
    expect(jsonStore.readJsonFile(other, null)).toEqual({ saved: true })
    await jsonStore.flushPendingJsonWrites()
  })

  it('keeps warnings readable as copies and does not let a throwing handler mask disk errors', async () => {
    const failure = diskError('ENOSPC')
    vi.spyOn(fsPromises, 'writeFile').mockRejectedValue(failure)
    jsonStore.setJsonStoreWarningHandler(() => {
      throw new Error('handler failed')
    })
    await expect(jsonStore.writeJsonAtomicAsync(file, { saved: false })).rejects.toBe(failure)
    const warnings = jsonStore.getJsonStoreWarnings()
    expect(warnings.some((warning) => warning.includes('ENOSPC'))).toBe(true)
    warnings.length = 0
    expect(jsonStore.getJsonStoreWarnings().length).toBeGreaterThan(0)
  })

  it('all active flushes report a newly enqueued failure that finishes before their first batch', async () => {
    const started = deferred()
    const release = deferred()
    const failure = diskError('ENOSPC')
    const failedFile = path.join(dir, 'failed.json')
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (...args) => {
      if (String(args[0]).startsWith(failedFile)) throw failure
      if (String(args[0]).startsWith(file)) {
        started.resolve()
        await release.promise
      }
      return realWrite(...args)
    })
    const held = jsonStore.writeJsonAtomicAsync(file, { held: true })
    await started.promise
    const firstFlush = jsonStore.flushPendingJsonWrites().catch((error: unknown) => error)
    const secondFlush = jsonStore.flushPendingJsonWrites().catch((error: unknown) => error)
    await expect(jsonStore.writeJsonAtomicAsync(failedFile, { saved: false })).rejects.toBe(failure)
    release.resolve()
    await held
    for (const result of await Promise.all([firstFlush, secondFlush])) {
      expect(result).toBeInstanceOf(AggregateError)
      expect((result as AggregateError).errors).toEqual([failure])
    }
    await jsonStore.flushPendingJsonWrites()
  })

  it('cleans partially written sync temp files and keeps the original disk error', () => {
    fs.writeFileSync(file, '{"old":true}')
    const realWrite = fs.writeFileSync.bind(fs)
    const failure = diskError('ENOSPC')
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((...args) => {
      realWrite(...args)
      throw failure
    })
    expect(() => jsonStore.writeJsonAtomic(file, { fresh: true })).toThrow(failure)
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"old":true}')
    expect(temporaryFiles()).toEqual([])
  })

  it('warns about an unremovable temp file without hiding the write failure or retaining a queue', async () => {
    const failure = diskError('ENOSPC')
    const realWrite = fsPromises.writeFile.bind(fsPromises)
    vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (...args) => {
      await realWrite(...args)
      throw failure
    })
    vi.spyOn(fsPromises, 'unlink').mockRejectedValue(diskError('EACCES'))
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    await expect(jsonStore.writeJsonAtomicAsync(file, { saved: false })).rejects.toBe(failure)
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('清理失败'))
    expect(temporaryFiles()).toHaveLength(3)
    await jsonStore.flushPendingJsonWrites()
  })

  it('rejects non-serializable async data with a warning before touching disk', async () => {
    const handler = vi.fn()
    jsonStore.setJsonStoreWarningHandler(handler)
    await expect(jsonStore.writeJsonAtomicAsync(file, undefined)).rejects.toThrow(TypeError)
    expect(handler).toHaveBeenCalledWith(expect.stringContaining('序列化失败'))
    expect(fs.readdirSync(dir)).toEqual([])
    await jsonStore.flushPendingJsonWrites()
  })

  it('bounds warning retention and replaces the warning handler', () => {
    const previous = vi.fn()
    const current = vi.fn()
    jsonStore.setJsonStoreWarningHandler(previous)
    jsonStore.setJsonStoreWarningHandler(current)
    for (let i = 0; i < 105; i++) {
      fs.writeFileSync(file, '{broken')
      expect(jsonStore.readJsonFile(file, null)).toBeNull()
    }
    expect(previous).not.toHaveBeenCalled()
    expect(current).toHaveBeenCalledTimes(105)
    expect(jsonStore.getJsonStoreWarnings()).toHaveLength(100)
    expect(corruptFiles()).toHaveLength(105)
  })

  it('skips redundant previous-file validation for trusted unmodified writes while still catching external corruption', async () => {
    const validator = vi.fn(stringList)
    jsonStore.readJsonFile(file, [] as string[], validator)
    jsonStore.writeJsonAtomic(file, ['v1'], true, true)
    await jsonStore.writeJsonAtomicAsync(file, ['v2'], true, true)
    await jsonStore.writeJsonAtomicAsync(file, ['v3'], true, true)
    expect(validator).not.toHaveBeenCalled()
    expect(jsonStore.readJsonFile(`${file}.bak`, [] as string[], validator)).toEqual(['v2'])

    // External corruption must bypass the validated raw cache and trigger full validation + isolation
    validator.mockClear()
    fs.writeFileSync(file, '{"corrupted":true}')
    await jsonStore.writeJsonAtomicAsync(file, ['v4'], true, true)
    expect(validator).toHaveBeenCalledTimes(1)
    expect(corruptFiles()).toHaveLength(1)
    expect(jsonStore.readJsonFile(`${file}.bak`, null)).toEqual(['v2'])
    expect(jsonStore.readJsonFile(file, null)).toEqual(['v4'])
  })
})
