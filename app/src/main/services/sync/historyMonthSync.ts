import { createHash } from 'node:crypto'
import { all, get, run, type DatabaseConnection } from '../../db/connection'
import { quoteIdentifier } from '../../db/schema'
import { canonicalizeForHash, type SyncChange } from '../../../shared/sync/changeLog'
import { schoolHireCloseReceipts, SCHOOL_HIRE_HISTORY_BATCH_PREFIX, type HistorySalaryFieldConfig } from '../../../shared/historySalary'
import { ensureLocalSyncNode } from './syncIdentity'

type Row = Record<string, unknown>
type Clock = Record<string, number>
export interface HistoryMonthSnapshot {
  key: { unit: string; year: number; month: number }
  period: Row | null
  records: Row[]
  clock: Clock
  hash: string
}
interface State { snapshot: HistoryMonthSnapshot; pending: boolean }
const prefix = 'history-month.v1.'
const tables = ['history_salary_periods', 'history_salary_records']
const now = () => new Date().toISOString()
const hash = (value: unknown) => createHash('sha256').update(canonicalizeForHash(value)).digest('hex')
const keyOf = (key: HistoryMonthSnapshot['key']) => prefix + hash(key)
const equalClock = (a: Clock, b: Clock) => dominates(a, b) && dominates(b, a)
function dominates(a: Clock, b: Clock): boolean { return Object.keys(b).every(k => (a[k] ?? 0) >= b[k]) }
function mergeClock(a: Clock, b: Clock): Clock {
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, Math.max(a[k] ?? 0, b[k] ?? 0)]))
}
function business(row: Row): Row {
  const result: Row = {}
  for (const [k, v] of Object.entries(row)) {
    if (['id', 'period_id', 'sync_uid', 'synced_at'].includes(k)) continue
    result[k] = k.endsWith('_json') && typeof v === 'string' ? JSON.parse(v) : v
  }
  return result
}
function fingerprint(snapshot: Pick<HistoryMonthSnapshot, 'key' | 'period' | 'records'>): string {
  return hash({ key: snapshot.key, period: snapshot.period ? business(snapshot.period) : null,
    records: snapshot.records.map(business).map(canonicalizeForHash).sort() })
}
function identity(snapshot: HistoryMonthSnapshot): string {
  return canonicalizeForHash([snapshot.period?.sync_uid, snapshot.records.map(r => r.sync_uid).sort()])
}
async function available(db: DatabaseConnection): Promise<boolean> {
  return !!await get(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='history_salary_periods'")
}
async function save(db: DatabaseConnection, state: State): Promise<void> {
  await run(db, 'INSERT OR REPLACE INTO sync_local_state(key,value) VALUES (?,?)', [keyOf(state.snapshot.key), JSON.stringify(state)])
}
async function load(db: DatabaseConnection, key: HistoryMonthSnapshot['key']): Promise<State | undefined> {
  const row = await get<{ value: string }>(db, 'SELECT value FROM sync_local_state WHERE key=?', [keyOf(key)])
  return row ? JSON.parse(row.value) : undefined
}
async function readMonth(db: DatabaseConnection, key: HistoryMonthSnapshot['key']): Promise<HistoryMonthSnapshot> {
  const period = await get<Row>(db, 'SELECT * FROM history_salary_periods WHERE unit_key=? AND year=? AND month=?', [key.unit, key.year, key.month])
  const records = period ? await all<Row>(db, 'SELECT * FROM history_salary_records WHERE period_id=? ORDER BY id', [period.id]) : []
  const snapshot: HistoryMonthSnapshot = { key, period: period ?? null, records, clock: {}, hash: '' }
  snapshot.hash = fingerprint(snapshot)
  return snapshot
}
async function refresh(db: DatabaseConnection, key: HistoryMonthSnapshot['key'], seed = false): Promise<State> {
  const current = await readMonth(db, key)
  const stored = await load(db, key)
  const self = await ensureLocalSyncNode(db)
  current.clock = stored?.snapshot.clock ?? {}
  let pending = stored?.pending ?? false
  if ((!stored && !seed && current.period) || (stored && current.hash !== stored.snapshot.hash)) {
    current.clock = { ...current.clock, [self.node_id]: (current.clock[self.node_id] ?? 0) + 1 }
    pending = true
  } else if (stored && !seed && identity(current) !== identity(stored.snapshot)) {
    // R-GZ-20261017-11：同内容重导仅更换明细 sync_uid 时，不改业务版本但需入队统一两端身份。
    pending = true
  }
  const state = { snapshot: current, pending }
  await save(db, state)
  return state
}
async function refreshAll(db: DatabaseConnection, seed = false): Promise<State[]> {
  if (!await available(db)) return []
  const keys = new Map<string, HistoryMonthSnapshot['key']>()
  for (const row of await all<{ unit_key: string; year: number; month: number }>(db, 'SELECT unit_key,year,month FROM history_salary_periods')) {
    const key = { unit: row.unit_key, year: row.year, month: row.month }; keys.set(keyOf(key), key)
  }
  for (const row of await all<{ value: string }>(db, 'SELECT value FROM sync_local_state WHERE key LIKE ?', [prefix + '%'])) {
    const state: State = JSON.parse(row.value); keys.set(keyOf(state.snapshot.key), state.snapshot.key)
  }
  const states: State[] = []
  for (const key of keys.values()) states.push(await refresh(db, key, seed))
  return states
}
export async function seedHistoryMonths(db: DatabaseConnection): Promise<void> { await refreshAll(db, true) }

/** 调用方事务内冻结整月；原逐行日志作废但保留，旧包不能继续充当新协议载荷。 */
export async function prepareHistoryMonthChanges(db: DatabaseConnection): Promise<void> {
  if (!await available(db)) return
  const self = await ensureLocalSyncNode(db)
  const rows = await all<{ sequence: number; payload_json: string | null }>(db,
    `SELECT sequence,payload_json FROM sync_change_log WHERE node_id=? AND voided=0
      AND sequence>COALESCE((SELECT cursor FROM sync_peer_cursors WHERE source_node_id=? AND peer_node_id=(SELECT node_id FROM sync_nodes WHERE role='peer' LIMIT 1)),0)
      AND table_name IN ('history_salary_periods','history_salary_records')`, [self.node_id, self.node_id])
  const raw = rows.filter(row => !row.payload_json || !JSON.parse(row.payload_json).payload?.historyMonth)
  const states = await refreshAll(db)
  for (const row of raw) await run(db, 'UPDATE sync_change_log SET voided=1 WHERE node_id=? AND sequence=?', [self.node_id, row.sequence])
  for (const state of states) {
    if (!state.pending) continue
    const openConflict = await get<{ id: number }>(
      db,
      "SELECT id FROM sync_conflicts WHERE status='open' AND sync_uid=? LIMIT 1",
      [keyOf(state.snapshot.key)]
    )
    if (openConflict) continue
    await enqueue(db, state.snapshot)
    await save(db, { ...state, pending: false })
  }
}
async function enqueue(db: DatabaseConnection, snapshot: HistoryMonthSnapshot): Promise<void> {
  const self = await ensureLocalSyncNode(db)
  await run(db, 'UPDATE sync_nodes SET last_sequence=last_sequence+1 WHERE node_id=?', [self.node_id])
  const node = await get<{ last_sequence: number }>(db, 'SELECT last_sequence FROM sync_nodes WHERE node_id=?', [self.node_id])
  if (!node) throw new Error('无法分配整月同步序号')
  const payload = { historyMonth: snapshot }
  const change: SyncChange = { nodeId: self.node_id, sequence: node.last_sequence, tableName: tables[0], syncUid: keyOf(snapshot.key),
    operation: 'update', baseRevision: 0, newRevision: 1, contentHash: hash(payload), changedAt: now(), payload }
  await run(db, `INSERT INTO sync_change_log(node_id,sequence,table_name,sync_uid,operation,base_revision,new_revision,content_hash,changed_at,payload_json,voided)
    VALUES (?,?,?,?,?,?,?,?,?,?,0)`, [change.nodeId, change.sequence, change.tableName, change.syncUid, change.operation, 0, 1, change.contentHash, change.changedAt, JSON.stringify(change)])
}
function validate(snapshot: HistoryMonthSnapshot): void {
  if (!snapshot?.key || typeof snapshot.key.unit !== 'string' || !Number.isInteger(snapshot.key.year) ||
      !Number.isInteger(snapshot.key.month) || snapshot.key.month < 1 || snapshot.key.month > 12 || !Array.isArray(snapshot.records) ||
      !snapshot.clock || Object.values(snapshot.clock).some(v => !Number.isSafeInteger(v) || v < 0) || fingerprint(snapshot) !== snapshot.hash) {
    throw new Error('整月历史载荷不完整或校验失败')
  }
  if (!snapshot.period && snapshot.records.length) throw new Error('删除月份不能夹带人员明细')
  if (snapshot.period && (snapshot.period.unit_key !== snapshot.key.unit || snapshot.period.year !== snapshot.key.year || snapshot.period.month !== snapshot.key.month)) throw new Error('整月历史期间不匹配')
  const uids = [snapshot.period, ...snapshot.records].filter(Boolean).map(row => row!.sync_uid)
  if (uids.some(uid => typeof uid !== 'string' || !uid) || new Set(uids).size !== uids.length) throw new Error('整月历史身份缺失或重复')
  if (snapshot.period && snapshot.records.some(row => row.period_id !== snapshot.period!.id)) throw new Error('整月历史明细归属不一致')
}
async function insert(db: DatabaseConnection, table: string, source: Row, overrides: Row = {}): Promise<void> {
  const allowed = new Set((await all<{ name: string }>(db, `PRAGMA table_info(${quoteIdentifier(table)})`)).map(c => c.name))
  const values = { ...source, ...overrides }; delete values.id
  for (const key of Object.keys(values)) if (!allowed.has(key)) throw new Error(`整月历史字段不兼容：${key}`)
  const keys = Object.keys(values)
  await run(db, `INSERT INTO ${quoteIdentifier(table)} (${keys.map(quoteIdentifier).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map(k => values[k]))
}
async function replace(db: DatabaseConnection, snapshot: HistoryMonthSnapshot): Promise<void> {
  const existing = await get<{ id: number }>(db, 'SELECT id FROM history_salary_periods WHERE unit_key=? AND year=? AND month=?', [snapshot.key.unit, snapshot.key.year, snapshot.key.month])
  if (existing) {
    await run(db, 'DELETE FROM history_salary_records WHERE period_id=?', [existing.id])
    await run(db, 'DELETE FROM history_salary_periods WHERE id=?', [existing.id])
  }
  if (!snapshot.period) return
  await insert(db, tables[0], snapshot.period)
  const period = await get<{ id: number }>(db, 'SELECT id FROM history_salary_periods WHERE sync_uid=?', [snapshot.period.sync_uid])
  if (!period) throw new Error('整月历史保存失败')
  for (const row of snapshot.records) await insert(db, tables[1], row, { period_id: period.id })
}
function localSealed(snapshot: HistoryMonthSnapshot): boolean { return snapshot.period?.snapshot_source === 'local' && Number(snapshot.period.sealed) === 1 }
function parseSnapshotFieldConfigs(period: Row | null): HistorySalaryFieldConfig[] {
  if (!period || typeof period.field_configs_json !== 'string') return []
  try {
    const parsed = JSON.parse(period.field_configs_json)
    return Array.isArray(parsed) ? parsed as HistorySalaryFieldConfig[] : []
  } catch {
    return []
  }
}
function isIndependentSchoolHireRecord(record: Row): boolean {
  return record.salary_type_id === 'local-temporary' &&
    typeof record.batch_id === 'string' &&
    record.batch_id.startsWith(SCHOOL_HIRE_HISTORY_BATCH_PREFIX)
}
/**
 * R-GZ-20261025-01：当一端已完成同报账月的正式工资封存（localSealed），另一端仅完成独立校聘月结
 * （snapshot_source='integrated', sealed=0，含 schoolHireCloses 留痕与 local-temporary 明细）时，
 * 保留正式封存档案并合入缺失的独立校聘月结留痕与明细；若同源期校聘留痕哈希冲突则返回 undefined 交人工冲突。
 */
function mergeFormalWithIndependentSchoolHire(
  formal: HistoryMonthSnapshot,
  other: HistoryMonthSnapshot
): HistoryMonthSnapshot | undefined {
  if (!formal.period) return formal
  const otherConfigs = parseSnapshotFieldConfigs(other.period)
  const otherReceipts = schoolHireCloseReceipts(otherConfigs)
  if (!otherReceipts.length) return formal
  const formalConfigs = parseSnapshotFieldConfigs(formal.period)
  const formalReceipts = schoolHireCloseReceipts(formalConfigs)
  const formalByPeriod = new Map(formalReceipts.map((item) => [item.period, item]))
  const missingReceipts = []
  for (const receipt of otherReceipts) {
    const existing = formalByPeriod.get(receipt.period)
    if (!existing) {
      missingReceipts.push(receipt)
      continue
    }
    if (
      existing.sourceHash !== receipt.sourceHash ||
      existing.ledgerVersion !== receipt.ledgerVersion ||
      existing.reportPeriod !== receipt.reportPeriod
    ) {
      return undefined
    }
  }
  const existingBatchIds = new Set(
    formal.records.filter(isIndependentSchoolHireRecord).map((r) => String(r.batch_id))
  )
  const incomingShRecords = other.records.filter(
    (r) => isIndependentSchoolHireRecord(r) && !existingBatchIds.has(String(r.batch_id))
  )
  if (!missingReceipts.length && !incomingShRecords.length) return formal
  const formalTempCfg = formalConfigs.find((cfg) => cfg.salaryTypeId === 'local-temporary')
  const otherTempCfg = otherConfigs.find((cfg) => cfg.salaryTypeId === 'local-temporary')
  const mergedColumns = [...(formalTempCfg?.columns ?? [])]
  for (const col of otherTempCfg?.columns ?? []) {
    if (!mergedColumns.some((item) => item.name === col.name)) {
      mergedColumns.push({ ...col, order: mergedColumns.length, raw: { ...(col.raw ?? {}) } })
    }
  }
  if (!mergedColumns.length) {
    mergedColumns.push({ code: '姓名', name: '姓名', order: 0, raw: {} })
  }
  const combinedReceipts = [...formalReceipts, ...missingReceipts]
  mergedColumns[0] = {
    ...mergedColumns[0],
    raw: { ...(mergedColumns[0].raw ?? {}), schoolHireCloses: combinedReceipts }
  }
  const mergedConfigs: HistorySalaryFieldConfig[] = [
    ...formalConfigs.filter((cfg) => cfg.salaryTypeId !== 'local-temporary'),
    {
      salaryTypeId: 'local-temporary',
      salaryCategory: formalTempCfg?.salaryCategory || otherTempCfg?.salaryCategory || '校聘工资',
      columns: mergedColumns
    }
  ]
  const formalPeriodId = formal.period.id
  const mergedRecords: Row[] = [
    ...formal.records,
    ...incomingShRecords.map((r) => ({ ...r, period_id: formalPeriodId }))
  ]
  const validRowCount = mergedRecords.filter(
    (r) => String(r.name ?? '').trim() !== '' && (String(r.id_card ?? '').trim() !== '' || r.salary_type_id === 'local-temporary')
  ).length
  const categories = Array.from(
    new Set(mergedRecords.map((r) => String(r.salary_category ?? '').trim()).filter(Boolean))
  ).sort()
  const mergedPeriod: Row = {
    ...formal.period,
    row_count: mergedRecords.length,
    valid_row_count: validRowCount,
    salary_categories: JSON.stringify(categories),
    field_configs_json: JSON.stringify(mergedConfigs)
  }
  const next: HistoryMonthSnapshot = {
    key: formal.key,
    period: mergedPeriod,
    records: mergedRecords,
    clock: formal.clock,
    hash: ''
  }
  next.hash = fingerprint(next)
  return next
}
async function retain(db: DatabaseConnection, change: SyncChange, local: HistoryMonthSnapshot, status: string): Promise<void> {
  await run(db, `INSERT INTO sync_conflicts(table_name,sync_uid,source_node_id,sequence,base_revision,local_revision,incoming_payload_json,local_payload_json,status,created_at)
    VALUES (?,?,?,?,0,0,?,?,?,?)`, [tables[0], keyOf(local.key), change.nodeId, change.sequence, JSON.stringify(change), JSON.stringify({ historyMonth: local }), status, now()])
}
async function supersedeLegacyConflicts(db: DatabaseConnection, local: HistoryMonthSnapshot, peer: HistoryMonthSnapshot): Promise<void> {
  const uids = new Set([local.period?.sync_uid, peer.period?.sync_uid, ...local.records.map(r => r.sync_uid), ...peer.records.map(r => r.sync_uid)].filter(Boolean))
  for (const row of await all<{ id: number; sync_uid: string; incoming_payload_json: string }>(db,
    "SELECT id,sync_uid,incoming_payload_json FROM sync_conflicts WHERE status='open' AND table_name IN ('history_salary_periods','history_salary_records')")) {
    const old = JSON.parse(row.incoming_payload_json)
    if (old.payload?.historyMonth) continue
    const v = old.payload?.values
    const parent = old.payload?.references?.period_id?.syncUid
    if (uids.has(row.sync_uid) || uids.has(parent) || (v?.unit_key === peer.key.unit && v?.year === peer.key.year && v?.month === peer.key.month)) {
      await run(db, "UPDATE sync_conflicts SET status='superseded-month',resolved_at=? WHERE id=?", [now(), row.id])
    }
  }
}
export async function receiveHistoryMonth(db: DatabaseConnection, change: SyncChange): Promise<'applied' | 'skipped' | 'conflict'> {
  const incoming = change.payload?.historyMonth as HistoryMonthSnapshot
  validate(incoming)
  if (hash(change.payload) !== change.contentHash) throw new Error('整月同步内容校验失败')
  const current = (await refresh(db, incoming.key)).snapshot
  const localDominates = dominates(current.clock, incoming.clock)
  const peerDominates = dominates(incoming.clock, current.clock)
  if (localDominates && !peerDominates) return 'skipped'
  await supersedeLegacyConflicts(db, current, incoming)
  const same = current.hash === incoming.hash
  let selected: HistoryMonthSnapshot | undefined
  if (same) {
    // 相同业务内容也统一身份，不能在未来又因两套行号重现同月冲突。
    // R-GZ-20261017-11：同一期间重导会只更换明细身份，选定依据必须包含明细 UID。
    selected = identity(current) <= identity(incoming) ? current : incoming
  } else if (localSealed(current) && incoming.period?.snapshot_source === 'integrated') {
    selected = mergeFormalWithIndependentSchoolHire(current, incoming)
  } else if (localSealed(incoming) && current.period?.snapshot_source === 'integrated') {
    selected = mergeFormalWithIndependentSchoolHire(incoming, current)
  } else if (peerDominates && !localDominates) selected = incoming
  else if (!current.period && Object.keys(current.clock).length === 0) selected = incoming
  if (!selected) {
    // 新版本到达时替换待选版本，旧版本留存但不再可点选。
    const pending = await all<{ id: number; incoming_payload_json: string }>(db, "SELECT id,incoming_payload_json FROM sync_conflicts WHERE status='open' AND sync_uid=?", [keyOf(incoming.key)])
    for (const row of pending) {
      const old = JSON.parse(row.incoming_payload_json).payload?.historyMonth as HistoryMonthSnapshot | undefined
      if (old && dominates(old.clock, incoming.clock)) return 'skipped'
      await run(db, "UPDATE sync_conflicts SET status='superseded-month',resolved_at=? WHERE id=?", [now(), row.id])
    }
    await retain(db, change, current, 'open')
    return 'conflict'
  }
  const nextClock = mergeClock(current.clock, incoming.clock)
  if (selected.hash !== current.hash && selected.hash !== incoming.hash) {
    const self = await ensureLocalSyncNode(db)
    nextClock[self.node_id] = (nextClock[self.node_id] ?? 0) + 1
  }
  const merged = { ...selected, clock: nextClock }
  if (!same) await retain(db, change, current, 'auto-month')
  if (selected !== current || selected.hash !== current.hash || identity(selected) !== identity(current)) {
    if (merged.hash !== current.hash || identity(merged) !== identity(current)) await replace(db, merged)
  }
  const echo = identity(selected) !== identity(incoming) || selected.hash !== incoming.hash || !equalClock(merged.clock, incoming.clock)
  await save(db, { snapshot: merged, pending: echo })
  await run(db, "UPDATE sync_conflicts SET status='superseded-month',resolved_at=? WHERE status='open' AND sync_uid=?", [now(), keyOf(incoming.key)])
  return 'applied'
}

export async function resolveHistoryMonth(db: DatabaseConnection, conflictId: number, decision: 'keep-local' | 'take-peer'): Promise<void> {
  const row = await get<{ incoming_payload_json: string; local_payload_json: string }>(db, "SELECT incoming_payload_json,local_payload_json FROM sync_conflicts WHERE id=? AND status='open'", [conflictId])
  if (!row) throw new Error('整月冲突已处理，请刷新')
  const incoming = JSON.parse(row.incoming_payload_json).payload.historyMonth as HistoryMonthSnapshot
  const shown = JSON.parse(row.local_payload_json).historyMonth as HistoryMonthSnapshot
  const current = (await refresh(db, incoming.key)).snapshot
  if (current.hash !== shown.hash || !equalClock(current.clock, shown.clock)) throw new Error('本月数据已变化，请刷新冲突列表后重新核对')
  const self = await ensureLocalSyncNode(db)
  const clock = mergeClock(current.clock, incoming.clock)
  clock[self.node_id] = (clock[self.node_id] ?? 0) + 1
  const selected = { ...(decision === 'keep-local' ? current : incoming), clock }
  validate(selected)
  await replace(db, selected)
  await save(db, { snapshot: selected, pending: false })
  const peer = await get<{ node_id: string }>(db, "SELECT node_id FROM sync_nodes WHERE role='peer' LIMIT 1")
  const peerCursor = peer
    ? ((await get<{ cursor: number }>(
        db,
        'SELECT cursor FROM sync_peer_cursors WHERE peer_node_id=? AND source_node_id=?',
        [peer.node_id, self.node_id]
      ))?.cursor ?? 0)
    : 0
  await run(
    db,
    `UPDATE sync_change_log
        SET voided = 1
      WHERE node_id = ? AND table_name = ? AND sync_uid = ? AND sequence > ? AND voided = 0`,
    [self.node_id, tables[0], keyOf(selected.key), peerCursor]
  )
  await enqueue(db, selected)
  await run(db, 'UPDATE sync_conflicts SET status=?,resolved_at=? WHERE id=?', [decision === 'keep-local' ? 'kept-local' : 'took-peer', now(), conflictId])
}

export async function refreshHistoryConflict(db: DatabaseConnection, id: number, snapshot: HistoryMonthSnapshot): Promise<HistoryMonthSnapshot> {
  const current = (await refresh(db, snapshot.key)).snapshot
  await run(db, 'UPDATE sync_conflicts SET local_payload_json=? WHERE id=? AND status=\'open\'', [JSON.stringify({ historyMonth: current }), id])
  return current
}

export async function historyBaselineStates(db: DatabaseConnection): Promise<HistoryMonthSnapshot[]> {
  const states = await refreshAll(db)
  for (const state of states) await save(db, { ...state, pending: false })
  return states.map(state => state.snapshot)
}
export async function adoptHistoryBaselineStates(db: DatabaseConnection, snapshots: HistoryMonthSnapshot[]): Promise<void> {
  for (const snapshot of snapshots) {
    validate(snapshot)
    const current = await readMonth(db, snapshot.key)
    if (current.hash !== snapshot.hash) throw new Error('首次同步整月历史校验不一致')
    await save(db, { snapshot: { ...current, clock: snapshot.clock }, pending: false })
  }
}

export function historyConflictView(local: HistoryMonthSnapshot, peer: HistoryMonthSnapshot) {
  const differences: Array<{ person: string; field: string; local: string; peer: string }> = []
  const text = (v: unknown) => v === undefined || v === null ? '—' : typeof v === 'object' ? canonicalizeForHash(v) : String(v)
  const add = (person: string, field: string, a: unknown, b: unknown) => { if (text(a) !== text(b)) differences.push({ person, field, local: text(a), peer: text(b) }) }
  const source = (s: HistoryMonthSnapshot) => !s.period ? '无此月份（已删除或尚未建立）' : localSealed(s) ? '本地月结封存' : s.period.snapshot_source === 'local' ? '本地历史' : '一体化或文件回补'
  add('整月', '档案来源', source(local), source(peer))
  add('整月', '人员明细行数', local.records.length, peer.records.length)
  const index = (snapshot: HistoryMonthSnapshot) => {
    const map = new Map<string, Row>()
    for (const record of [...snapshot.records].sort((a, b) => canonicalizeForHash(business(a)).localeCompare(canonicalizeForHash(business(b))))) {
      const base = canonicalizeForHash([record.id_card, record.salary_type_id, record.batch_id])
      let key = base, suffix = 1
      while (map.has(key)) key = base + '#' + ++suffix
      map.set(key, record)
    }
    return map
  }
  const a = index(local), b = index(peer)
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(key), right = b.get(key), row = left ?? right!
    const person = [row.name, row.id_card, row.salary_category, row.batch_name].filter(Boolean).join(' / ')
    if (!left || !right) add(person, '人员明细', left ? '存在' : '不存在', right ? '存在' : '不存在')
    const values = (r?: Row): Row => r ? { 姓名: r.name, 工资类别: r.salary_category, 工资批次: r.batch_name, 单位: r.unit_name,
      ...(typeof r.values_json === 'string' ? JSON.parse(r.values_json) : business(r)) } : {}
    const l = values(left), r = values(right)
    for (const field of new Set([...Object.keys(l), ...Object.keys(r)])) add(person, field, l[field], r[field])
    if (left && right && canonicalizeForHash(business(left)) !== canonicalizeForHash(business(right)) && !differences.some(d => d.person === person)) {
      add(person, '其他原始业务内容', business(left), business(right))
    }
  }
  if (local.period && peer.period && canonicalizeForHash(business(local.period)) !== canonicalizeForHash(business(peer.period))) {
    for (const [key, label] of [['field_configs_json', '历史字段配置'], ['salary_categories', '工资类别清单'], ['sealed', '封存标记']] as const) add('整月', label, local.period[key], peer.period[key])
  }
  const total = (s: HistoryMonthSnapshot): string | null => {
    let cents = 0
    for (const row of s.records) {
      const values = typeof row.values_json === 'string' ? JSON.parse(row.values_json) : {}
      const field = ['实发合计', '实发工资合计', '实发工资', '实发金额'].find(k => values[k] !== undefined && values[k] !== null && String(values[k]).trim() !== '')
      if (!field) return null
      const amount = Number(String(values[field]).replace(/,/g, ''))
      if (!Number.isFinite(amount)) return null
      cents += Math.round(amount * 100)
      if (!Number.isSafeInteger(cents)) return null
    }
    return (cents / 100).toFixed(2)
  }
  return { label: `${local.key.year}年${local.key.month}月`, localCount: local.records.length, peerCount: peer.records.length,
    localDeleted: !local.period, peerDeleted: !peer.period, localActualPay: total(local), peerActualPay: total(peer), differences }
}
