// 同步包的组装与读取（方案 3.1 / 3.2）。
// 外部文件为“数据包-日期时间.zip”，包内是独立的统一同步协议。
//
// 包 = zip{ manifest.json, payload.enc, checksums.json }。业务数据在 payload.enc（AES-256-GCM
// 加密），manifest 只含路由与校验信息。读取时先做路由/版本/配对判定（不解密），再校验
// payload 哈希、再解密——任一失败都安全拒收，绝不把不可信内容写入业务库。
//
// 组装/读取本身不依赖 electron；密钥由调用方（safeStorage 管理）传入，故本模块可端到端单测。

import JSZip from 'jszip'
import { visitSafeZip, type SafeZipLimits } from '../../security/safeZip'
import {
  SYNC_CHECKSUMS_NAME,
  SYNC_MANIFEST_NAME,
  SYNC_PAYLOAD_NAME,
  decideSyncAcceptance,
  type LocalSyncIdentity,
  type SyncAcceptDecision,
  type SyncManifest
} from '../../../shared/sync/protocol'
import { decodePayload, encodePayload, openPayload, sealPayload, sha256Hex } from './syncPackageCrypto'

export const MAX_SYNC_PACKAGE_BYTES = 512 * 1024 * 1024

const SYNC_ZIP_LIMITS: SafeZipLimits = {
  maxArchiveBytes: MAX_SYNC_PACKAGE_BYTES,
  maxEntries: 16,
  maxEntryBytes: MAX_SYNC_PACKAGE_BYTES,
  maxTotalBytes: 1024 * 1024 * 1024,
}

/** 同步载荷：一批业务变更（解密后的明文结构）。 */
export interface SyncPayload {
  changes: unknown[]
  [extra: string]: unknown
}

export interface AssembleInput {
  manifest: Omit<SyncManifest, 'payloadSha256'>
  payload: SyncPayload
}

/** 组装统一同步包，返回 zip 字节。会加密载荷并回填 payloadSha256 与 checksums。 */
export async function assembleSyncPackage(input: AssembleInput, key: Buffer): Promise<Buffer> {
  const sealed = sealPayload(encodePayload(input.payload), key)
  const payloadSha256 = sha256Hex(sealed)
  const manifest: SyncManifest = { ...input.manifest, payloadSha256 }
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8')
  const checksums = {
    [SYNC_MANIFEST_NAME]: sha256Hex(manifestBuf),
    [SYNC_PAYLOAD_NAME]: payloadSha256
  }
  const checksumsBuf = Buffer.from(JSON.stringify(checksums, null, 2), 'utf-8')

  const zip = new JSZip()
  zip.file(SYNC_MANIFEST_NAME, manifestBuf)
  zip.file(SYNC_PAYLOAD_NAME, sealed)
  zip.file(SYNC_CHECKSUMS_NAME, checksumsBuf)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

export type SyncPackageReadResult =
  | { ok: true; manifest: SyncManifest; payload: SyncPayload }
  | { ok: false; manifest?: SyncManifest; decision: SyncAcceptDecision }

function reject(decision: SyncAcceptDecision, manifest?: SyncManifest): SyncPackageReadResult {
  return { ok: false, decision, manifest }
}

/**
 * 读取并校验一个统一同步包：
 *  1) 解析 manifest；2) 路由/版本/配对判定（decideSyncAcceptance）；
 *  3) 校验 payload.enc 的 SHA-256 与 manifest 一致；4) 解密载荷。
 * 任一步失败返回 ok:false 与对应决策，绝不返回可疑内容。
 */
export async function readSyncPackage(
  zipBuffer: Buffer,
  key: Buffer,
  local: LocalSyncIdentity
): Promise<SyncPackageReadResult> {
  let zip: JSZip
  try {
    await visitSafeZip(zipBuffer, '同步数据包', SYNC_ZIP_LIMITS)
    zip = await JSZip.loadAsync(zipBuffer)
  } catch {
    return reject({ accept: false, reason: 'payload-hash-mismatch', message: '同步包无法解析，可能已损坏。' })
  }

  const manifestFile = zip.file(SYNC_MANIFEST_NAME)
  const payloadFile = zip.file(SYNC_PAYLOAD_NAME)
  if (!manifestFile || !payloadFile) {
    return reject({ accept: false, reason: 'payload-hash-mismatch', message: '同步包结构不完整，已拒收。' })
  }

  let manifest: SyncManifest
  try {
    manifest = JSON.parse(await manifestFile.async('string')) as SyncManifest
  } catch {
    return reject({ accept: false, reason: 'payload-hash-mismatch', message: '同步包清单损坏，已拒收。' })
  }

  const decision = decideSyncAcceptance(manifest, local)
  if (!decision.accept) return reject(decision, manifest)

  const sealed = await payloadFile.async('nodebuffer')
  if (sha256Hex(sealed) !== manifest.payloadSha256) {
    return reject(
      { accept: false, reason: 'payload-hash-mismatch', message: '同步包校验失败（内容哈希不符），可能已被篡改或损坏，已拒收。' },
      manifest
    )
  }

  let payload: SyncPayload
  try {
    payload = decodePayload<SyncPayload>(openPayload(sealed, key))
  } catch {
    return reject(
      { accept: false, reason: 'decrypt-failed', message: '同步包解密失败（密钥不符或内容被篡改），已拒收。' },
      manifest
    )
  }

  return { ok: true, manifest, payload }
}
