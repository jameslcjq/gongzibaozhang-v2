// 同步协议常量与版本兼容判定（方案第 3 节 / 决策 12）。
//
// 纯逻辑，无 electron / node 依赖，可在主进程与渲染层复用，并可独立单测。

/** 版本 3：历史工资以完整月份和因果版本同步；旧客户端必须拒收，避免逐行混入。 */
export const SYNC_PROTOCOL_VERSION = 3

/** 同步相关的数据结构版本；改动参与同步的表结构 / sync_uid 规则时递增。 */
export const SYNC_SCHEMA_VERSION = 4

/** 同步文件是一个标准 ZIP，业务载荷仍单独加密并校验。 */
export const SYNC_PACKAGE_EXTENSION = '.zip'

/** 同步包内固定成员名。 */
export const SYNC_MANIFEST_NAME = 'manifest.json'
export const SYNC_PAYLOAD_NAME = 'payload.enc'
export const SYNC_CHECKSUMS_NAME = 'checksums.json'

/** manifest.json 结构（方案 3.1）。业务数据在加密载荷 payload.enc 内，不入 manifest。 */
export interface SyncManifest {
  protocolVersion: number
  appVersion: string
  schemaVersion: number
  /** 离线配对编号：仅允许已配对的两套数据互传。 */
  syncPairId: string
  /** 本包唯一编号。 */
  packageId: string
  /** 发送端节点编号（按数据根/实例分配，非按机器）。 */
  fromNodeId: string
  /** 接收端节点编号；防止导错机器或导回本机。 */
  toNodeId: string
  /** 发送端已确认收到对方变更的游标：对端 nodeId → 已应用到的最大连续序号。 */
  ackCursors: Record<string, number>
  /** 加密载荷的 SHA-256（十六进制小写）。 */
  payloadSha256: string
  /** 创建时间（ISO）。仅信息展示，不用于判断数据新旧（决策/4.2 不用机器时间定新旧）。 */
  createdAt: string
}

export type SyncRejectReason =
  | 'protocol-mismatch'
  | 'app-mismatch'
  | 'schema-mismatch'
  | 'not-paired'
  | 'wrong-target'
  | 'loopback'
  | 'payload-hash-mismatch'
  | 'decrypt-failed'

export interface SyncAcceptDecision {
  accept: boolean
  reason?: SyncRejectReason
  /** 面向用户的中文提示（拒收时给出）。 */
  message?: string
}

export interface LocalSyncIdentity {
  protocolVersion: number
  schemaVersion: number
  appVersion: string
  syncPairId: string
  /** 本机（本实例）节点编号。 */
  nodeId: string
}

/**
 * 判定一个到达的同步包是否可被本机接收（方案 3.2 第 2 步）。
 * 只做路由/版本/配对判定；哈希与解密校验在 IO 层另做，结果经 payload-hash-mismatch /
 * decrypt-failed 汇入同一决策形态。
 */
export function decideSyncAcceptance(
  manifest: Pick<
    SyncManifest,
    'protocolVersion' | 'schemaVersion' | 'appVersion' | 'syncPairId' | 'fromNodeId' | 'toNodeId'
  >,
  local: LocalSyncIdentity
): SyncAcceptDecision {
  if (manifest.protocolVersion !== local.protocolVersion) {
    return {
      accept: false,
      reason: 'protocol-mismatch',
      message: `同步协议版本不一致（对端 ${manifest.protocolVersion}，本机 ${local.protocolVersion}），请先将两端升级到同一版本再同步。`
    }
  }
  if (manifest.appVersion !== local.appVersion) {
    return {
      accept: false,
      reason: 'app-mismatch',
      message: `应用版本不一致（对端 ${manifest.appVersion}，本机 ${local.appVersion}），请先将两端升级到同一版本再同步。`
    }
  }
  if (manifest.schemaVersion !== local.schemaVersion) {
    const direction = manifest.schemaVersion > local.schemaVersion ? '对端版本较新' : '对端版本较旧'
    return {
      accept: false,
      reason: 'schema-mismatch',
      message: `数据结构版本不一致（${direction}：对端 ${manifest.schemaVersion}，本机 ${local.schemaVersion}）。请先将两端升级到同一版本（对端版本 ${manifest.appVersion}），再恢复同步。`
    }
  }
  if (manifest.syncPairId !== local.syncPairId) {
    return {
      accept: false,
      reason: 'not-paired',
      message: '该同步包来自未配对的设备，已安全拒收。请先在管理设置中完成配对。'
    }
  }
  if (manifest.fromNodeId === local.nodeId) {
    return {
      accept: false,
      reason: 'loopback',
      message: '该同步包由本机生成，不能导回本机，已跳过。'
    }
  }
  if (manifest.toNodeId !== local.nodeId) {
    return {
      accept: false,
      reason: 'wrong-target',
      message: '该同步包的目标设备不是本机，已安全拒收（可能插错了摆渡盘或拿错了包）。'
    }
  }
  return { accept: true }
}
