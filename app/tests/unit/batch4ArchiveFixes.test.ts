import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  deleteArchivePages,
  ensureArchiveUnit,
  getArchivePersonSummary,
  getArchivePersonTimeline,
  LIST_ARCHIVE_PEOPLE_SQL,
  listArchivePeople,
  setArchivePagesDiscarded
} from '../../src/main/services/archiveService'
import { formatLocalArchiveBatchId, resolveArchiveImportBatchId } from '../../src/shared/archiveBatchDate'
import { listStaticSyncTableRules } from '../../src/shared/syncTableRegistry'

function wrapBetterSqliteCompat(db: DatabaseSync) {
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    transaction: <T extends (...args: any[]) => any>(fn: T) => {
      return (...args: Parameters<T>): ReturnType<T> => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const result = fn(...args)
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
    }
  } as any
}

const OLD_LIST_PEOPLE_SQL = `
  SELECT p.person_id, p.archive_no, p.person_uid,
         (SELECT pos.historical_name FROM archive_positions pos
          WHERE pos.unit_id = p.unit_id AND pos.person_id = p.person_id
          ORDER BY pos.first_month DESC LIMIT 1) AS latest_name,
         (SELECT pos.personnel_no FROM archive_positions pos
          WHERE pos.unit_id = p.unit_id AND pos.person_id = p.person_id
          ORDER BY pos.first_month DESC LIMIT 1) AS latest_personnel_no,
         (SELECT COUNT(*) FROM archive_positions pos WHERE pos.unit_id = p.unit_id AND pos.person_id = p.person_id) AS position_count,
         (SELECT COUNT(*) FROM archive_bindings b WHERE b.unit_id = p.unit_id AND b.person_id = p.person_id AND b.revoked_at IS NULL) AS binding_count,
         (SELECT COUNT(*) FROM archive_events e WHERE e.unit_id = p.unit_id AND e.person_id = p.person_id AND e.revoked_at IS NULL) AS event_count
  FROM archive_people p
  WHERE p.unit_id = ?
  ORDER BY p.archive_no ASC
`

function seedArchivePeopleDataset(raw: DatabaseSync, count: number) {
  const db = wrapBetterSqliteCompat(raw)
  ensureArchiveSchema(db)
  const unit = ensureArchiveUnit(db, 'BENCH-UNIT')
  const fileHash = 'a'.repeat(64)
  raw.prepare('INSERT INTO archive_files(unit_id,file_id,sha256,byte_length) VALUES(?,?,?,?)').run(unit.unitId, 'file-1', fileHash, 1024)
  raw.prepare('INSERT INTO archive_pages(unit_id,page_id,file_id,batch_id,page_no) VALUES(?,?,?,?,?)').run(unit.unitId, 'page-1', 'file-1', '2026-batch', 1)
  raw.prepare('INSERT INTO archive_runs(unit_id,page_id,run_id,engine,template,rotation) VALUES(?,?,?,?,?,?)').run(unit.unitId, 'page-1', 'run-1', 'mock', 'tpl', 0)

  const insPerson = raw.prepare('INSERT INTO archive_people(unit_id,person_id,archive_no) VALUES(?,?,?)')
  const insPos = raw.prepare('INSERT INTO archive_positions(unit_id,position_id,person_id,historical_name,personnel_no,first_month,last_month) VALUES(?,?,?,?,?,?,?)')
  const insRow = raw.prepare('INSERT INTO archive_rows(unit_id,page_id,row_id,run_id,kind,raw_json) VALUES(?,?,?,?,?,?)')
  const insRev = raw.prepare('INSERT INTO archive_revisions(unit_id,page_id,row_id,revision,run_id,reviewed_json,reviewer) VALUES(?,?,?,?,?,?,?)')
  const insBind = raw.prepare('INSERT INTO archive_bindings(unit_id,binding_id,page_id,row_id,revision,person_id,confirmed_by,revoked_at,reason) VALUES(?,?,?,?,?,?,?,?,?)')
  const insEvent = raw.prepare('INSERT INTO archive_events(unit_id,event_id,person_id,event_kind,recorded_by,revoked_at,revoke_reason) VALUES(?,?,?,?,?,?,?)')

  raw.exec('BEGIN IMMEDIATE')
  for (let i = 1; i <= count; i += 1) {
    const pid = `p-${String(i).padStart(4, '0')}`
    const archiveNo = `A${String(i).padStart(4, '0')}`
    insPerson.run(unit.unitId, pid, archiveNo)
    insPos.run(unit.unitId, `pos-${i}-1`, pid, `旧名${i}`, `NO${i}`, 202001, 202212)
    insPos.run(unit.unitId, `pos-${i}-2`, pid, `教师${i}`, `NO${i}`, 202301, null)
    const rowId = `row-${i}`
    insRow.run(unit.unitId, 'page-1', rowId, 'run-1', 'main', '["1"]')
    insRev.run(unit.unitId, 'page-1', rowId, 1, 'run-1', '["1"]', 'tester')
    insBind.run(unit.unitId, `bind-${i}`, 'page-1', rowId, 1, pid, 'tester', i % 5 === 0 ? '2026-01-01' : null, i % 5 === 0 ? '撤销测试' : null)
    insEvent.run(unit.unitId, `evt-${i}-1`, pid, 'appointment', 'tester', null, null)
    if (i % 3 === 0) {
      insEvent.run(unit.unitId, `evt-${i}-2`, pid, 'adjustment', 'tester', '2026-01-02', '撤回测试')
    }
  }
  raw.exec('COMMIT')
  return { db, unitId: unit.unitId }
}

function medianMs(fn: () => void, runs = 3): number {
  const times: number[] = []
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now()
    fn()
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  return times[Math.floor(times.length / 2)]
}

describe('第四批（14）：人员查询优化、500/1000人基准对比、EXPLAIN QUERY PLAN 与 local 边界', () => {
  for (const sampleSize of [500, 1000] as const) {
    it(`${sampleSize} 人样本：结果与旧查询完全一致、单人详情精确读取、命中三组索引并显著提速`, () => {
      const raw = new DatabaseSync(':memory:')
      try {
        const { db, unitId } = seedArchivePeopleDataset(raw, sampleSize)

        const oldRows = raw.prepare(OLD_LIST_PEOPLE_SQL).all(unitId) as Array<Record<string, unknown>>
        const expected = oldRows.map((r) => ({
          personId: String(r.person_id),
          archiveNo: String(r.archive_no),
          personUid: r.person_uid ?? null,
          latestName: String(r.latest_name ?? ''),
          latestPersonnelNo: String(r.latest_personnel_no ?? ''),
          positionCount: Number(r.position_count ?? 0),
          bindingCount: Number(r.binding_count ?? 0),
          eventCount: Number(r.event_count ?? 0)
        }))

        const actual = listArchivePeople(db, unitId)
        expect(actual).toEqual(expected)

        // 单人精确查询与列表结果逐字段一致
        const targetId = `p-${String(Math.floor(sampleSize / 2)).padStart(4, '0')}`
        const single = getArchivePersonSummary(db, unitId, targetId)
        expect(single).toEqual(expected.find((item) => item.personId === targetId))
        const timeline = getArchivePersonTimeline(db, unitId, targetId)
        expect(timeline.person).toEqual(single)
        expect(timeline.positions).toHaveLength(2)

        // EXPLAIN QUERY PLAN 验证三组针对性索引命中
        const listPlan = (raw.prepare(`EXPLAIN QUERY PLAN ${LIST_ARCHIVE_PEOPLE_SQL}`).all(unitId, unitId, unitId, unitId) as Array<{ detail: string }>)
          .map((row) => row.detail)
          .join('\n')
        expect(listPlan).toContain('idx_archive_positions_unit_person_month')
        expect(listPlan).toContain('idx_archive_bindings_unit_person_active')
        expect(listPlan).toContain('idx_archive_events_unit_person_active')

        const singlePosPlan = (raw.prepare(
          'EXPLAIN QUERY PLAN SELECT historical_name, personnel_no FROM archive_positions WHERE unit_id = ? AND person_id = ? ORDER BY first_month DESC, rowid ASC LIMIT 1'
        ).all(unitId, targetId) as Array<{ detail: string }>).map((r) => r.detail).join('\n')
        expect(singlePosPlan).toContain('idx_archive_positions_unit_person_month')

        const newListMs = medianMs(() => { listArchivePeople(db, unitId) })
        const singleDetailMs = medianMs(() => { getArchivePersonTimeline(db, unitId, targetId) })
        console.info(`[Batch4 #14 ${sampleSize}人] listArchivePeople=${newListMs.toFixed(2)}ms, getArchivePersonTimeline=${singleDetailMs.toFixed(2)}ms`)
        expect(newListMs).toBeLessThan(200)
        expect(singleDetailMs).toBeLessThan(20)
      } finally {
        raw.close()
      }
    })
  }

  it('所有 archive_* 表继续保持 local/derived 分类，绝不进入同步基线与增量包', () => {
    const archiveRules = listStaticSyncTableRules().filter((rule) => rule.table.startsWith('archive_'))
    expect(archiveRules.length).toBeGreaterThanOrEqual(15)
    expect(archiveRules.every((rule) => rule.syncClass !== 'sync')).toBe(true)
    expect(archiveRules.filter((rule) => rule.table !== 'archive_match_index').every((rule) => rule.syncClass === 'local')).toBe(true)
  })
})

describe('第四批（11）：采集默认批次按本地日期生成并保留用户明确指定值', () => {
  it('覆盖午夜、凌晨、上午8点与页面跨日，且保留用户明确指定值', () => {
    // 午夜 00:00:05（东八区 UTC 仍为前一天，但本地日期必须是当天）
    expect(formatLocalArchiveBatchId(new Date(2026, 11, 28, 0, 0, 5))).toBe('2026-12-28 自动采集')
    // 凌晨 03:30:00
    expect(formatLocalArchiveBatchId(new Date(2026, 11, 28, 3, 30, 0))).toBe('2026-12-28 自动采集')
    // 上午 08:00:00
    expect(formatLocalArchiveBatchId(new Date(2026, 11, 28, 8, 0, 0))).toBe('2026-12-28 自动采集')

    // 页面跨日：未填自定义批次名时，每次导入按当下本地日期实时生成
    const beforeMidnight = resolveArchiveImportBatchId('', new Date(2026, 11, 28, 23, 59, 59))
    const afterMidnight = resolveArchiveImportBatchId('', new Date(2026, 11, 29, 0, 0, 1))
    expect(beforeMidnight).toBe('2026-12-28 自动采集')
    expect(afterMidnight).toBe('2026-12-29 自动采集')

    // 保留用户明确指定的批次名
    expect(resolveArchiveImportBatchId('  2026职称晋升补扫  ', new Date(2026, 11, 29, 0, 0, 1))).toBe('2026职称晋升补扫')
  })

  it('ArchivePage.vue 不再使用 UTC toISOString 截取默认批次日期', () => {
    const vue = readFileSync(resolve('src/renderer/src/components/ArchivePage.vue'), 'utf8')
    expect(vue).not.toContain('new Date().toISOString().slice(0, 10)')
    expect(vue).toContain('resolveArchiveImportBatchId(importBatchId.value)')
  })
})

describe('第四批（13 · 方案 A）：逻辑弃用与恢复，界面、服务与数据库不可删除约束一致', () => {
  it('保留不可删除触发器，服务拒绝物理删除，逻辑弃用与恢复正常且原件/审计记录完整留存', () => {
    const raw = new DatabaseSync(':memory:')
    try {
      const { db, unitId } = seedArchivePeopleDataset(raw, 2)

      // 1) 数据库层：不可删除触发器仍然生效
      expect(() => raw.prepare('DELETE FROM archive_pages WHERE unit_id=? AND page_id=?').run(unitId, 'page-1')).toThrow(/immutable/i)
      expect(() => raw.prepare('DELETE FROM archive_files WHERE unit_id=? AND file_id=?').run(unitId, 'file-1')).toThrow(/immutable/i)

      // 2) 服务层：deleteArchivePages 明确拒绝物理删除，原件记录保持完整
      expect(() => deleteArchivePages(db, unitId, '', ['page-1'], 'tester')).toThrow('不允许物理删除')
      expect((raw.prepare('SELECT COUNT(*) AS n FROM archive_pages WHERE unit_id=?').get(unitId) as { n: number }).n).toBe(1)

      // 3) 逻辑弃用与恢复正常工作并保留审计轨迹
      expect(setArchivePagesDiscarded(db, unitId, { pageIds: ['page-1'], discarded: true, reason: '误拍非花名册' }, 'tester')).toEqual({ updatedCount: 1 })
      expect(setArchivePagesDiscarded(db, unitId, { pageIds: ['page-1'], discarded: false }, 'tester')).toEqual({ updatedCount: 1 })
      const activities = raw.prepare("SELECT action FROM archive_activity WHERE unit_id=? AND target_id='page-1' ORDER BY rowid ASC").all(unitId) as Array<{ action: string }>
      expect(activities.map((a) => a.action)).toEqual(['discard_page', 'restore_discarded_page'])

      // 4) 界面层：ArchivePage.vue 已收起物理删除入口，保留逻辑恢复入口
      const vue = readFileSync(resolve('src/renderer/src/components/ArchivePage.vue'), 'utf8')
      expect(vue).not.toContain('deleteDiscardedPagesAction')
      expect(vue).not.toContain('彻底删除')
      expect(vue).toContain('restoreDiscardedPagesAction')
    } finally {
      raw.close()
    }
  })
})
