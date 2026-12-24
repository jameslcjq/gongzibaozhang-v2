import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  batchCreateArchivePeopleFromCandidates,
  buildArchiveAuditSummary,
  confirmArchiveBinding,
  createArchivePerson,
  ensureArchiveUnit,
  getArchiveOverview,
  getArchivePageDetail,
  getArchivePersonTimeline,
  importArchiveBatchFiles,
  listArchiveBatches,
  listArchiveBatchPages,
  listSalaryCandidatePeople,
  markArchiveRowVoided,
  readArchiveFilePreview,
  recordArchiveEvent,
  recordArchiveOcrRun,
  revokeArchiveBinding,
  saveArchiveReviewRevision,
  saveArchivePageYearOverride,
  getArchivePageYearOverride
} from '../../src/main/services/archiveService'

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

const JPG_1 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('WORKFLOW-JPG-1')])
const PNG_3 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('WORKFLOW-PNG-3')
])

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'archive-workflow-'))
})

afterEach(() => {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

describe('阶段 3 工资档案服务完整业务闭环', () => {
  it('未知年份按图片单独确认，邻页、原始识别和复核保留，重新识别后归属仍有效', () => {
    const db = new Sqlite(':memory:')
    try {
      ensureArchiveSchema(db)
      const unit = ensureArchiveUnit(db, 'SYNTH')
      const imported = importArchiveBatchFiles(db, join(root,'originals'), {
        unitId: unit.unitId, batchId: '2026-12-24 自动采集', actor: '测试',
        files: [{ fileName: 'p1.jpg', bytes: JPG_1, pageNo: 1 }, { fileName: 'p2.png', bytes: PNG_3, pageNo: 2 }]
      })
      const [p1,p2] = imported.items.map(x=>x.pageId!)
      for (const pageId of [p1,p2]) recordArchiveOcrRun(db, {unitId:unit.unitId,pageId,engine:'test',template:'test',rotation:0,actor:'测试',rows:[{kind:'main',cells:['1','测试人','100']}]})
      expect(listArchiveBatches(db,unit.unitId)[0].pageYears).toEqual({[p1]:[0],[p2]:[0]})
      const prior = getArchivePageDetail(db,unit.unitId,p1)
      saveArchivePageYearOverride(db,unit.unitId,{pageId:p1,archiveYear:2020},'测试')
      expect(listArchiveBatches(db,unit.unitId)[0].pageYears).toEqual({[p1]:[2020],[p2]:[0]})
      expect(getArchivePageDetail(db,unit.unitId,p1)).toEqual(prior)
      recordArchiveOcrRun(db, {unitId:unit.unitId,pageId:p1,engine:'test',template:'new',rotation:0,actor:'测试',rows:[{kind:'main',cells:['1','测试人','100']}]})
      expect(getArchivePageYearOverride(db,unit.unitId,p1)).toBe(2020)
      expect(listArchiveBatches(db,unit.unitId)[0].pageYears?.[p1]).toEqual([2020])
      saveArchivePageYearOverride(db,unit.unitId,{pageId:p1,archiveYear:null},'测试')
      expect(listArchiveBatches(db,unit.unitId)[0].pageYears).toEqual({[p1]:[0],[p2]:[0]})
      expect(db.prepare("SELECT COUNT(*) n FROM archive_activity WHERE action='update_page_year'").get()).toEqual({n:2})
    } finally { db.close() }
  })

  it('批量采集检缺页去重、未知版式防误绑定、复核保留原值、撤销重绑、资格聘任分开且不碰工资表', () => {
    const originalsRoot = join(root, 'originals')
    const db = new Sqlite(join(root, 'salary.sqlite'))
    try {
      db.pragma('foreign_keys = ON')
      db.exec(`CREATE TABLE payroll_guard(id INTEGER PRIMARY KEY, amount INTEGER NOT NULL);
        INSERT INTO payroll_guard VALUES(1, 88888);`)
      ensureArchiveSchema(db)

      const unit = ensureArchiveUnit(db, '019023', 'hub_school_019023')
      expect(ensureArchiveUnit(db, '019023').unitId).toBe(unit.unitId)

      // 1) 批量导入第 1 页、第 3 页（缺第 2 页）及重复第 1 页（跳过不覆盖）
      const imported = importArchiveBatchFiles(db, originalsRoot, {
        unitId: unit.unitId,
        batchId: '2026-调资审批',
        actor: '经办人甲',
        files: [
          { fileName: 'page_01.jpg', bytes: JPG_1, pageNo: 1 },
          { fileName: 'page_03.png', bytes: PNG_3, pageNo: 3 },
          { fileName: 'page_01_dup.jpg', bytes: JPG_1, pageNo: 1 }
        ]
      })
      expect(imported.importedCount).toBe(2)
      expect(imported.skippedCount).toBe(1)
      expect(imported.missingPageNos).toEqual([2])

      // 再次向同一批次以第 4 页导入相同原件字节，验证按单位+哈希去重
      const dedup = importArchiveBatchFiles(db, originalsRoot, {
        unitId: unit.unitId,
        batchId: '2026-调资审批',
        actor: '经办人甲',
        files: [{ fileName: 'page_04.jpg', bytes: JPG_1, pageNo: 4 }]
      })
      expect(dedup.importedCount).toBe(0)
      expect(dedup.skippedCount).toBe(1)
      expect(dedup.items[0].pageId).toBeUndefined()
      expect(dedup.deduplicatedCount).toBe(1)

      const batches = listArchiveBatches(db, unit.unitId)
      expect(batches).toHaveLength(1)
      expect(batches[0].missingPageNos).toEqual([2])

      const page1Id = imported.items[0].pageId!
      const file1Id = imported.items[0].fileId!

      // 2) 记录识别/拆行：1 条主行 + 1 条未知版式行
      const run = recordArchiveOcrRun(db, {
        unitId: unit.unitId,
        pageId: page1Id,
        engine: 'm5',
        template: '24',
        rotation: 0,
        actor: '经办人甲',
        rows: [
          { kind: 'main', cells: ['0001', '模拟教师', '3500'] },
          { kind: 'unknown', cells: ['未知版式文本'] }
        ]
      })
      const [mainRowId, unknownRowId] = run.rowIds

      // 建档人员
      const person = createArchivePerson(
        db,
        unit.unitId,
        { archiveNo: 'A-0001', historicalName: '模拟教师', personnelNo: '0001', firstMonth: 202401 },
        '复核人乙'
      )

      // 3) 未知版式即使保存复核版也不能绑定；主行未复核也不能绑定
      const unknownRev = saveArchiveReviewRevision(
        db,
        unit.unitId,
        { pageId: page1Id, rowId: unknownRowId, runId: run.runId, reviewedCells: ['人工备注'] },
        '复核人乙'
      )
      expect(() =>
        confirmArchiveBinding(
          db,
          unit.unitId,
          { pageId: page1Id, rowId: unknownRowId, revision: unknownRev.revision, personId: person.personId },
          '复核人乙'
        )
      ).toThrow('requires current reviewed main row')

      // 4) 主行复核 v1 保留原值 → 绑定 → 绑定后禁止直接再复核 → 带理由撤销 → 复核 v2 → 重新绑定
      const v1 = saveArchiveReviewRevision(
        db,
        unit.unitId,
        { pageId: page1Id, rowId: mainRowId, runId: run.runId, reviewedCells: ['0001', '模拟教师', '3550'] },
        '复核人乙'
      )
      const bind1 = confirmArchiveBinding(
        db,
        unit.unitId,
        { pageId: page1Id, rowId: mainRowId, revision: v1.revision, personId: person.personId },
        '复核人乙'
      )
      expect(() =>
        saveArchiveReviewRevision(
          db,
          unit.unitId,
          { pageId: page1Id, rowId: mainRowId, runId: run.runId, reviewedCells: ['0001', '模拟教师', '3600'] },
          '复核人乙'
        )
      ).toThrow('revoke first')

      expect(() => revokeArchiveBinding(db, unit.unitId, { bindingId: bind1.bindingId, reason: '   ' }, '复核人乙')).toThrow(
        '理由'
      )
      revokeArchiveBinding(db, unit.unitId, { bindingId: bind1.bindingId, reason: '金额核对修正' }, '复核人乙')

      const v2 = saveArchiveReviewRevision(
        db,
        unit.unitId,
        { pageId: page1Id, rowId: mainRowId, runId: run.runId, reviewedCells: ['0001', '模拟教师', '3600'] },
        '复核人丙'
      )
      const bind2 = confirmArchiveBinding(
        db,
        unit.unitId,
        { pageId: page1Id, rowId: mainRowId, revision: v2.revision, personId: person.personId },
        '复核人丙'
      )

      // 原识别值 3500 完好保留，最新复核为 v2 (3600)
      const detail = getArchivePageDetail(db, unit.unitId, page1Id)
      const mainRow = detail.rows.find((r) => r.rowId === mainRowId)!
      expect(mainRow.rawCells).toEqual(['0001', '模拟教师', '3500'])
      expect(mainRow.latestRevision?.revision).toBe(2)
      expect(mainRow.latestRevision?.reviewedCells).toEqual(['0001', '模拟教师', '3600'])
      expect(mainRow.activeBinding?.bindingId).toBe(bind2.bindingId)

      // 5) 资格取得与岗位聘任分开记录
      recordArchiveEvent(
        db,
        unit.unitId,
        { personId: person.personId, eventKind: 'qualification', approvalDate: '2026-06-10', basisRef: '职称证-01' },
        '人事丁'
      )
      recordArchiveEvent(
        db,
        unit.unitId,
        {
          personId: person.personId,
          eventKind: 'appointment',
          approvalDate: '2026-09-01',
          benefitMonth: 202610,
          payMonth: 202611,
          amountCents: 360000,
          rawAmountText: '3600',
          basisRef: '聘任文-02',
          bindingId: bind2.bindingId
        },
        '工资戊'
      )
      const timeline = getArchivePersonTimeline(db, unit.unitId, person.personId)
      expect(timeline.events).toHaveLength(2)
      expect(timeline.bindings).toHaveLength(2)

      // 6) 受控查看原图：返回 dataUrl，不泄露路径，并记录不可变审计
      const preview = readArchiveFilePreview(db, originalsRoot, unit.unitId, file1Id, '复核人丙')
      expect(preview.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
      expect(JSON.stringify(preview)).not.toContain(root)
      const view = (hash: string) => readArchiveFilePreview(db, originalsRoot, unit.unitId, file1Id, '复核人丙', [], hash)
      expect(view(preview.sha256)).toEqual({ ...preview, dataUrl: '' })
      expect(view('stale')).toEqual(preview)
      expect(db.prepare("SELECT COUNT(*) n FROM archive_activity WHERE action='view_original'").get()).toEqual({ n: 3 })

      const audit = buildArchiveAuditSummary(db, originalsRoot)
      expect(audit.healthy).toBe(true)
      expect(audit.verifiedCount).toBe(2)

      const overview = getArchiveOverview(db, unit)
      expect(overview.stats.activeBindings).toBe(1)
      expect(overview.stats.events).toBe(2)

      // 工资测试表全程零变动
      expect(db.prepare('SELECT amount FROM payroll_guard WHERE id = 1').get()).toEqual({ amount: 88888 })
      // 不可变审计记录齐全
      expect((db.prepare('SELECT COUNT(*) AS n FROM archive_activity').get() as { n: number }).n).toBeGreaterThanOrEqual(9)

      // 7) 标记纸面划掉/作废行：保留原值但禁止绑定
      const voidRun = recordArchiveOcrRun(db, {
        unitId: unit.unitId,
        pageId: page1Id,
        engine: 'm5',
        template: 'grid-26col',
        rotation: 1,
        actor: '经办人甲',
        rows: [{ kind: 'main', cells: ['7', '0008', '划掉示例', '3500'] }]
      })
      const voidRowId = voidRun.rowIds[0]
      const voidRev = markArchiveRowVoided(
        db,
        unit.unitId,
        { pageId: page1Id, rowId: voidRowId, runId: voidRun.runId, reason: '纸面手动画线划掉' },
        '复核人丙'
      )
      const afterVoidDetail = getArchivePageDetail(db, unit.unitId, page1Id)
      const voidedRow = afterVoidDetail.rows.find((r) => r.rowId === voidRowId)!
      expect(voidedRow.voided).toBe(true)
      expect(voidedRow.rawCells).toEqual(['7', '0008', '划掉示例', '3500'])
      expect(() =>
        confirmArchiveBinding(
          db,
          unit.unitId,
          { pageId: page1Id, rowId: voidRowId, revision: voidRev.revision, personId: person.personId },
          '复核人丙'
        )
      ).toThrow('划掉/作废')

      // 8) 只读三张工资表拉取候选人员并一键批量建档（自动写身份哈希，重复建档自动跳过）
      db.exec(`CREATE TABLE "在职工资"("姓名" TEXT, "证件号码*" TEXT, "人员编号" TEXT);
        INSERT INTO "在职工资" VALUES('候选教师A', '321322199505051234', '0099'), ('候选教师B', '321322199606065678', '0100');`)
      const candidates = listSalaryCandidatePeople(db, unit.unitId, unit.unitKey)
      expect(candidates).toHaveLength(2)
      expect(candidates[0].identityHash).toHaveLength(64)
      expect(candidates[0].identityMask).toContain('***')

      const batchCreated = batchCreateArchivePeopleFromCandidates(
        db,
        unit.unitId,
        candidates.map((c) => ({
          archiveNo: c.suggestedArchiveNo,
          historicalName: c.name,
          personnelNo: c.personnelNo,
          firstMonth: c.suggestedFirstMonth,
          identityHash: c.identityHash,
          identityMask: c.identityMask
        })),
        '复核人丙'
      )
      expect(batchCreated.createdCount).toBe(2)
      expect(batchCreated.skippedCount).toBe(0)
      // 再次导入同一批候选自动跳过，且已在工资表候选里标为 alreadyInArchive
      const candidatesAfter = listSalaryCandidatePeople(db, unit.unitId, unit.unitKey)
      expect(candidatesAfter.every((c) => c.alreadyInArchive)).toBe(true)
      const dupCreate = batchCreateArchivePeopleFromCandidates(
        db,
        unit.unitId,
        candidates.map((c) => ({
          archiveNo: c.suggestedArchiveNo,
          historicalName: c.name,
          personnelNo: c.personnelNo,
          firstMonth: c.suggestedFirstMonth,
          identityHash: c.identityHash,
          identityMask: c.identityMask
        })),
        '复核人丙'
      )
      expect(dupCreate.createdCount).toBe(0)
      expect(dupCreate.skippedCount).toBe(2)
      expect((db.prepare('SELECT COUNT(*) AS n FROM "在职工资"').get() as { n: number }).n).toBe(2)
    } finally {
      db.close()
    }
  })
})

describe('档案批量聚合统计保留历史和单位边界', () => {
  it('重复OCR、修订、撤销绑定不会形成笛卡尔积，最新撤回和方向状态正确', () => {
    const db = new Sqlite(':memory:')
    try {
      db.pragma('foreign_keys = ON')
      ensureArchiveSchema(db)
      const batch = '2026-batch'
      for (const u of ['u1', 'u2']) {
        db.prepare('INSERT INTO archive_units(unit_id,unit_key) VALUES(?,?)').run(u, u)
        db.prepare('INSERT INTO archive_people(unit_id,person_id,archive_no) VALUES(?,?,?)').run(u, 'teacher', 'archive-no')
        for (const [id, n] of [['p1', 1], ['p2', 2]] as const) {
          db.prepare('INSERT INTO archive_files(unit_id,file_id,sha256,byte_length) VALUES(?,?,?,?)').run(u, id, String(n).repeat(64), 100)
          db.prepare('INSERT INTO archive_pages(unit_id,page_id,file_id,batch_id,page_no) VALUES(?,?,?,?,?)').run(u, id, id, batch, n)
        }
        for (const r of ['run1', 'run2']) {
          db.prepare('INSERT INTO archive_runs(unit_id,page_id,run_id,engine,template,rotation) VALUES(?,?,?,?,?,0)').run(u, 'p1', r, 'synthetic', 'test')
        }
        for (const [row, run] of [['r1','run1'], ['r1','run2'], ['r2','run2']]) {
          db.prepare("INSERT INTO archive_rows(unit_id,page_id,row_id,run_id,kind,raw_json) VALUES(?,?,?,?,'main','[]')").run(u, 'p1', row, run)
        }
        for (const [row, revision, run] of [['r1',1,'run1'], ['r1',2,'run2'], ['r2',1,'run2']]) {
          db.prepare("INSERT INTO archive_revisions(unit_id,page_id,row_id,revision,run_id,reviewed_json,reviewer) VALUES(?,?,?,?,?,'[]','tester')").run(u, 'p1', row, revision, run)
        }
        db.prepare("INSERT INTO archive_bindings(unit_id,binding_id,page_id,row_id,revision,person_id,confirmed_by) VALUES(?,?,?,?,?,?,'tester')").run(u, 'b1', 'p1', 'r1', 2, 'teacher')
        db.prepare("INSERT INTO archive_bindings(unit_id,binding_id,page_id,row_id,revision,person_id,confirmed_by,revoked_at,reason) VALUES(?,?,?,?,?,?,'tester','2026-01-01','synthetic revoke')").run(u, 'b2', 'p1', 'r2', 1, 'teacher')
        const job = db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,payload_json,created_by) VALUES(?,?,?,?,?,?,'tester')")
        job.run(u, 'pub1', 'hub_sync', 'succeeded', 'batch-publish:' + batch, '{"status":"published"}')
        job.run(u, 'pub2', 'hub_sync', 'succeeded', 'batch-publish:' + batch, u === 'u1' ? '{"status":"recalled"}' : '{"status":"published"}')
        job.run(u, 'ocr1', 'ocr', 'failed', 'p1', '{"orientationReview":{}}')
        job.run(u, 'ocr2', 'ocr', 'succeeded', 'p1', '{}')
        job.run(u, 'ocr3', 'ocr', 'failed', 'p2', '{"orientationReview":{}}')
        job.run(u, 'ocr4', 'ocr', 'running', 'p2', '{}')
      }
      const result = listArchiveBatches(db, 'u1')
      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        batchId: batch, pageCount: 2, recognizedPageCount: 1,
        rowCount: 3, reviewedRowCount: 2, boundRowCount: 1, publishStatus: 'recalled'
      })
      expect(listArchiveBatches(db, 'u2')[0].publishStatus).toBe('published')
      expect(listArchiveBatchPages(db, 'u1', batch)).toMatchObject([
        { pageId: 'p1', runCount: 2, rowCount: 3, reviewedRowCount: 2, boundRowCount: 1, unknownRowCount: 0, needsOrientationReview: false },
        { pageId: 'p2', runCount: 0, rowCount: 0, reviewedRowCount: 0, boundRowCount: 0, unknownRowCount: 0, needsOrientationReview: true }
      ])
      expect(listArchiveBatchPages(db, 'u1', 'missing')).toEqual([])
      expect(listArchiveBatches(db, 'missing')).toEqual([])
    } finally { db.close() }
  })
})
