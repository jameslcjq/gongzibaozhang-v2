import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { assembleSyncPackage, readSyncPackage } from '../../src/main/services/sync/syncPackageFile'
import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SCHEMA_VERSION,
  type LocalSyncIdentity,
  type SyncManifest
} from '../../src/shared/sync/protocol'

const key = randomBytes(32)

const nodeBIdentity: LocalSyncIdentity = {
  protocolVersion: SYNC_PROTOCOL_VERSION,
  schemaVersion: SYNC_SCHEMA_VERSION,
  appVersion: '1.70.2',
  syncPairId: 'pair-A',
  nodeId: 'nodeB'
}

function baseManifest(): Omit<SyncManifest, 'payloadSha256'> {
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    appVersion: '1.70.2',
    syncPairId: 'pair-A',
    packageId: 'pkg-1',
    fromNodeId: 'nodeA',
    toNodeId: 'nodeB',
    ackCursors: { nodeB: 3 },
    createdAt: '2026-07-18T00:00:00.000Z'
  }
}

const payload = {
  changes: [
    { nodeId: 'nodeA', sequence: 4, tableName: '在职工资', syncUid: 'nodeA-4', operation: 'insert' }
  ]
}

describe('同步包组装与读取端到端', () => {
  it('正常包：nodeA 组装 → nodeB 读回，载荷一致', async () => {
    const zip = await assembleSyncPackage({ manifest: baseManifest(), payload }, key)
    const result = await readSyncPackage(zip, key, nodeBIdentity)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.packageId).toBe('pkg-1')
      expect(result.manifest.payloadSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(result.payload).toEqual(payload)
    }
  })

  it('密钥不符：路由通过但解密失败拒收', async () => {
    const zip = await assembleSyncPackage({ manifest: baseManifest(), payload }, key)
    const result = await readSyncPackage(zip, randomBytes(32), nodeBIdentity)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.decision.reason).toBe('decrypt-failed')
  })

  it('目标不是本机：读取前即拒收，不解密', async () => {
    const zip = await assembleSyncPackage(
      { manifest: { ...baseManifest(), toNodeId: 'nodeC' }, payload },
      key
    )
    const result = await readSyncPackage(zip, key, nodeBIdentity)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.decision.reason).toBe('wrong-target')
  })

  it('导回本机：loopback 跳过', async () => {
    const zip = await assembleSyncPackage(
      { manifest: { ...baseManifest(), fromNodeId: 'nodeB' }, payload },
      key
    )
    const result = await readSyncPackage(zip, key, nodeBIdentity)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.decision.reason).toBe('loopback')
  })

  it('版本不一致：提示升级', async () => {
    const zip = await assembleSyncPackage(
      { manifest: { ...baseManifest(), schemaVersion: 99 }, payload },
      key
    )
    const result = await readSyncPackage(zip, key, nodeBIdentity)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.decision.reason).toBe('schema-mismatch')
      expect(result.decision.message).toContain('升级')
    }
  })

  it('内容被篡改：哈希校验拒收', async () => {
    const zip = await assembleSyncPackage({ manifest: baseManifest(), payload }, key)
    // 翻转 zip 尾部一个字节，破坏内部文件内容
    zip[zip.length - 40] ^= 0xff
    const result = await readSyncPackage(zip, key, nodeBIdentity)
    expect(result.ok).toBe(false)
    // 篡改会命中哈希不符或解压/解密失败之一，总之安全拒收
    if (!result.ok) {
      expect(['payload-hash-mismatch', 'decrypt-failed']).toContain(result.decision.reason)
    }
  })
})
