import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElectronSecretCipher } from '../../src/main/storage/secrets'
const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
describe('asynchronous credential encryption', () => {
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
