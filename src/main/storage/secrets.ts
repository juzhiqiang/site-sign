import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export interface SecretCipher {
  encrypt(plain: string): string
  decrypt(encoded: string): string
}

const LEGACY_FALLBACK_KEY = crypto.createHash('sha256').update('sitesign-local-cipher-v1').digest()

function loadOrCreateLocalKey(dataDir?: string): Buffer {
  if (!dataDir) {
    return LEGACY_FALLBACK_KEY
  }
  const keyPath = path.join(dataDir, '.local-key')
  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath)
      if (existing.length === 32) {
        return existing
      }
    }
    fs.mkdirSync(dataDir, { recursive: true })
    const generated = crypto.randomBytes(32)
    fs.writeFileSync(keyPath, generated, { mode: 0o600 })
    return generated
  } catch {
    return LEGACY_FALLBACK_KEY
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

export function createElectronSecretCipher(dataDir?: string): SecretCipher {
  let cachedLocalKey: Buffer | null = null
  const getLocalKey = (): Buffer => {
    if (!cachedLocalKey) {
      cachedLocalKey = loadOrCreateLocalKey(dataDir)
    }
    return cachedLocalKey
  }

  return {
    encrypt(plain: string): string {
      try {
        // Lazy require so unit tests outside Electron do not crash
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { safeStorage } = require('electron') as typeof import('electron')
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
          return `safe:${safeStorage.encryptString(plain).toString('base64')}`
        }
      } catch {
        // fallback below
      }
      const key = getLocalKey()
      return aesEncryptWithKey(plain, key, dataDir ? 'aes2:' : 'aes:')
    },
    decrypt(encoded: string): string {
      if (!encoded) return ''
      if (encoded.startsWith('safe:')) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { safeStorage } = require('electron') as typeof import('electron')
        return safeStorage.decryptString(Buffer.from(encoded.slice(5), 'base64'))
      }
      if (encoded.startsWith('aes2:')) {
        return aesDecryptWithKey(encoded.slice(5), getLocalKey())
      }
      if (encoded.startsWith('aes:')) {
        try {
          return aesDecryptWithKey(encoded.slice(4), getLocalKey())
        } catch {
          return aesDecryptWithKey(encoded.slice(4), LEGACY_FALLBACK_KEY)
        }
      }
      return ''
    }
  }
}
