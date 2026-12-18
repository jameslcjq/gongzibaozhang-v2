// 同步载荷的加密封装与完整性校验（方案 3.1）。
//
// payload.enc = iv(12) || authTag(16) || ciphertext，AES-256-GCM。配对密钥由 safeStorage
// 保管、不入库、不随包外流；SHA-256 只保完整性，不替代保密。

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const IV_LEN = 12
const TAG_LEN = 16
const KEY_LEN = 32 // AES-256

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_LEN) {
    throw new Error(`同步密钥长度非法：应为 ${KEY_LEN} 字节，实为 ${key.length}`)
  }
}

/** 加密业务载荷，返回 iv||tag||ciphertext 的整块 Buffer。 */
export function sealPayload(plaintext: Buffer, key: Buffer): Buffer {
  assertKey(key)
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, ciphertext])
}

/**
 * 解密并认证。密钥错误或密文被篡改时抛错（GCM 认证失败），由调用方映射为
 * decrypt-failed 安全拒收。
 */
export function openPayload(sealed: Buffer, key: Buffer): Buffer {
  assertKey(key)
  if (sealed.length < IV_LEN + TAG_LEN) {
    throw new Error('同步载荷长度不足，可能已损坏')
  }
  const iv = sealed.subarray(0, IV_LEN)
  const tag = sealed.subarray(IV_LEN, IV_LEN + TAG_LEN)
  const ciphertext = sealed.subarray(IV_LEN + TAG_LEN)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

/** 序列化业务载荷对象为可加密的 Buffer（UTF-8 JSON）。 */
export function encodePayload(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf-8')
}

/** 反序列化解密后的 Buffer。 */
export function decodePayload<T>(buffer: Buffer): T {
  return JSON.parse(buffer.toString('utf-8')) as T
}
