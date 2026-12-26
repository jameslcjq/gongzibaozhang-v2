import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/config/developmentIsolation', () => ({
  isIsolatedDevelopment: () => false,
  assertDevelopmentFilePath: () => undefined
}))
vi.mock('../../src/main/config/paths', () => ({
  archiveImportFolder: join(tmpdir(), 'mock-archive-watch'),
  archiveImportSucceededFolder: join(tmpdir(), 'mock-archive-watch', '已归档'),
  archiveImportFailedFolder: join(tmpdir(), 'mock-archive-watch', '导入失败'),
  archiveOriginalsRoot: join(tmpdir(), 'mock-archive-originals'),
  businessImportRoot: join(tmpdir(), 'mock-import'),
  dataOutputRoot: join(tmpdir(), 'mock-output'),
  dataRoot: join(tmpdir(), 'mock-data'),
  desktopInstallRoot: join(tmpdir(), 'mock-install'),
  salaryOutputRoot: join(tmpdir(), 'mock-salary'),
  getUniqueDataOutputPath: (fileName: string) => join(tmpdir(), fileName)
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => {
    throw new Error('test should pass db explicitly')
  }
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'TEST-SCHOOL-01', unitFullName: '测试学校' })
}))

import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  archivePhotoGroup,
  archivePixelKey,
  orientArchiveBitmap,
  ensureArchiveUnit,
  importArchiveBatchFiles,
  listArchiveBatches,
  markArchiveRowVoided,
  recordArchiveOcrRun,
  saveArchiveBatchMetadata
} from '../../src/main/services/archiveService'
import { detectHorizontalStrikethroughFromGray } from '../../src/main/services/archiveStrikethrough'
import {
  buildSchoolTeacherIndex,
  extractRowStructuredSummary,
  assignArchiveRowTeacher,
  autoMatchArchivePageRows,
  dismissSuspectedVoidAndRematch,
  fixArchiveRowAndRematch,
  getEnrichedArchivePageDetail,
  setArchiveRowLocalOnly
} from '../../src/main/services/archiveAutoMatchService'
import {
  buildArchiveBatchPublishPayload,
  computePageWhitelistMaskLayout,
  exportArchivePublishVerificationPackage,
  getArchiveBatchPublishState,
  publishArchiveBatch,
  recallArchiveBatch
} from '../../src/main/services/archivePublishService'
import { scanArchiveImages, processWatchedArchiveImageFile } from '../../src/main/services/archiveImportWatcher'
import { queryArchiveRosterPage, sliceRoster, queryArchiveRosterTable, queryArchivePersonRecords } from '../../src/main/services/archiveRosterExportService'
import { fillStoredHeaderGaps, recomputeArchivePagesRules } from '../../src/main/services/archiveRuleRecomputeService'
import { getArchivePageDetail, saveArchiveReviewRevision } from '../../src/main/services/archiveService'

// 最小合法 PNG 字节（1x1 像素）
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex'
)

const VALID_PNG_2 = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c6360f8cf0000020201007a5f9d0e0000000049454e44ae426082',
  'hex'
)

it('分块旋转指纹逐字节兼容旧档案，覆盖单行、长图及块边界', () => {
  for (const [width,height] of [[1,1],[1,129],[513,1],[3,2],[128,128],[257,121],[641,480],[1,65537]]) {
    const data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < data.length; i++) data[i] = (i * 127 + (i >>> 8)) % 251
    const legacy = [0,1,2,3].map(turn => {
      const image = orientArchiveBitmap(data,width,height,turn,1)
      return createHash('sha256').update(image.width + ':').update(image.bitmap).digest('hex')
    }).sort()[0]
    expect(archivePixelKey(data,width,height)).toBe(legacy)
  }
})

describe('阶段 2：工资档案极简自动化流水线（监听入库 / 划掉检测 / 自动匹配 / 重名强提醒 / 遮罩与发布）', () => {
  let root = ''
  let originalsRoot = ''
  let watchDir = ''
  let succeededDir = ''
  let failedDir = ''
  let db: Database.Database

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'archive-auto-phase2-'))
    originalsRoot = join(root, 'originals')
    watchDir = join(root, 'watch')
    succeededDir = join(watchDir, '已归档')
    failedDir = join(watchDir, '导入失败')
    mkdirSync(originalsRoot, { recursive: true })
    mkdirSync(watchDir, { recursive: true })

    db = new Database(':memory:')
    ensureArchiveSchema(db as never)
    // 准备本机三张权威工资表（测试用虚构人员，含全校重名“王芳”）
    db.exec(`
      CREATE TABLE "在职工资" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        "姓名" TEXT,
        "证件号码*" TEXT,
        "人员编号" TEXT,
        "性别" TEXT,
        "参加工作时间" TEXT,
        "工资类别名称" TEXT
      );
      INSERT INTO "在职工资" ("姓名", "证件号码*", "人员编号", "性别", "参加工作时间", "工资类别名称") VALUES
        ('张明', '320101198501011234', 'P1001', '男', '2008-09', '002事业'),
        ('王芳', '320101198803034567', 'P1002', '女', '2010-09', '002事业'),
        ('王芳', '320101199506068910', 'P1003', '女', '2018-09', '002事业'),
        ('李雷', '320101199105052222', 'P1004', '男', '2014-09', '002事业');
    `)
  })

  it('未验版式可信原始行保留，推测的姓名/编号不能自动绑定',()=>{
    const unit=ensureArchiveUnit(db,'TEST-SCHOOL-01'),batchId='orientation-unverified'
    const pageId=importArchiveBatchFiles(db,originalsRoot,{unitId:unit.unitId,batchId,actor:'测试',files:[{fileName:'a.png',bytes:VALID_PNG}]}).items[0].pageId!
    const cells=['1','P1001','张明','男','2008.09','12年','1800','900','2024.07']
    const run=recordArchiveOcrRun(db,{unitId:unit.unitId,pageId,actor:'测试',engine:'test',template:'unverified-9col',rotation:0,rows:[{kind:'main',cells}]})
    db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,engine_version,payload_json,attempts,created_by) VALUES(?, 'unknown-identity', 'ocr', 'succeeded', ?, 'test', ?, 1, '测试')")
      .run(unit.unitId,pageId,JSON.stringify({runId:run.runId,template:'unverified-9col',width:900,height:600,bands:[[100,140]],xs:[0,100,200,300,400,500,600,700,800,900],headings:cells.map((_,i)=>'列'+(i+1)),templateVerified:false}))
    const matched=autoMatchArchivePageRows(db,unit.unitId,pageId,unit.unitKey,'测试')
    expect(matched.readyCount).toBe(0);expect(matched.unmatchedCount).toBe(1)
    const detail=getEnrichedArchivePageDetail(db,unit.unitId,pageId,unit.unitKey)
    expect(detail.rows[0].rawCells).toEqual(cells)
    expect(detail.rows[0].activeBinding).toBeFalsy()
    expect(detail.layoutMeta?.templateVerified).toBe(false)
    expect(getArchiveBatchPublishState(db,unit.unitId,batchId,unit.unitKey).issues.some(i=>i.kind==='unknown_layout')).toBe(true)
    expect(buildArchiveBatchPublishPayload(db,originalsRoot,unit,batchId).items).toHaveLength(0)
  })

  it('未验工资版式只允许独立印刷姓名+编号/工作时间直接匹配，续行严禁继承',()=>{
    const unit=ensureArchiveUnit(db,'TEST-SCHOOL-01'),batchId='orientation-explicit-identity'
    const pageId=importArchiveBatchFiles(db,originalsRoot,{unitId:unit.unitId,batchId,actor:'测试',files:[{fileName:'b.png',bytes:VALID_PNG}]}).items[0].pageId!
    const rows=[{kind:'main' as const,cells:['1','P1001','张明','男','2008.09','12年','1800','900','2024.07']},{kind:'continuation' as const,cells:['','','','','','','1900','1000','2024.08']}]
    const run=recordArchiveOcrRun(db,{unitId:unit.unitId,pageId,actor:'测试',engine:'test',template:'unverified-9col',rotation:0,rows})
    db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,engine_version,payload_json,attempts,created_by) VALUES(?, 'explicit-identity', 'ocr', 'succeeded', ?, 'test', ?, 1, '测试')")
      .run(unit.unitId,pageId,JSON.stringify({runId:run.runId,template:'unverified-9col',width:900,height:600,bands:[[100,140],[140,180]],xs:[0,100,200,300,400,500,600,700,800,900],headings:['序号','人员编号','姓名','性别','工作时间','列6','列7','列8','起薪年月'],templateVerified:false}))
    const matched=autoMatchArchivePageRows(db,unit.unitId,pageId,unit.unitKey,'测试')
    expect(matched.readyCount).toBe(1);expect(matched.unmatchedCount).toBe(1)
    const detail=getEnrichedArchivePageDetail(db,unit.unitId,pageId,unit.unitKey)
    expect(detail.rows[0].activeBinding).toBeTruthy()
    expect(detail.rows[1].activeBinding).toBeFalsy();expect(detail.rows[1].matchStatus).toBe('unmatched')
    expect(detail.rows[1].structured?.name).toBe('')
    expect(buildArchiveBatchPublishPayload(db,originalsRoot,unit,batchId).items).toHaveLength(0)
  })

  it('递归扫描同名图片，跳过系统目录、非图片和临时文件', () => {
    for (const name of ['甲','乙/第一组','已导入','导入失败','待确认','下载待识别','预算导出','.cache']) {
      const path = join(watchDir,name)
      mkdirSync(path,{recursive:true})
      writeFileSync(join(path,'001.png'),VALID_PNG)
      writeFileSync(join(path,'002.xls'),'')
    }
    expect(scanArchiveImages(watchDir).sort()).toEqual([join(watchDir,'甲','001.png'),join(watchDir,'乙/第一组','001.png')].sort())
  })

  it('旋转不产生新像素指纹，微小内容变化不自动合并',()=>{
    const src = Buffer.alloc(24)
    src[0] = 128
    const rotated = orientArchiveBitmap(src,3,2,1,1)
    expect(archivePixelKey(src,3,2)).toBe(archivePixelKey(rotated.bitmap,2,3))
    src[5] = 1
    expect(archivePixelKey(src,3,2)).not.toBe(archivePixelKey(rotated.bitmap,2,3))
  })

  it('清理姓名和编号中的线条，不吞掉生僻字、合法间隔号或数字',()=>{
    const parse = (name:string)=>extractRowStructuredSummary(['|0007',name],['人员编号','姓名'])
    expect(parse('|张 明，/')).toMatchObject({name:'张明',personnelNo:'0007',nameCleaned:true})
    expect(parse('阿依·古丽').name).toBe('阿依·古丽')
    expect(parse('王1明').name).toBe('王1明')
    expect(parse('【𠮷明】').name).toBe('𠮷明')
  })

  it('跨年度按人筛选，工作时间不参与归档，跨批次重导不新建页面',()=>{
    const unit=ensureArchiveUnit(db,'TEST-SCHOOL-01')
    const batchId='2026-12-22 自动采集'
    const input={unitId:unit.unitId,batchId,actor:'测试',files:[{fileName:'1.png',bytes:VALID_PNG}]}
    const pageId=importArchiveBatchFiles(db,originalsRoot,input).items[0].pageId!
    expect(importArchiveBatchFiles(db,originalsRoot,{...input,batchId:'另一批'})).toMatchObject({importedCount:0,deduplicatedCount:1})
    const run=recordArchiveOcrRun(db,{unitId:unit.unitId,pageId,actor:'测试',engine:'test',template:'grid',rotation:0,
      rows:['2024.12','2025.01',''].map((ym,i)=>({kind:'main' as const,cells:[String(i+1),['张明','李雷','王芳'][i],'2010.01',ym,'100']}))})
    db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,engine_version,payload_json,attempts,created_by) VALUES(?, 'yr', 'ocr', 'succeeded', ?, 'test', ?, 1, '测试')")
      .run(unit.unitId,pageId,JSON.stringify({runId:run.runId,headings:['序号','姓名','工作时间','起薪年月','月增资额'],width:900,height:600}))
    expect(listArchiveBatches(db,unit.unitId)[0].businessYears).toEqual([2025,2024,0])
    const roster=(year:number)=>queryArchiveRosterTable(db,unit.unitId,unit.unitKey,'测试',{year,batchId}).rows.map(r=>r.name)
    expect(roster(2024)).toEqual(['张明'])
    expect(roster(2025)).toEqual(['李雷'])
    expect(roster(2010)).toEqual([])
    expect(roster(0)).toEqual(['王芳'])
    expect(archivePhotoGroup(['2024-12','2025-01'],'','晋级')).toMatchObject({year:'跨年度',label:'每年一次正常晋级'})
    expect(archivePhotoGroup([''],'','')).toMatchObject({year:'年份待确认'})
  })

  afterEach(() => {
    db.close()
    const makeWritable = (dir: string) => {
      if (!existsSync(dir)) return
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) makeWritable(full)
        else {
          try { chmodSync(full, 0o666) } catch { /* ignore */ }
        }
      }
    }
    makeWritable(root)
    rmSync(root, { recursive: true, force: true })
  })

  it('跨页或过期识别行不写决策、修订和绑定', () => {
    const { unitId, unitKey } = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const { items } = importArchiveBatchFiles(db, originalsRoot, {
      unitId, batchId: 'test', actor: '测试',
      files: [{ fileName: 'a.png', bytes: VALID_PNG }, { fileName: 'b.png', bytes: VALID_PNG_2 }]
    })
    const [a,b] = items.map(i => i.pageId!)
    const run = (pageId: string) => recordArchiveOcrRun(db, {
      unitId, pageId, engine: 'synthetic', template: 'grid', rotation: 0, actor: '测试',
      rows: [{ kind: 'main', cells: ['1','模拟甲','100'] }]
    })
    const first = run(a)
    run(b)
    const teacherKey = buildSchoolTeacherIndex(db, unitKey)[0].key
    for (const pageId of [b,a]) {
      if (pageId === a) run(a)
      const target = { pageId, unitKey, rowId: first.rowIds[0], runId: first.runId }
      const stamp = () => db.prepare('SELECT total_changes() n').get()
      const before = stamp()
      for (const localOnly of [true,false]) {
        expect(() => setArchiveRowLocalOnly(db,unitId,{...target,localOnly},'测试')).toThrow()
      }
      expect(() => dismissSuspectedVoidAndRematch(db,unitId,target,'测试')).toThrow()
      expect(() => assignArchiveRowTeacher(db,unitId,{...target,teacherKey},'测试')).toThrow()
      expect(() => fixArchiveRowAndRematch(db,unitId,{...target,reviewedCells:['1','测试']},'测试')).toThrow()
      expect(() => markArchiveRowVoided(db,unitId,target,'测试')).toThrow()
      expect(stamp()).toEqual(before)
    }
  })

  it('连续名册和按人查档每次只建一次教师索引，下一次查询可见工资数据更新', () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId, batchId: '2026-职称变动', actor: '测试',
      files: [{ fileName: 'page_01.png', pageNo: 1, bytes: VALID_PNG }, { fileName: 'page_02.png', pageNo: 2, bytes: VALID_PNG_2 }]
    })
    for (const item of imp.items) {
      const pageId = item.pageId!
      const run = recordArchiveOcrRun(db, {
        unitId: unit.unitId, pageId, engine: 'synthetic', template: 'grid-5col',
        rotation: 0, actor: '测试',
        rows: [{ kind: 'main', cells: ['1', '张明', '2008-09', '专技七级', '320'] }]
      })
      db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,payload_json,created_by) VALUES(?,?,'ocr','succeeded',?,?,'测试')")
        .run(unit.unitId, 'job-' + pageId, pageId, JSON.stringify({
          runId: run.runId, turn: 0, width: 1000, height: 700,
          xs: [0, 100, 300, 500, 700, 1000], bands: [[100, 160]],
          headings: ['序号', '姓名', '参加工作时间', '变动后岗位', '月增资额'], suspectedVoidIndices: []
        }))
      autoMatchArchivePageRows(db, unit.unitId, pageId, unit.unitKey, '测试')
    }
    const prepare = vi.spyOn(db, 'prepare')
    const teacherReads = () => prepare.mock.calls.filter(([sql]) => /FROM "在职工资"/.test(String(sql))).length
    try {
      const roster = queryArchiveRosterTable(db, unit.unitId, unit.unitKey, '测试单位', { year: 2026 })
      expect(roster.rows.map(r => [r.name, r.personCode])).toEqual([['张明','P1001'], ['张明','P1001']])
      expect(teacherReads()).toBe(1)
      prepare.mockClear()
      const records = queryArchivePersonRecords(db, unit.unitId, unit.unitKey, '张明')
      expect(records.records.map(r => r.personCode)).toEqual(['P1001','P1001'])
      expect(teacherReads()).toBe(1)
      const page = () => queryArchiveRosterPage(db, unit.unitId, unit.unitKey, '测试单位', { year: 2026, page: 1 }, '测试')
      expect(page().rows).toEqual(roster.rows)
      prepare.mockClear()
      expect(page().rows).toEqual(roster.rows)
      expect(teacherReads()).toBe(0)
      const sample = { ...roster, rows: Array.from({length: 121}, (_, i) => ({...roster.rows[0], seq: i+1})), rowCount: 121 }
      expect([1,2,3].flatMap(index => sliceRoster(sample,index).rows)).toEqual(sample.rows)
      expect(sliceRoster(sample, 20).rowCount).toBe(121)
      expect(sliceRoster(sample, 20).page).toBe(3)
      // No persistent cache: a new query must see changes from the local authoritative table.
      db.exec(`UPDATE "在职工资" SET "人员编号"='PNEW' WHERE "姓名"='张明'`)
      prepare.mockClear()
      expect(page().rows.map(r => r.personCode)).toEqual(['PNEW','PNEW'])
      prepare.mockClear()
      expect(queryArchivePersonRecords(db, unit.unitId, unit.unitKey, '张明').records.map(r => r.personCode)).toEqual(['PNEW','PNEW'])
      expect(teacherReads()).toBe(1)
    } finally { prepare.mockRestore() }
  })

  it('1. 固定监听目录入库：合法 PNG 自动归档、重复图 SHA-256 去重、伪造文件移入导入失败', async () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')

    const img1 = join(watchDir, '2026定级_01.png')
    writeFileSync(img1, VALID_PNG)
    const r1 = await processWatchedArchiveImageFile(img1, {
      db,
      unitId: unit.unitId,
      unitKey: unit.unitKey,
      originalsRoot,
      succeededFolder: succeededDir,
      failedFolder: failedDir,
      batchId: '2026-12-15 自动采集',
      runOcr: false
    })
    expect(r1.status).toBe('imported')
    expect(r1.pageId).toBeTruthy()
    expect(existsSync(img1)).toBe(false)
    expect(existsSync(join(succeededDir, '2026定级_01.png'))).toBe(false)

    // 同字节图片重丢 -> SHA-256 去重
    const imgDup = join(watchDir, '2026定级_副本.png')
    writeFileSync(imgDup, VALID_PNG)
    const rDup = await processWatchedArchiveImageFile(imgDup, {
      db,
      unitId: unit.unitId,
      unitKey: unit.unitKey,
      originalsRoot,
      succeededFolder: succeededDir,
      failedFolder: failedDir,
      batchId: '2026-12-15 自动采集',
      runOcr: false
    })
    expect(rDup.status).toBe('deduplicated')
    expect(existsSync(join(succeededDir, '2026定级_副本.png'))).toBe(false)

    // 伪造扩展名文件 -> 魔数校验拦截并移入「导入失败」
    const badFile = join(watchDir, 'fake.jpg')
    writeFileSync(badFile, Buffer.from('not-a-real-jpeg-file'))
    const rBad = await processWatchedArchiveImageFile(badFile, {
      db,
      unitId: unit.unitId,
      unitKey: unit.unitKey,
      originalsRoot,
      succeededFolder: succeededDir,
      failedFolder: failedDir,
      batchId: '2026-12-15 自动采集',
      runOcr: false
    })
    expect(rBad.status).toBe('failed')
    expect(existsSync(join(failedDir, 'fake.jpg'))).toBe(true)
  })

  it('2. 手写横线划掉自动检测：正常行不误报，贯穿行中部的横线（含 90° 旋正）精准检出', () => {
    // 构造 200x120 旋正后图像（turn = 1 时原图宽 120、高 200）
    const origW = 120
    const origH = 200
    const gray = new Uint8Array(origW * origH).fill(245)

    // 辅助函数：按 turn=1（顺时针 90°）的旋正后坐标写入深色像素
    const setRotatedDark = (rx: number, ry: number, val = 30) => {
      const ox = ry
      const oy = origH - 1 - rx
      gray[oy * origW + ox] = val
    }

    // 行 0 [20..50]：正常文字散点（不连续）
    for (let x = 20; x < 180; x += 12) {
      setRotatedDark(x, 34)
      setRotatedDark(x + 1, 35)
    }
    // 行 1 [50..80]：手写贯穿横线（覆盖 25..170，超过行宽 70%，允许 1px 抖动）
    for (let x = 25; x <= 170; x += 1) {
      if (x % 35 === 0) continue // 模拟轻微笔迹断点
      const y = 65 + (x > 100 ? 1 : 0)
      setRotatedDark(x, y, 35)
    }

    const detections = detectHorizontalStrikethroughFromGray(
      { width: origW, height: origH, gray },
      {
        turn: 1,
        width: 200,
        height: 120,
        xs: [10, 80, 140, 190],
        bands: [
          [20, 50],
          [50, 80]
        ]
      }
    )

    expect(detections).toHaveLength(2)
    expect(detections[0].suspectedVoid).toBe(false)
    expect(detections[1].suspectedVoid).toBe(true)
    expect(detections[1].longestRunRatio).toBeGreaterThan(0.7)
  })

  it('3. 免手工建档自动匹配 + 重名强提醒 + 划掉拦截 + 改错字重配 + 遮罩坐标与发布闭环', () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2026-职称变动',
      actor: '财务甲',
      files: [{ fileName: 'page_01.png', pageNo: 1, bytes: VALID_PNG_2 }]
    })
    const pageId = imp.items[0].pageId!

    const headings = ['序号', '姓名', '参加工作时间', '变动后岗位', '月增资额']
    const run = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId,
      engine: 'test-ocr',
      template: 'grid-5col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        // 0: 唯一命中 -> 自动静默建档并就绪
        { kind: 'main', cells: ['1', '张明', '2008-09', '专技七级', '320'] },
        // 1: 重名但工作时间不同 -> 二次消歧自动命中王芳(2010-09)
        { kind: 'main', cells: ['2', '王芳', '2010-09', '专技八级', '280'] },
        // 2: 重名且缺工作时间 -> 严禁自动绑定，强提醒给出两位候选（含后4位）
        { kind: 'main', cells: ['3', '王芳', '', '专技九级', '260'] },
        // 3: 疑似手写划掉 -> 标黄拦截不自动绑定
        { kind: 'main', cells: ['4', '李雷', '2014-09', '专技九级', '240'] },
        // 4: OCR 错字导致查无此人（“张明”错识别成“张朋”）
        { kind: 'main', cells: ['5', '张朋', '2008-09', '专技七级', '320'] },
        // 5: 合计行 -> 不绑定、遮罩隐藏、不进发布包
        { kind: 'main', cells: ['合计', '', '', '', '1420'] }
      ]
    })

    // 写入带像素坐标与疑似划掉行索引(index=3)的 OCR layoutMeta
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-1', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      pageId,
      JSON.stringify({
        runId: run.runId,
        template: 'grid-5col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: [40, 120, 260, 440, 720, 960],
        bands: [
          [180, 230],
          [230, 280],
          [280, 330],
          [330, 380],
          [380, 430],
          [430, 480]
        ],
        headings,
        warnings: ['', '', '', '', '', ''],
        suspectedVoidIndices: [3]
      })
    )

    const summary = autoMatchArchivePageRows(db, unit.unitId, pageId, unit.unitKey, '财务甲')
    expect(summary.readyCount).toBe(2) // 张明 + 王芳(2010-09 消歧命中)
    expect(summary.duplicateCount).toBe(1) // 王芳(缺工作时间)
    expect(summary.suspectedVoidCount).toBe(1) // 李雷(疑似划掉)
    expect(summary.unmatchedCount).toBe(1) // 张朋(错字)

    const detail = getEnrichedArchivePageDetail(db, unit.unitId, pageId, unit.unitKey)
    expect(detail.rows[0].matchStatus).toBe('ready')
    expect(detail.rows[0].matchedTeacher?.identityLast4).toBe('1234')
    expect(detail.rows[1].matchStatus).toBe('ready')
    expect(detail.rows[1].matchedTeacher?.identityLast4).toBe('4567')
    expect(detail.rows[2].matchStatus).toBe('duplicate_name')
    expect(detail.rows[2].duplicateCandidates).toHaveLength(2)
    expect(detail.rows[2].duplicateCandidates!.map((c) => c.identityLast4).sort()).toEqual(['4567', '8910'])
    expect(detail.rows[3].matchStatus).toBe('suspected_void')
    expect(detail.rows[4].matchStatus).toBe('unmatched')
    expect(detail.rows[5].matchStatus).toBe('non_main')

    // 白名单遮罩坐标校验：headerBox 含表头、footerStampBoxes 含底部盖章、rowBox 内缩 2px、合计行被剔除
    const mask = computePageWhitelistMaskLayout(detail)!
    expect(mask.headerBox).toEqual([0, 0, 1000, 180])
    expect(mask.footerStampBoxes).toEqual([[0, 480, 1000, 700]])
    expect(mask.rowBoxes[detail.rows[0].rowId]).toEqual([40, 182, 960, 228])
    expect(mask.summaryRowIds).toEqual([detail.rows[5].rowId])
    expect(mask.rowBoxes[detail.rows[5].rowId]).toBeUndefined()

    // 不论是否仍存在重名或疑似划掉，均可直接确认发布；但未确认行绝不进入发布包，且在 issues 汇总清单中清晰提醒
    const initialPub = publishArchiveBatch(db, unit.unitId, '2026-职称变动', unit.unitKey, '财务甲')
    expect(initialPub.status).toBe('published')
    expect(initialPub.readyRowCount).toBe(2)
    expect(initialPub.duplicateRowCount).toBe(1)
    expect(initialPub.suspectedVoidCount).toBe(1)
    expect(initialPub.unmatchedRowCount).toBe(1)
    expect(initialPub.issues.map((i) => i.kind)).toEqual(['duplicate_name', 'suspected_void', 'unmatched'])

    const partialPayload = buildArchiveBatchPublishPayload(db, originalsRoot, unit, '2026-职称变动', '财务甲', {
      includeCompressedImages: false
    })
    expect(partialPayload.items).toHaveLength(2) // 仅放行已就绪的 2 条，重名与划掉行严格暂不公开

    // 跳过只留本地记录。撤销跳过时仍需复核划掉标记，不能直接变为可发布。
    const strikeRow = { pageId, rowId: detail.rows[3].rowId, unitKey: unit.unitKey }
    const skipped = setArchiveRowLocalOnly(db, unit.unitId, { ...strikeRow, localOnly: true }, '财务甲')
    expect(skipped.rows[3].matchStatus).toBe('local_only')
    const localState = getArchiveBatchPublishState(db, unit.unitId, '2026-职称变动', unit.unitKey)
    expect(localState.localOnlyRowCount).toBe(1)
    expect(localState.suspectedVoidCount).toBe(0)
    expect(localState.readyRowCount).toBe(2)
    const restored = setArchiveRowLocalOnly(db, unit.unitId, { ...strikeRow, localOnly: false }, '财务甲')
    expect(restored.rows[3].matchStatus).toBe('suspected_void')

    // 已发布状态下无需先撤回，直接回来解决重名：点选 2018-09 入职的王芳（后4位 8910）
    const targetWangFang = detail.rows[2].duplicateCandidates!.find((c) => c.identityLast4 === '8910')!
    const afterAssign = assignArchiveRowTeacher(
      db,
      unit.unitId,
      { pageId, rowId: detail.rows[2].rowId, runId: run.runId, teacherKey: targetWangFang.key, unitKey: unit.unitKey },
      '财务甲'
    )
    expect(afterAssign.rows[2].matchStatus).toBe('ready')
    expect(afterAssign.rows[2].matchedTeacher?.identityLast4).toBe('8910')

    // 先演示「保留有效」后再标作废（或保留有效自动匹配李雷）
    const afterDismiss = dismissSuspectedVoidAndRematch(
      db,
      unit.unitId,
      { pageId, rowId: detail.rows[3].rowId, unitKey: unit.unitKey },
      '财务甲'
    )
    expect(afterDismiss.rows[3].matchStatus).toBe('ready')
    expect(afterDismiss.rows[3].matchedTeacher?.identityLast4).toBe('2222')

    // 改错字重配失败案例演示：先把第 4 行改错字标为「仅本地留档」再演示改错字重配
    const afterLocal = setArchiveRowLocalOnly(
      db,
      unit.unitId,
      { pageId, rowId: detail.rows[4].rowId, localOnly: true, unitKey: unit.unitKey },
      '财务甲'
    )
    expect(afterLocal.rows[4].matchStatus).toBe('local_only')

    // 再把第 3 行标作废（模拟确认纸面划掉）
    markArchiveRowVoided(
      db,
      unit.unitId,
      { pageId, rowId: detail.rows[3].rowId, runId: run.runId, reason: '纸面手写划掉' },
      '财务甲'
    )

    // 再试把第 4 行改错字为「李雷」自动重配
    const afterFix = fixArchiveRowAndRematch(
      db,
      unit.unitId,
      {
        pageId,
        rowId: detail.rows[4].rowId,
        runId: run.runId,
        reviewedCells: ['5', '李雷', '2014-09', '专技九级', '240'],
        unitKey: unit.unitKey
      },
      '财务甲'
    )
    expect(afterFix.rows[4].matchStatus).toBe('ready')
    expect(afterFix.rows[4].matchedTeacher?.identityLast4).toBe('2222')

    // 直接在已发布状态下点击「更新发布」，补发新修好的记录并清空问题清单
    const published = publishArchiveBatch(db, unit.unitId, '2026-职称变动', unit.unitKey, '财务甲')
    expect(published.status).toBe('published')
    expect(published.readyRowCount).toBe(4)
    expect(published.voidedRowCount).toBe(1)
    expect(published.issues).toEqual([])

    // 校验发布载荷与核验包导出：仅含 4 条就绪记录，不含作废行与合计行
    const payload = buildArchiveBatchPublishPayload(db, originalsRoot, unit, '2026-职称变动', '财务甲', {
      includeCompressedImages: true
    })
    expect(payload.status).toBe('published')
    expect(payload.pages).toHaveLength(1)
    expect(payload.items).toHaveLength(4)
    expect(payload.items.every((item) => item.identityHash.length === 64 && item.rowBox !== null)).toBe(true)

    const outJson = join(root, 'publish-verify.json')
    const exported = exportArchivePublishVerificationPackage(db, originalsRoot, unit, '2026-职称变动', '财务甲', {
      outputPathOverride: outJson
    })
    expect(exported.itemCount).toBe(4)
    expect(existsSync(outJson)).toBe(true)
    const parsedOut = JSON.parse(readFileSync(outJson, 'utf8'))
    expect(parsedOut.items).toHaveLength(4)

    // 撤回发布（published -> recalled）
    const recalled = recallArchiveBatch(db, unit.unitId, '2026-职称变动', unit.unitKey, '财务甲')
    expect(recalled.status).toBe('recalled')
    expect(getArchiveBatchPublishState(db, unit.unitId, '2026-职称变动', unit.unitKey).status).toBe('recalled')
  })

  it('4. 页内/跨页无姓名续行自动沿用上一行姓名 + 重名点选联动续行 + 查无此人直接跳过不拦发布', () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2024-调资花名册',
      actor: '财务甲',
      files: [
        { fileName: 'page_12.png', pageNo: 12, bytes: VALID_PNG },
        { fileName: 'page_13.png', pageNo: 13, bytes: VALID_PNG_2 }
      ]
    })
    const page12Id = imp.items[0].pageId!
    const page13Id = imp.items[1].pageId!
    const headings = ['序号', '人员编号', '姓名', '工作时间', '岗位等级', '起薪时间', '月增资额']

    // 第 12 页：张明（含页内续行）+ 李雷（本页末人）+ 本页小计/合计
    const run12 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: page12Id,
      engine: 'test-ocr',
      template: 'grid-7col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['106', 'P1001', '张明', '2008.09', '专技12级', '2024.07', '318'] },
        { kind: 'continuation', cells: ['--', '', '', '', '专技11级', '2024.10', '323'] },
        { kind: 'main', cells: ['107', 'P1004', '李雷', '2014.09', '专技12级', '2024.07', '326'] },
        { kind: 'main', cells: ['本页小计', '', '', '', '', '', '967'] },
        { kind: 'main', cells: ['合计', '', '', '', '', '', '10000'] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-p12', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      page12Id,
      JSON.stringify({
        runId: run12.runId,
        document: {title:'事业单位2024年工资变动审批表', changeType:'post_appointment', explicitYear:2024, pageNumber:12, pageTotal:20, approvalDate:'2024-07-25'},
        templateVerified:true,
        template: 'grid-7col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: [20, 80, 160, 260, 380, 520, 680, 960],
        bands: [
          [160, 210],
          [210, 260],
          [260, 310],
          [310, 360],
          [360, 410]
        ],
        headings,
        warnings: ['', '', '', '', ''],
        suspectedVoidIndices: []
      })
    )

    // 第 13 页：第一行无姓名（续第 12 页末行李雷）+ 重名王芳及其无姓名续行 + 调出/辞职人员「赵已调出」+ 本页小计
    const run13 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: page13Id,
      engine: 'test-ocr',
      template: 'grid-7col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['--', '', '', '', '专技11级', '2024.10', '354'] },
        { kind: 'main', cells: ['108', '', '王芳', '', '专技12级', '2024.07', '312'] },
        { kind: 'continuation', cells: ['--', '', '', '', '专技11级', '2024.12', '317'] },
        { kind: 'main', cells: ['109', 'P9999', '赵已调出', '2019.09', '专技12级', '2024.07', '300'] },
        { kind: 'main', cells: ['本页小计', '', '', '', '', '', '1283'] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-p13', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      page13Id,
      JSON.stringify({
        runId: run13.runId,
        document: {title:'事业单位2024年工资变动审批表', changeType:'post_appointment', explicitYear:2024, pageNumber:13, pageTotal:20, approvalDate:'2024-07-25'},
        templateVerified:true,
        template: 'grid-7col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: [20, 80, 160, 260, 380, 520, 680, 960],
        bands: [
          [160, 210],
          [210, 260],
          [260, 310],
          [310, 360],
          [360, 410]
        ],
        headings,
        warnings: ['', '', '', '', ''],
        suspectedVoidIndices: []
      })
    )

    // 先自动匹配第 12 页，再自动匹配第 13 页
    const sum12 = autoMatchArchivePageRows(db, unit.unitId, page12Id, unit.unitKey, '财务甲')
    expect(sum12.readyCount).toBe(3) // 张明主行 + 张明页内续行 + 李雷主行
    expect(sum12.unmatchedCount).toBe(0)

    const detail12 = getEnrichedArchivePageDetail(db, unit.unitId, page12Id, unit.unitKey)
    expect(detail12.rows[1].matchStatus).toBe('ready')
    expect(detail12.rows[1].matchedTeacher?.name).toBe('张明')
    expect(detail12.rows[1].matchNote).toContain('姓名沿用上一行')
    expect(detail12.rows[3].matchStatus).toBe('non_main')
    expect(detail12.rows[4].matchStatus).toBe('non_main')

    const sum13 = autoMatchArchivePageRows(db, unit.unitId, page13Id, unit.unitKey, '财务甲')
    expect(sum13.readyCount).toBe(1) // 第 13 页首行跨页沿用第 12 页末行「李雷」自动命中！
    expect(sum13.duplicateCount).toBe(2) // 王芳主行 + 王芳续行（未选人前均为重名）
    expect(sum13.unmatchedCount).toBe(1) // 赵已调出（查无此人）

    const detail13 = getEnrichedArchivePageDetail(db, unit.unitId, page13Id, unit.unitKey)
    expect(detail13.rows[0].matchStatus).toBe('ready')
    expect(detail13.rows[0].matchedTeacher?.name).toBe('李雷')
    expect(detail13.rows[0].matchedTeacher?.identityLast4).toBe('2222')
    expect(detail13.rows[0].matchNote).toContain('姓名沿用第12页末行')
    expect(detail13.rows[3].matchStatus).toBe('unmatched')
    expect(detail13.rows[3].matchNote).toContain('缺少可靠身份依据')

    // 点选重名「王芳(尾号8910)」主行，紧随其后的无姓名续行自动联动绑定到同一人！
    const wangFang = detail13.rows[1].duplicateCandidates!.find((c) => c.identityLast4 === '8910')!
    const afterAssign = assignArchiveRowTeacher(
      db,
      unit.unitId,
      { pageId: page13Id, rowId: detail13.rows[1].rowId, runId: run13.runId, teacherKey: wangFang.key, unitKey: unit.unitKey },
      '财务甲'
    )
    expect(afterAssign.rows[1].matchStatus).toBe('ready')
    expect(afterAssign.rows[2].matchStatus).toBe('ready')
    expect(afterAssign.rows[2].matchedTeacher?.identityLast4).toBe('8910')

    // 即使仍有「赵已调出」查无此人行，直接发布也不被拦停，且发布包自动跳过该行
    const published = publishArchiveBatch(db, unit.unitId, '2024-调资花名册', unit.unitKey, '财务甲')
    expect(published.status).toBe('published')
    expect(published.readyRowCount).toBe(6) // 第12页3条 + 第13页3条(李雷续行 + 王芳2条)
    expect(published.unmatchedRowCount).toBe(1)

    const payload = buildArchiveBatchPublishPayload(db, originalsRoot, unit, '2024-调资花名册', '财务甲', {
      includeCompressedImages: false
    })
    expect(payload.items).toHaveLength(6)
    expect(payload.items.some((item) => item.teacherName === '赵已调出')).toBe(false)
    expect(payload.items.filter((item) => item.teacherName === '李雷')).toHaveLength(2)
    expect(payload.items.filter((item) => item.teacherName === '王芳')).toHaveLength(2)
    db.prepare("UPDATE archive_jobs SET payload_json=json_set(payload_json,'$.document.pageNumber',14) WHERE job_id='ocr-job-p13'").run()
    expect(getEnrichedArchivePageDetail(db,unit.unitId,page13Id,unit.unitKey).rows[0].matchStatus).toBe('unmatched')

  })

  it('5. 通用占位表头（列1..列23 / grid-22col）智能识别姓名与工作时间，并过滤 OCR 误吞的表头残影行', () => {
    db.exec(`UPDATE "在职工资" SET "人员编号"='0080' WHERE "姓名"='张明';
      UPDATE "在职工资" SET "人员编号"='0081' WHERE "参加工作时间"='2010-09';
      UPDATE "在职工资" SET "人员编号"='0140' WHERE "姓名"='李雷';`)
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2024-23列通用表头',
      actor: '财务甲',
      files: [
        { fileName: 'p12.png', pageNo: 12, bytes: VALID_PNG },
        { fileName: 'p13.png', pageNo: 13, bytes: VALID_PNG_2 }
      ]
    })
    const p12Id = imp.items[0].pageId!
    const p13Id = imp.items[1].pageId!
    const generic23 = Array.from({ length: 23 }, (_, i) => `列${i + 1}`)
    const generic22 = Array.from({ length: 22 }, (_, i) => `列${i + 1}`)

    // 第 12 页（grid-23col，通用表头 列1..列23）：第 0 行为表头残影，第 1 行为张明，第 2 行为重名王芳(2010.09 应自动消歧)
    const run12 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: p12Id,
      engine: 'test-ocr',
      template: 'grid-23col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        {
          kind: 'main',
          cells: ['', '--', '', '', '7', '1', '1', '', '', '', '变', '动前工资', '', '', '', '变', '力后工资', '', '', '', '', '至', '025年01']
        },
        {
          kind: 'main',
          cells: ['74', '0080', '张明', '2008.09', '18年', '4年', '本科', '专技11级', '2024.07', '2642', '1914', '', '10级', '728', '2965', '2145', '', '10级', '820', '323', '2024.07', '7', '2261']
        },
        {
          kind: 'main',
          cells: ['75', '0081', '王芳', '2010.09', '16年', '4年', '本科', '专技11级', '2024.07', '2642', '1914', '', '10级', '728', '2965', '2145', '', '10级', '820', '323', '2024.07', '7', '2261']
        }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-g12', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      p12Id,
      JSON.stringify({
        runId: run12.runId,
        template: 'grid-23col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: Array.from({ length: 24 }, (_, i) => 20 + i * 40),
        bands: [
          [160, 210],
          [210, 260],
          [260, 310]
        ],
        headings: generic23,
        warnings: ['', '', ''],
        suspectedVoidIndices: []
      })
    )

    // 第 13 页（grid-22col，丢最左序号列，第 0 列为 4 位人员编号）：第 0 行为表头残影，第 1 行为跨页续行（沿用第 12 页王芳 4567），第 2 行为李雷
    const run13 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: p13Id,
      engine: 'test-ocr',
      template: 'grid-22col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        {
          kind: 'continuation',
          cells: ['', '', '', '', '', '', '', '', '', '变', '动前工资', '', '', '', '变', '力后工资', '', '', '', '', '至2', '025年01']
        },
        {
          kind: 'main',
          cells: ['--', '', '', '', '', '', '专技11级', '2024.10', '2642', '1914', '', '10级', '728', '2965', '2145', '', '10级', '820', '323', '2024.10', '4', '1292']
        },
        {
          kind: 'main',
          cells: ['0140', '李雷', '2014.09', '12年', '4年', '本科', '专技12级', '2024.07', '2620', '1892', '', '10级', '728', '2938', '2118', '', '10级', '820', '318', '2024.07', '3', '954']
        }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-g13', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      p13Id,
      JSON.stringify({
        runId: run13.runId,
        template: 'grid-22col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: Array.from({ length: 23 }, (_, i) => 20 + i * 40),
        bands: [
          [160, 210],
          [210, 260],
          [260, 310]
        ],
        headings: generic22,
        warnings: ['', '', ''],
        suspectedVoidIndices: []
      })
    )

    const s12 = autoMatchArchivePageRows(db, unit.unitId, p12Id, unit.unitKey, '财务甲')
    expect(s12.readyCount).toBe(2)
    expect(s12.unmatchedCount).toBe(0)
    expect(s12.duplicateCount).toBe(0)

    const d12 = getEnrichedArchivePageDetail(db, unit.unitId, p12Id, unit.unitKey)
    expect(d12.rows[0].matchStatus).toBe('non_main')
    expect(d12.rows[0].matchNote).toContain('表头行')
    expect(d12.rows[1].matchStatus).toBe('ready')
    expect(d12.rows[1].matchedTeacher?.name).toBe('张明')
    expect(d12.rows[2].matchStatus).toBe('ready')
    expect(d12.rows[2].matchedTeacher?.identityLast4).toBe('4567') // 按推断出的 2010-09 自动消歧命中！

    const s13 = autoMatchArchivePageRows(db, unit.unitId, p13Id, unit.unitKey, '财务甲')
    expect(s13.readyCount).toBe(1)
    expect(s13.unmatchedCount).toBe(1)

    const d13 = getEnrichedArchivePageDetail(db, unit.unitId, p13Id, unit.unitKey)
    expect(d13.rows[0].matchStatus).toBe('non_main')
    expect(d13.rows[1].matchStatus).toBe('unmatched')
    expect(d13.rows[1].matchedTeacher).toBeFalsy() // 缺少印刷页码和序号，禁止推定跨页续行
    expect(d13.rows[1].matchNote).toContain('缺少可靠')
    expect(d13.rows[2].matchStatus).toBe('ready')
    expect(d13.rows[2].matchedTeacher?.name).toBe('李雷')

    const pubState = getArchiveBatchPublishState(db, unit.unitId, '2024-23列通用表头', unit.unitKey)
    expect(pubState.readyRowCount).toBe(3)
    expect(pubState.issues.some(issue=>issue.kind==='unmatched')).toBe(true)
  })

  it('6. 整页 0 有效姓名的倒置/乱码页严禁跨页沿用上一页末人', () => {
    db.exec(`UPDATE "在职工资" SET "人员编号"='0166' WHERE "姓名"='张明';`)
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2024-乱码防误绑',
      actor: '财务甲',
      files: [
        { fileName: 'p24.png', pageNo: 24, bytes: VALID_PNG },
        { fileName: 'p25.png', pageNo: 25, bytes: VALID_PNG_2 }
      ]
    })
    const p24Id = imp.items[0].pageId!
    const p25Id = imp.items[1].pageId!
    const generic22 = Array.from({ length: 22 }, (_, i) => `列${i + 1}`)

    const run24 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: p24Id,
      engine: 'test-ocr',
      template: 'grid-22col',
      rotation: 1,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['0166', '张明', '2008.09', '18年', '4年', '本科', '专技11级', '2024.07', '2642', '', '', '', '', '', '', '', '', '', '', '', '', ''] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-g24', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      p24Id,
      JSON.stringify({
        runId: run24.runId,
        template: 'grid-22col',
        turn: 1,
        angle: 0,
        width: 1000,
        height: 700,
        xs: Array.from({ length: 23 }, (_, i) => 20 + i * 40),
        bands: [[160, 210]],
        headings: generic22,
        warnings: [''],
        suspectedVoidIndices: []
      })
    )

    // 模拟旧倒置乱码第 25 页（整页 0 个有效姓名）
    const run25 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: p25Id,
      engine: 'test-ocr',
      template: 'grid-22col',
      rotation: 3,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['5', '', '', '', '', '', '', '0', '', '', '', '', '', '', '', '', '', '', '', '', '', ''] },
        { kind: 'main', cells: ['7', '乙', '', '', '', '岁0', '', '', '999', '', '', '', '', '', '', '', '', '', '', '', '', ''] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-g25', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      p25Id,
      JSON.stringify({
        runId: run25.runId,
        template: 'grid-22col',
        turn: 3,
        angle: 0,
        width: 1000,
        height: 700,
        xs: Array.from({ length: 23 }, (_, i) => 20 + i * 40),
        bands: [
          [160, 210],
          [210, 260]
        ],
        headings: generic22,
        warnings: ['', ''],
        suspectedVoidIndices: []
      })
    )

    const s24 = autoMatchArchivePageRows(db, unit.unitId, p24Id, unit.unitKey, '财务甲')
    expect(s24.readyCount).toBe(1)

    const s25 = autoMatchArchivePageRows(db, unit.unitId, p25Id, unit.unitKey, '财务甲')
    expect(s25.readyCount).toBe(0)
    expect(s25.unmatchedCount).toBe(2)

    const d25 = getEnrichedArchivePageDetail(db, unit.unitId, p25Id, unit.unitKey)
    expect(d25.rows[0].matchStatus).toBe('unmatched')
    expect(d25.rows[1].matchStatus).toBe('unmatched')
  })

  it('7. 批次自动按起薪年月推断所属年度、支持编辑年度/类别/标题并按年倒序、发布包携带年度与起薪月', () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')

    // 批次 A：虽然 2026 年采集命名，但表内起薪年月为 2024.07，应自动推断为 2024 年
    const impA = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2026-12-15 自动采集',
      actor: '财务甲',
      files: [{ fileName: 'a1.png', pageNo: 1, bytes: VALID_PNG }]
    })
    const pageA = impA.items[0].pageId!
    const runA = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: pageA,
      engine: 'test-ocr',
      template: 'grid-7col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['1', 'P1001', '张明', '2008.09', '专技十级', '2024.07', '354'] },
        { kind: 'main', cells: ['2', 'P1004', '李雷', '2014.09', '专技九级', '2024.07', '318'] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-yr-a', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      pageA,
      JSON.stringify({
        runId: runA.runId,
        template: 'grid-7col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: [20, 80, 180, 300, 440, 620, 780, 960],
        bands: [
          [160, 210],
          [210, 260]
        ],
        headings: ['序号', '人员编号', '姓名', '工作时间', '岗位等级', '起薪时间', '月增资额'],
        warnings: ['', ''],
        suspectedVoidIndices: []
      })
    )
    autoMatchArchivePageRows(db, unit.unitId, pageA, unit.unitKey, '财务甲')

    // 批次 B：2025 年晋升薪级（尚未识别时从批次名推断 2025）
    importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2025年正常晋升薪级',
      actor: '财务甲',
      files: [{ fileName: 'b1.png', pageNo: 1, bytes: VALID_PNG_2 }]
    })

    const initialList = listArchiveBatches(db, unit.unitId)
    expect(initialList.map((b) => [b.batchId, b.archiveYear, b.yearInferred, b.recognizedPageCount, b.pageCount, b.publishStatus])).toEqual([
      ['2025年正常晋升薪级', 2025, true, 0, 1, 'draft'],
      ['2026-12-15 自动采集', 2024, true, 1, 1, 'draft']
    ])

    // 财务手动修改批次 A 的年度、类别与展示标题
    const savedMeta = saveArchiveBatchMetadata(
      db,
      unit.unitId,
      {
        batchId: '2026-12-15 自动采集',
        archiveYear: 2024,
        changeType: 'salary_standard',
        title: '2024年调整工资标准'
      },
      '财务甲'
    )
    expect(savedMeta.yearInferred).toBe(false)
    expect(savedMeta.title).toBe('2024年调整工资标准')

    const updatedList = listArchiveBatches(db, unit.unitId)
    const batchA = updatedList.find((b) => b.batchId === '2026-12-15 自动采集')!
    expect(batchA.archiveYear).toBe(2024)
    expect(batchA.changeType).toBe('salary_standard')
    expect(batchA.title).toBe('2024年调整工资标准')
    expect(batchA.yearInferred).toBe(false)

    // 发布载荷应携带年度、变动类别、批次标题与每条记录的起薪年月
    const payload = buildArchiveBatchPublishPayload(
      db,
      originalsRoot,
      unit,
      '2026-12-15 自动采集',
      '财务甲',
      { includeCompressedImages: false }
    )
    expect(payload.archiveYear).toBe(2024)
    expect(payload.changeType).toBe('salary_standard')
    expect(payload.batchTitle).toBe('2024年调整工资标准')
    expect(payload.items).toHaveLength(2)
    expect(payload.items.every((it) => it.effectiveMonth === '2024.07')).toBe(true)
    db.prepare("UPDATE archive_jobs SET payload_json=json_set(payload_json,'$.document',json(?),'$.templateVerified',json('true')) WHERE job_id='ocr-job-yr-a'").run(JSON.stringify({title:'2025年标准调整审批表',explicitYear:2025,changeType:'salary_standard',approvalDate:'2026-01-05'}))
    const result=listArchiveBatches(db,unit.unitId).find(b=>b.batchId==='2026-12-15 自动采集')!
    expect(result.pageDocumentYears[pageA]).toBe(2025)
    expect(result.payrollYears).toContain(2024)

  })

  it('纯规则重算免重跑 OCR：自动补全表头空位、同批复用、撤销过时自动纠偏、保留人工修改，且按人查档返回完整前后薪资字段', () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imported = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2024-recompute-batch',
      actor: '财务甲',
      files: [
        { fileName: 'r1.png', pageNo: 1, bytes: VALID_PNG },
        { fileName: 'r2.png', pageNo: 2, bytes: VALID_PNG_2 }
      ]
    })
    const page1 = imported.items[0].pageId
    const page2 = imported.items[1].pageId

    const rawHeadings1 = [
      '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '最高学历', '岗位',
      '变动前小计', '变动前岗位工资', '变动前薪级', '变动前薪级工资',
      '变动后小计', '变动后岗位工资', '列15', '变动后薪级工资',
      '列17', '起薪年月', '列19', '列20'
    ]
    const rows1 = [
      ['1', 'P1001', '张明', '男', '2008.09', '16年', '大学本科', '专技10级', '3700', '2200', '16级', '1500', '4000', '2400', '17级', '1600', '300', '2024.01', '3', '900'],
      ['2', 'P1004', '李雷', '男', '2014.09', '10年', '大学本科', '专技11级', '3200', '2000', '12级', '1200', '3500', '2200', '13级', '1300', '300', '2024.01', '3', '900']
    ]
    const gapPreview = fillStoredHeaderGaps(rawHeadings1, rows1, 'grade_promotion')
    expect(gapPreview.allFilled).toBe(true)
    expect(gapPreview.headings[14]).toBe('变动后薪级')
    expect(gapPreview.headings[16]).toBe('月增资额')
    expect(gapPreview.headings[18]).toBe('补发月数')
    expect(gapPreview.headings[19]).toBe('补发金额')

    // 反向对称补全：变动前薪级缺失、变动后薪级已知
    const reverseHeadings = [...rawHeadings1]
    reverseHeadings[10] = '列11'
    reverseHeadings[14] = '变动后薪级'
    const reversePreview = fillStoredHeaderGaps(reverseHeadings, rows1, 'grade_promotion')
    expect(reversePreview.allFilled).toBe(true)
    expect(reversePreview.headings[10]).toBe('变动前薪级')

    const run1 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: page1,
      engine: 'rapidocr',
      template: 'unverified-20col',
      rotation: 0,
      rows: rows1.map((cells) => ({ kind: 'main' as const, cells })),
      actor: '财务甲'
    })
    const xs = Array.from({ length: 21 }, (_, idx) => idx * 50)
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-recompute-1', 'ocr', 'succeeded', ?, 'eng', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      page1,
      JSON.stringify({
        runId: run1.runId,
        template: 'unverified-20col',
        turn: 0,
        angle: 0,
        width: 1100,
        height: 800,
        xs,
        bands: [[180, 230], [230, 280]],
        headings: rawHeadings1,
        warnings: ['未知版式', ''],
        suspectedVoidIndices: [],
        templateVerified: false,
        document: {
          title: '2024年事业单位工作人员每年一次晋级花名册',
          changeType: 'grade_promotion',
          explicitYear: 2024,
          approvalDate: '2024-03-10',
          pageTotal: 2,
          pageNumber: 1
        }
      })
    )

    // 第 1 行模拟旧版自动纠偏留下的过时修改（应被重算恢复原值），第 2 行模拟财务人工修改（必须保留）
    const badAutoCells = [...rows1[0]]
    badAutoCells[7] = '管理9级'
    saveArchiveReviewRevision(
      db,
      unit.unitId,
      { pageId: page1, rowId: run1.rowIds[0], runId: run1.runId, reviewedCells: badAutoCells },
      'OCR标准双向核验：旧版误判'
    )
    const manualCells = [...rows1[1]]
    manualCells[12] = '3550'
    saveArchiveReviewRevision(
      db,
      unit.unitId,
      { pageId: page1, rowId: run1.rowIds[1], runId: run1.runId, reviewedCells: manualCells },
      '财务甲'
    )

    // 第 2 页：表头大多缺失，靠 Pass 2 同批同文档相邻页复用升级为 templateVerified=true
    const rows2 = [
      ['3', 'P1001', '张明', '男', '2008.09', '16年', '大学本科', '专技10级', '3700', '2200', '16级', '1500', '4000', '2400', '17级', '1600', '300', '2024.01', '3', '900'],
      ['4', 'P1004', '李雷', '男', '2014.09', '10年', '大学本科', '专技11级', '3200', '2000', '12级', '1200', '3500', '2200', '13级', '1300', '300', '2024.01', '3', '900']
    ]
    const run2 = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId: page2,
      engine: 'rapidocr',
      template: 'unverified-20col',
      rotation: 0,
      rows: rows2.map((cells) => ({ kind: 'main' as const, cells })),
      actor: '财务甲'
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-recompute-2', 'ocr', 'succeeded', ?, 'eng', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      page2,
      JSON.stringify({
        runId: run2.runId,
        template: 'unverified-20col',
        turn: 0,
        angle: 0,
        width: 1100,
        height: 800,
        xs,
        bands: [[180, 230], [230, 280]],
        headings: Array.from({ length: 20 }, (_, i) => (i === 2 ? '姓名' : `列${i + 1}`)),
        warnings: ['未知版式', ''],
        suspectedVoidIndices: [],
        templateVerified: false,
        document: {
          title: '2024年事业单位工作人员每年一次晋级花名册',
          changeType: 'grade_promotion',
          explicitYear: 2024,
          approvalDate: '2024-03-10',
          pageTotal: 2,
          pageNumber: 2
        }
      })
    )

    const summary = recomputeArchivePagesRules(db, unit.unitId, unit.unitKey, '财务甲')
    expect(summary.failedPages).toEqual([])
    expect(summary.recomputedPages).toBe(2)
    expect(summary.newlyVerifiedPages).toBe(2)
    expect(summary.restoredRevisionRows).toBe(1)
    expect(summary.skippedManualRows).toBe(1)
    expect(summary.matchedReadyRows).toBe(4)

    const detail1 = getArchivePageDetail(db, unit.unitId, page1)
    const detail2 = getArchivePageDetail(db, unit.unitId, page2)
    expect(detail1.layoutMeta?.templateVerified).toBe(true)
    expect(detail2.layoutMeta?.templateVerified).toBe(true)
    expect(detail1.rows[0].latestRevision?.reviewedCells[7]).toBe('专技10级')
    expect(detail1.rows[1].latestRevision?.reviewedCells[12]).toBe('3550')

    // 验证「按人查档」返回完整前后薪资字段（供个人变动履历表使用）
    const personRes = queryArchivePersonRecords(db, unit.unitId, unit.unitKey, '张明')
    expect(personRes.records.length).toBeGreaterThanOrEqual(2)
    const rec = personRes.records[0]
    expect(rec.beforePostSalary).toBe(2200)
    expect(rec.afterPostSalary).toBe(2400)
    expect(rec.beforeGradeSalary).toBe(1500)
    expect(rec.afterGradeSalary).toBe(1600)
    expect(rec.beforeSubtotal).toBe(3700)
    expect(rec.afterSubtotal).toBe(4000)
    expect(rec.monthlyDelta).toBe(300)
    expect(rec.backpayMonths).toBe(3)
    expect(rec.backpayAmount).toBe(900)
    expect(rec.workingYears).toBe('16年')
    expect(rec.education).toBe('大学本科')
  })
})
