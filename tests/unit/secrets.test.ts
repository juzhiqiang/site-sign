import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElectronSecretCipher } from '../../src/main/storage/secrets'
const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
describe('asynchronous credential encryption', () => {
  const legacyAes2 = (): string => {
    const key = crypto.createHash('sha256').update('sitesign-local-cipher-v1').digest()
    const iv = Buffer.alloc(12, 1)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update('legacy-password', 'utf-8'), cipher.final()])
    return 'aes2:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }

  it.each(['missing', 'different', 'corrupt', 'unwritable'])(
    'decrypts old fixed-key aes2 with a %s installation key',
    async (state) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-legacy-key-'))
      dirs.push(dir)
      const keyPath = path.join(dir, '.local-key')
      if (state === 'different') fs.writeFileSync(keyPath, Buffer.alloc(32, 2))
      if (state === 'corrupt') fs.writeFileSync(keyPath, Buffer.from('broken'))
      if (state === 'unwritable') {
        const write = fs.writeFileSync.bind(fs)
        vi.spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
          if (args[0] === keyPath) throw new Error('key denied')
          write(...args)
        })
      }
      const cipher = createElectronSecretCipher(dir)
      expect(cipher.decrypt(legacyAes2())).toBe('legacy-password')
      expect(await cipher.decryptAsync!(legacyAes2())).toBe('legacy-password')
      if (state === 'corrupt' || state === 'unwritable')
        expect(() => cipher.encrypt('new-password')).toThrow()
    }
  )

  it('uses the legacy key only for decryption and preserves random-key aes2 encryption', () => {
    expect(createElectronSecretCipher().decrypt(legacyAes2())).toBe('legacy-password')
    expect(() => createElectronSecretCipher().encrypt('new-password')).toThrow()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-random-key-'))
    dirs.push(dir)
    const cipher = createElectronSecretCipher(dir)
    const encrypted = cipher.encrypt('new-password')
    expect(cipher.decrypt(encrypted)).toBe('new-password')
    expect(createElectronSecretCipher().decrypt.bind(null, encrypted)).toThrow()
  })
  it('uses asynchronous OS storage and decrypts its envelope', async () => {
    const backend = {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plain: string) => Buffer.from(plain),
      decryptStringAsync: async (encrypted: Buffer) => ({
        result: encrypted.toString(),
        shouldReEncrypt: false
      }),
      getSelectedStorageBackend: () => 'gnome_libsecret' as const
    }
    const cipher = createElectronSecretCipher(undefined, backend)
    const encoded = await cipher.encryptAsync!('secret')
    expect(encoded.startsWith('safe2:')).toBe(true)
    expect(await cipher.decryptAsync!(encoded)).toBe('secret')
  })
  it('refuses a fixed-key fallback when a local key cannot be created', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-key-'))
    dirs.push(dir)
    const cipher = createElectronSecretCipher(dir)
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw new Error('disk denied')
    })
    expect(() => cipher.encrypt('new-secret')).toThrow()
    expect(() => createElectronSecretCipher().encrypt('new-secret')).toThrow()
  })
})
