import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { assembleSyncPackage, readSyncPackage } from '../../src/main/services/sync/syncPackageFile'
import { assembleSyncInitialPackage, readSyncInitialPackage } from '../../src/main/services/sync/syncInitialPackage'
import { readBoundedSyncFile, readBaselinePackageInWorker, readIncrementalPackageInWorker, readInitialPackageInWorker } from '../../src/main/services/sync/readSyncPackageInWorker'
import { SYNC_PROTOCOL_VERSION, SYNC_SCHEMA_VERSION, type LocalSyncIdentity, type SyncManifest } from '../../src/shared/sync/protocol'
import type { SyncInitialOffer } from '../../src/shared/sync/runtime'

const key = randomBytes(32)
const identity: LocalSyncIdentity = {
  protocolVersion: SYNC_PROTOCOL_VERSION, schemaVersion: SYNC_SCHEMA_VERSION,
  appVersion: '1.70.2', syncPairId: 'pair-A', nodeId: 'B'
}
const manifest: Omit<SyncManifest, 'payloadSha256'> = {
  ...identity, packageId: 'test-package', fromNodeId: 'A', toNodeId: 'B',
  ackCursors: {}, createdAt: '2026-12-22T00:00:00Z'
}
const payload = { changes: [{ employee: 'synthetic-1', amount: 100.01 }] }

describe('后台同步包解析与原内核等价', () => {
  it('验证正确包、错误密钥、目标错误和修改后的包，保留原决策', async () => {
    const bytes = await assembleSyncPackage({ manifest, payload }, key)
    const copyKey = Buffer.from(key)
    const wrongKey = randomBytes(32)
    const tampered = Buffer.from(bytes); tampered[tampered.length - 40] ^= 0xff
    for (const [input, k, local] of [
      [bytes, key, identity], [bytes, wrongKey, identity],
      [bytes, key, { ...identity, nodeId: 'other' }], [tampered, key, identity],
      [Buffer.from('invalid zip'), key, identity]
    ] as const) {
      expect(await readIncrementalPackageInWorker(input, k, local)).toEqual(await readSyncPackage(input, k, local))
    }
    expect(key).toEqual(copyKey)
  })
  it('首次包扫描跳过，手工导入的说明/基线字节与原解析相同', async () => {
    const baseline = await assembleSyncPackage({ manifest, payload }, key)
    const offer = { keyBase64: key.toString('base64'), authorityNodeId: 'A', receiverNodeId: 'B', syncPairId: 'pair-A' } as SyncInitialOffer
    const bytes = await assembleSyncInitialPackage(offer, baseline)
    expect(await readIncrementalPackageInWorker(bytes, key, identity)).toBeNull()
    expect(await readInitialPackageInWorker(bytes)).toEqual(await readSyncInitialPackage(bytes))
    expect(await readBaselinePackageInWorker(baseline, key, identity)).toEqual(await readSyncPackage(baseline, key, identity))
    await expect(readInitialPackageInWorker(Buffer.from('invalid zip'))).rejects.toThrow('首次同步数据包无法解析')
    expect(await readBaselinePackageInWorker(bytes, key, identity)).toEqual(await readSyncPackage(bytes, key, identity))
  })
})

it('按文件句柄限量读取，超限失败不阻塞后续解析', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sync-size-'))
  try {
    const path = join(dir, 'synthetic.zip')
    const bytes = Buffer.from('bad zip')
    await writeFile(path, bytes)
    await expect(readBoundedSyncFile(path, bytes.length - 1)).rejects.toThrow('超过限制')
    const owned = await readBoundedSyncFile(path, bytes.length)
    expect(owned).toEqual(bytes)
    await expect(readInitialPackageInWorker(owned)).rejects.toThrow('首次同步数据包无法解析')
    expect(owned.length).toBe(0)
    await expect(readInitialPackageInWorker(bytes)).rejects.toThrow('首次同步数据包无法解析')
    expect(bytes.length).toBe(7)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
