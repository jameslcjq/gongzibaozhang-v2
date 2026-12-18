// 变更日志模型与游标数学（方案第 4 节）。
//
// 纯逻辑，无 electron / node 依赖，可独立单测。哈希用途的规范化在此完成（canonicalize），
// 实际 SHA-256 由主进程用 node:crypto 施加，避免本模块依赖运行时。

export type SyncOperation = 'insert' | 'update' | 'delete'

/** 一条可同步业务变更（sync_change_log 的行形态，去掉本机自增 id）。 */
export interface SyncChange {
  /** 产生变更的节点编号（按实例分配）。 */
  nodeId: string
  /** 该节点内单调递增的序号；因事务回滚可能出现空洞。 */
  sequence: number
  /** 业务表名。 */
  tableName: string
  /** 记录的全局唯一编号（决策 8）。 */
  syncUid: string
  operation: SyncOperation
  /** 变更前的内容版本号（乐观并发基准，用于冲突判定）。 */
  baseRevision: number
  /** 变更后的内容版本号。 */
  newRevision: number
  /** 变更内容的哈希（十六进制）。 */
  contentHash: string
  /** 变更时间（ISO，仅信息用途，不用于判断数据新旧）。 */
  changedAt: string
  /** 变更后的字段值；delete 时为 null。以 syncUid 表达关联，不含本机自增 id。 */
  payload: Record<string, unknown> | null
}

/** changeId = nodeId + 序号，跨机器全局唯一。 */
export function formatChangeId(nodeId: string, sequence: number): string {
  return `${nodeId}#${sequence}`
}

export function parseChangeId(changeId: string): { nodeId: string; sequence: number } {
  const hash = changeId.lastIndexOf('#')
  if (hash <= 0 || hash === changeId.length - 1) {
    throw new Error(`非法 changeId：${changeId}`)
  }
  const nodeId = changeId.slice(0, hash)
  const sequence = Number(changeId.slice(hash + 1))
  if (!Number.isInteger(sequence) || sequence < 0) {
    throw new Error(`非法 changeId 序号：${changeId}`)
  }
  return { nodeId, sequence }
}

/**
 * 把变更内容规范化为稳定字符串（键排序、递归），供 SHA-256 使用。
 * 两台机器对同一逻辑内容必须得到完全一致的字符串，故不能依赖对象键的插入顺序。
 */
export function canonicalizeForHash(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortValue(source[key])
    }
    return sorted
  }
  return value
}

// ── 游标数学 ────────────────────────────────────────────────────────────
//
// 游标：对端 nodeId → 本机已"连续"应用到的最大序号。发送端按"序号大于对端游标"重发，
// 接收端按 changeId 幂等跳过。序号空洞（发送端事务回滚产生）由"作废序号"填补，使连续
// 水位可越过空洞前进，避免永久重发。

/** 每个源节点的接收状态：已应用的序号集合 + 已知作废（发送端回滚）的序号集合。 */
export interface NodeReceiveState {
  applied: Set<number>
  voided: Set<number>
}

/**
 * 计算某源节点的连续水位游标：最大的 V，使 1..V 每个序号都已应用或已知作废。
 * 空集返回 0。
 */
export function contiguousCursor(state: NodeReceiveState): number {
  let v = 0
  for (;;) {
    const next = v + 1
    if (state.applied.has(next) || state.voided.has(next)) {
      v = next
    } else {
      return v
    }
  }
}

/** 汇总多源节点的游标表：nodeId → 连续水位。 */
export function buildCursorMap(states: Record<string, NodeReceiveState>): Record<string, number> {
  const cursors: Record<string, number> = {}
  for (const [nodeId, state] of Object.entries(states)) {
    cursors[nodeId] = contiguousCursor(state)
  }
  return cursors
}

/**
 * 发送端：给定本机变更日志与对端确认游标，挑出对端尚未确认的变更（序号大于其游标）。
 * 对端游标缺该节点时视为 0（全量发送该节点）。已发未确认者会被再次挑出——防摆渡盘遗漏，
 * 接收端幂等吸收。
 */
export function selectChangesToSend(
  changes: readonly SyncChange[],
  peerAckCursors: Record<string, number>
): SyncChange[] {
  return changes.filter((change) => change.sequence > (peerAckCursors[change.nodeId] ?? 0))
}

/**
 * 接收端幂等判定：changeId 已在已接收集合中则跳过，绝不重复入库。
 */
export function shouldApplyChange(
  change: Pick<SyncChange, 'nodeId' | 'sequence'>,
  receivedChangeIds: ReadonlySet<string>
): boolean {
  return !receivedChangeIds.has(formatChangeId(change.nodeId, change.sequence))
}

/**
 * 冲突判定（方案 5.3.4）：对同一 syncUid，若到达变更的 baseRevision 与本机当前 revision
 * 不一致，说明双方在未同步前各自改过，形成并发冲突，须建 sync_conflicts、阻止静默覆盖。
 */
export function detectConflict(
  incoming: Pick<SyncChange, 'baseRevision'>,
  localCurrentRevision: number | undefined
): boolean {
  if (localCurrentRevision === undefined) return false // 本机无此记录：新增，不冲突
  return incoming.baseRevision !== localCurrentRevision
}
