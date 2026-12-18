import { describe, expect, it } from 'vitest'
import {
  SYNC_PACKAGE_EXTENSION,
  SYNC_PROTOCOL_VERSION,
  SYNC_SCHEMA_VERSION,
  decideSyncAcceptance,
  type LocalSyncIdentity
} from '../../src/shared/sync/protocol'
import {
  isUnifiedSyncPackageFileName,
  ownIncrementalPackageLastSequence,
  syncPackageFileName
} from '../../src/shared/sync/packageNaming'
import {
  assembleSyncInitialPackage,
  isSyncInitialPackage,
  readSyncInitialPackage
} from '../../src/main/services/sync/syncInitialPackage'
import type { SyncInitialOffer } from '../../src/shared/sync/runtime'
import {
  buildCursorMap,
  canonicalizeForHash,
  contiguousCursor,
  detectConflict,
  formatChangeId,
  parseChangeId,
  selectChangesToSend,
  shouldApplyChange,
  type NodeReceiveState,
  type SyncChange
} from '../../src/shared/sync/changeLog'
import { isSyncableSettingKey } from '../../src/shared/sync/appSettingsPolicy'
import {
  decodePayload,
  encodePayload,
  openPayload,
  sealPayload,
  sha256Hex
} from '../../src/main/services/sync/syncPackageCrypto'
import { isSynchronizedBusinessColumn } from '../../src/shared/sync/columnPolicy'
import {
  describeUniqueCollision,
  parseUniqueConstraintError
} from '../../src/shared/sync/uniqueCollision'
import { randomBytes } from 'node:crypto'

const local: LocalSyncIdentity = {
  protocolVersion: SYNC_PROTOCOL_VERSION,
  schemaVersion: SYNC_SCHEMA_VERSION,
  appVersion: '1.70.2',
  syncPairId: 'pair-A',
  nodeId: 'nodeB'
}

function manifest(over: Partial<Parameters<typeof decideSyncAcceptance>[0]> = {}) {
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    appVersion: '1.70.2',
    syncPairId: 'pair-A',
    fromNodeId: 'nodeA',
    toNodeId: 'nodeB',
    ...over
  }
}

describe('同步协议：接收判定', () => {
  it('正常包被接收', () => {
    expect(decideSyncAcceptance(manifest(), local).accept).toBe(true)
  })

  it('协议版本不一致拒收并提示升级', () => {
    const d = decideSyncAcceptance(manifest({ protocolVersion: 99 }), local)
    expect(d.accept).toBe(false)
    expect(d.reason).toBe('protocol-mismatch')
    expect(d.message).toContain('升级')
  })

  it('数据结构版本不一致拒收', () => {
    const d = decideSyncAcceptance(manifest({ schemaVersion: 99 }), local)
    expect(d.accept).toBe(false)
    expect(d.reason).toBe('schema-mismatch')
  })

  it('客户端版本不一致拒收，避免新旧字段静默丢失', () => {
    const d = decideSyncAcceptance(manifest({ appVersion: '1.80.1' }), local)
    expect(d.accept).toBe(false)
    expect(d.reason).toBe('app-mismatch')
    expect(d.message).toContain('版本')
  })

  it('未配对拒收', () => {
    expect(decideSyncAcceptance(manifest({ syncPairId: 'pair-X' }), local).reason).toBe('not-paired')
  })

  it('导回本机（loopback）跳过', () => {
    expect(decideSyncAcceptance(manifest({ fromNodeId: 'nodeB' }), local).reason).toBe('loopback')
  })

  it('目标不是本机拒收', () => {
    expect(decideSyncAcceptance(manifest({ toNodeId: 'nodeC' }), local).reason).toBe('wrong-target')
  })
})

describe('同步包文件名', () => {
  it('统一使用数据包加日期时间的 ZIP 文件名', () => {
    const fileName = syncPackageFileName(new Date(2026, 6, 18, 17, 45, 30))
    expect(SYNC_PACKAGE_EXTENSION).toBe('.zip')
    expect(fileName).toBe('数据包-20260718-174530.zip')
    expect(isUnifiedSyncPackageFileName(fileName)).toBe(true)
    expect(syncPackageFileName(new Date(2026, 6, 18, 17, 45, 30), 1))
      .toBe('数据包-20260718-174530-1.zip')
  })

  it('兼容识别 1.86 统一同步包，但不误收更早的旧工资摆渡包', () => {
    expect(isUnifiedSyncPackageFileName('工资交换包-019052-2026-07-115933.ljgzpkg')).toBe(false)
    expect(isUnifiedSyncPackageFileName(
      '工资交换包-baseline-base-A-000001-of-000003-pkg-A.ljgzpkg'
    )).toBe(true)
    expect(isUnifiedSyncPackageFileName(
      '工资交换包-inc-node-A-12-18-pkg-B.ljgzpkg'
    )).toBe(true)
    expect(ownIncrementalPackageLastSequence(
      '工资交换包-inc-node-A-12-18-pkg-B.ljgzpkg',
      'node-A'
    )).toBe(18)
  })
})

describe('首次同步 ZIP', () => {
  it('一个 ZIP 同时携带初始化信息和完整基线包', async () => {
    const offer: SyncInitialOffer = {
      format: 'laojiu.unified-sync.initial',
      version: 1,
      appVersion: '1.88.0',
      protocolVersion: 2,
      schemaVersion: 2,
      syncPairId: 'pair-A',
      authorityNodeId: 'node-A',
      authorityName: '实例1',
      receiverNodeId: 'node-B',
      keyBase64: 'test-key',
      createdAt: '2026-07-19T00:00:00.000Z'
    }
    const baselinePackage = Buffer.from('encrypted-baseline')
    const bytes = await assembleSyncInitialPackage(offer, baselinePackage)
    expect(bytes.subarray(0, 2).toString('ascii')).toBe('PK')
    expect(await isSyncInitialPackage(bytes)).toBe(true)
    expect(await isSyncInitialPackage(Buffer.from('not-a-zip'))).toBe(false)
    const read = await readSyncInitialPackage(bytes)
    expect(read.offer).toEqual(offer)
    expect(read.baselinePackage).toEqual(baselinePackage)
  })
})

describe('changeId 编解码', () => {
  it('格式化与解析互逆', () => {
    expect(formatChangeId('nodeA', 42)).toBe('nodeA#42')
    expect(parseChangeId('nodeA#42')).toEqual({ nodeId: 'nodeA', sequence: 42 })
  })

  it('nodeId 含普通字符也能解析（按最后一个 # 切分）', () => {
    expect(parseChangeId('inst-1-abc#7')).toEqual({ nodeId: 'inst-1-abc', sequence: 7 })
  })

  it('非法 changeId 抛错', () => {
    expect(() => parseChangeId('nodeA#')).toThrow()
    expect(() => parseChangeId('#5')).toThrow()
    expect(() => parseChangeId('nodeA#x')).toThrow()
  })
})

describe('内容哈希规范化', () => {
  it('键顺序不同但内容相同 → 规范化结果一致', () => {
    const a = canonicalizeForHash({ b: 1, a: { y: 2, x: 3 } })
    const b = canonicalizeForHash({ a: { x: 3, y: 2 }, b: 1 })
    expect(a).toBe(b)
  })

  it('内容不同 → 规范化结果不同', () => {
    expect(canonicalizeForHash({ a: 1 })).not.toBe(canonicalizeForHash({ a: 2 }))
  })
})

describe('游标数学', () => {
  it('连续水位：无空洞', () => {
    const state: NodeReceiveState = { applied: new Set([1, 2, 3]), voided: new Set() }
    expect(contiguousCursor(state)).toBe(3)
  })

  it('连续水位：空集为 0', () => {
    expect(contiguousCursor({ applied: new Set(), voided: new Set() })).toBe(0)
  })

  it('连续水位：遇未应用序号即停', () => {
    const state: NodeReceiveState = { applied: new Set([1, 2, 4, 5]), voided: new Set() }
    expect(contiguousCursor(state)).toBe(2)
  })

  it('作废序号（回滚空洞）可让水位越过', () => {
    const state: NodeReceiveState = { applied: new Set([1, 2, 4, 5]), voided: new Set([3]) }
    expect(contiguousCursor(state)).toBe(5)
  })

  it('汇总多源节点游标', () => {
    expect(
      buildCursorMap({
        nodeA: { applied: new Set([1, 2, 3]), voided: new Set() },
        nodeC: { applied: new Set([1]), voided: new Set() }
      })
    ).toEqual({ nodeA: 3, nodeC: 1 })
  })
})

function change(nodeId: string, sequence: number): SyncChange {
  return {
    nodeId,
    sequence,
    tableName: '在职工资',
    syncUid: `${nodeId}-${sequence}`,
    operation: 'update',
    baseRevision: 0,
    newRevision: 1,
    contentHash: '',
    changedAt: '2026-07-18T00:00:00.000Z',
    payload: {}
  }
}

describe('发送挑选与幂等', () => {
  it('只发对端游标之后的变更', () => {
    const changes = [change('nodeB', 1), change('nodeB', 2), change('nodeB', 3)]
    expect(selectChangesToSend(changes, { nodeB: 1 }).map((c) => c.sequence)).toEqual([2, 3])
  })

  it('对端游标缺该节点时全量发送', () => {
    const changes = [change('nodeB', 1), change('nodeB', 2)]
    expect(selectChangesToSend(changes, {}).map((c) => c.sequence)).toEqual([1, 2])
  })

  it('已接收的 changeId 幂等跳过', () => {
    const received = new Set([formatChangeId('nodeA', 5)])
    expect(shouldApplyChange({ nodeId: 'nodeA', sequence: 5 }, received)).toBe(false)
    expect(shouldApplyChange({ nodeId: 'nodeA', sequence: 6 }, received)).toBe(true)
  })
})

describe('冲突判定', () => {
  it('本机无此记录 → 新增，不冲突', () => {
    expect(detectConflict({ baseRevision: 3 }, undefined)).toBe(false)
  })

  it('基准版本一致 → 不冲突', () => {
    expect(detectConflict({ baseRevision: 3 }, 3)).toBe(false)
  })

  it('基准版本不一致 → 冲突（双方并发改过）', () => {
    expect(detectConflict({ baseRevision: 3 }, 5)).toBe(true)
  })
})

describe('app_settings 同步策略', () => {
  it('业务配置 key 同步', () => {
    for (const key of [
      'unit',
      'unit_code',
      'monthly-payroll',
      'voucher-check-rules',
      'invoice_config.foo',
      'external-site-urls' // 外部站点网址：共享业务配置，同步
    ]) {
      expect(isSyncableSettingKey(key)).toBe(true)
    }
  })

  it('机器绑定 / 令牌 / 打印 / 备份 key 不同步', () => {
    for (const key of [
      'mobile.sync.desktopToken',
      'mobile.sync.host',
      'monthlyPayrollPrintSettings',
      'auto_db_backup_enabled',
      'exchange_outer_media_id',
      'external-site-cred.renshe', // 外部站点密码：safeStorage 机器绑定加密，绝不同步
      'external-site-cred.yibao',
      'unknown_future_key'
    ]) {
      expect(isSyncableSettingKey(key)).toBe(false)
    }
  })
})

describe('同步字段边界', () => {
  const registration = { tableName: 'mobile_invoice_captures', hasFilePathColumns: true }

  it('整数自增 id 留在本机，文本业务 id 必须同步', () => {
    expect(isSynchronizedBusinessColumn(
      { name: 'id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 1 },
      registration
    )).toBe(false)
    expect(isSynchronizedBusinessColumn(
      { name: 'id', type: 'TEXT', notnull: 0, dflt_value: null, pk: 1 },
      registration
    )).toBe(true)
  })

  it('文件路径和移动端本机入库状态不跨机同步', () => {
    expect(isSynchronizedBusinessColumn(
      { name: 'file_path', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
      registration
    )).toBe(false)
    expect(isSynchronizedBusinessColumn(
      { name: 'local_invoice_id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 0 },
      registration
    )).toBe(false)
  })
})

describe('同步载荷加解密', () => {
  const key = randomBytes(32)

  it('封装-解封往返一致', () => {
    const payload = { rows: [{ syncUid: 'a-1', 姓名: '张三' }], n: 2 }
    const sealed = sealPayload(encodePayload(payload), key)
    expect(decodePayload(openPayload(sealed, key))).toEqual(payload)
  })

  it('密钥错误无法解密（GCM 认证失败）', () => {
    const sealed = sealPayload(encodePayload({ x: 1 }), key)
    expect(() => openPayload(sealed, randomBytes(32))).toThrow()
  })

  it('密文被篡改无法解密', () => {
    const sealed = sealPayload(encodePayload({ x: 1 }), key)
    sealed[sealed.length - 1] ^= 0xff
    expect(() => openPayload(sealed, key)).toThrow()
  })

  it('sha256Hex 稳定', () => {
    expect(sha256Hex(Buffer.from('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  it('非法密钥长度抛错', () => {
    expect(() => sealPayload(Buffer.from('x'), randomBytes(16))).toThrow()
  })
})

describe('同步导入撞上业务唯一键', () => {
  // 两台机器各自把同一件业务事实记了一遍（同一条差旅报两次、同号批次两份、同一个
  // 收款账号录两遍）。整包回滚是对的 —— 两条都收下就是重复记账。问题在报错本身：
  // SQLite 原话是一句英文，操作员看不出撞的是哪条、也不知道该做什么，而这个包不会
  // 被删掉，每次同步都重试、每次同样失败，包里捎带的其他变更全被扣在后面。
  it('认得出 SQLite 两种唯一约束报错写法', () => {
    // 分部唯一索引（差旅明细那条）实际报的是列名形式，不是索引名形式。
    expect(parseUniqueConstraintError(
      'UNIQUE constraint failed: reimbursement_source_item.source_type, reimbursement_source_item.source_id'
    )).toEqual({ kind: 'columns', columns: ['source_type', 'source_id'] })

    expect(parseUniqueConstraintError('UNIQUE constraint failed: bank_account.payee_account'))
      .toEqual({ kind: 'columns', columns: ['payee_account'] })

    expect(parseUniqueConstraintError("UNIQUE constraint failed: index 'idx_reimbursement_source_active'"))
      .toEqual({ kind: 'index', indexName: 'idx_reimbursement_source_active' })
  })

  it('不是唯一约束的错误不认领，按原样抛回去', () => {
    expect(parseUniqueConstraintError('NOT NULL constraint failed: invoice.payee_name')).toBeNull()
    expect(parseUniqueConstraintError('database is locked')).toBeNull()
    expect(parseUniqueConstraintError('')).toBeNull()
  })

  it('差旅明细撞车时说清楚撞的是哪条、去哪儿撤', () => {
    const message = describeUniqueCollision('reimbursement_source_item', [
      { column: 'source_type', value: 'travel' },
      { column: 'source_id', value: 5 }
    ])
    expect(message).toContain('source_type=travel')
    expect(message).toContain('source_id=5')
    expect(message).toContain('撤销该批')
    expect(message).toContain('重新同步')
    expect(message).not.toContain('UNIQUE')
  })

  it('批次号和银行账号各给各的处理办法', () => {
    expect(describeUniqueCollision('reimbursement_batch', [{ column: 'batch_no', value: '20260917001' }]))
      .toContain('同一天各自生成了同号批次')
    expect(describeUniqueCollision('bank_account', [{ column: 'payee_account', value: '6228001' }]))
      .toContain('「银行账号」页')
  })

  it('认不出的表、拿不到索引信息时也给一句能用的话，不把英文漏出去', () => {
    const message = describeUniqueCollision('some_new_table', [])
    expect(message).toContain('some_new_table')
    expect(message).toContain('撤销或删除其中一条')
    expect(message).not.toContain('UNIQUE')
  })

  it('sync_uid 不算业务键，不往说明里写', () => {
    const message = describeUniqueCollision('reimbursement_batch', [
      { column: 'sync_uid', value: 'abc' },
      { column: 'batch_no', value: '20260917001' }
    ])
    expect(message).not.toContain('sync_uid')
    expect(message).toContain('batch_no=20260917001')
  })
})
