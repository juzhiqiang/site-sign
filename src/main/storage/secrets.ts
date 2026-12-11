import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export interface SecretCipher {
  encrypt(plain: string): string
  decrypt(encoded: string): string
  encryptAsync?(plain: string): Promise<string>
  decryptAsync?(encoded: string): Promise<string>
}

interface AsyncSafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plain: string): Promise<Buffer>
  decryptStringAsync(encoded: Buffer): Promise<{ result: string; shouldReEncrypt?: boolean }>
  getSelectedStorageBackend?(): string
}

const LEGACY_FALLBACK_KEY = crypto.createHash('sha256').update('sitesign-local-cipher-v1').digest()

function loadOrCreateLocalKey(dataDir?: string): Buffer {
  if (!dataDir) {
    throw new Error('创建本机加密密钥需要数据目录')
  }
  const keyPath = path.join(dataDir, '.local-key')
  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath)
      if (existing.length === 32) {
        return existing
      }
      throw new Error('本机加密密钥损坏')
    }
    fs.mkdirSync(dataDir, { recursive: true })
    const generated = crypto.randomBytes(32)
    fs.writeFileSync(keyPath, generated, { mode: 0o600 })
    return generated
  } catch {
    throw new Error('无法读取或创建本机加密密钥，请检查数据目录权限')
  }
}

function aesEncryptWithKey(plain: string, key: Buffer, prefix: 'aes:' | 'aes2:'): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf-8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${prefix}${Buffer.concat([iv, tag, enc]).toString('base64')}`
}

function aesDecryptWithKey(payloadBase64: string, key: Buffer): string {
  const raw = Buffer.from(payloadBase64, 'base64')
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const enc = raw.subarray(28)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf-8')
}

export function createElectronSecretCipher(
  dataDir?: string,
  override?: AsyncSafeStorage
): SecretCipher {
  let cachedLocalKey: Buffer | null = null
  const getLocalKey = (): Buffer => {
    if (!cachedLocalKey) {
      cachedLocalKey = loadOrCreateLocalKey(dataDir)
    }
    return cachedLocalKey
  }

  const getSafeStorage = (): AsyncSafeStorage | undefined => {
    if (override) return override
    try {
      const electron = require('electron') as typeof import('electron')
      return electron.safeStorage
    } catch {
      return undefined
    }
  }
  const cipher: SecretCipher = {
    encrypt(plain: string): string {
      const key = getLocalKey()
      return aesEncryptWithKey(plain, key, 'aes2:')
    },
    decrypt(encoded: string): string {
      if (!encoded) return ''
      if (encoded.startsWith('safe:')) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { safeStorage } = require('electron') as typeof import('electron')
        return safeStorage.decryptString(Buffer.from(encoded.slice(5), 'base64'))
      }
      if (encoded.startsWith('aes2:')) {
        try {
          return aesDecryptWithKey(encoded.slice(5), getLocalKey())
        } catch {
          // Older releases labeled their fixed-key fallback as aes2 when a data directory existed.
          // This key remains a decryption-only compatibility path.
          return aesDecryptWithKey(encoded.slice(5), LEGACY_FALLBACK_KEY)
        }
      }
      if (encoded.startsWith('aes:')) {
        try {
          return aesDecryptWithKey(encoded.slice(4), getLocalKey())
        } catch {
          return aesDecryptWithKey(encoded.slice(4), LEGACY_FALLBACK_KEY)
        }
      }
      return ''
    },
    async encryptAsync(plain: string): Promise<string> {
      const storage = getSafeStorage()
      if (
        storage &&
        (await storage.isAsyncEncryptionAvailable()) &&
        storage.getSelectedStorageBackend?.() !== 'basic_text'
      ) {
        return 'safe2:' + (await storage.encryptStringAsync(plain)).toString('base64')
      }
      return cipher.encrypt(plain)
    },
    async decryptAsync(encoded: string): Promise<string> {
      if (encoded.startsWith('safe2:') || encoded.startsWith('safe:')) {
        const storage = getSafeStorage()
        if (!storage || !(await storage.isAsyncEncryptionAvailable()))
          throw new Error('系统凭证存储不可用')
        const prefixLength = encoded.startsWith('safe2:') ? 6 : 5
        const decrypted = await storage.decryptStringAsync(
          Buffer.from(encoded.slice(prefixLength), 'base64')
        )
        return decrypted.result
      }
      return cipher.decrypt(encoded)
    }
  }
  return cipher
}
