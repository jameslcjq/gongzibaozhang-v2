import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/config/developmentIsolation', () => ({
  isIsolatedDevelopment: () => false,
  assertDevelopmentFilePath: () => undefined
}))
vi.mock('../../src/main/config/paths', () => ({
  archiveImportFolder: join(tmpdir(), 'mock-bridge-watch'),
  archiveImportSucceededFolder: join(tmpdir(), 'mock-bridge-watch', '已归档'),
  archiveImportFailedFolder: join(tmpdir(), 'mock-bridge-watch', '导入失败'),
  archiveOriginalsRoot: join(tmpdir(), 'mock-bridge-originals'),
  businessImportRoot: join(tmpdir(), 'mock-bridge-import'),
  dataOutputRoot: join(tmpdir(), 'mock-bridge-output'),
  dataRoot: join(tmpdir(), 'mock-bridge-data'),
  desktopInstallRoot: join(tmpdir(), 'mock-bridge-install'),
  salaryOutputRoot: join(tmpdir(), 'mock-bridge-salary'),
  getUniqueDataOutputPath: (fileName: string) => join(tmpdir(), fileName)
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => {
    throw new Error('test should pass db explicitly')
  }
}))

import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  ensureArchiveUnit,
  recordOriginalView,
  importArchiveBatchFiles,
  recordArchiveOcrRun,
  saveArchiveBatchMetadata,
  saveArchivePageYearOverride,
  getArchivePageYearOverride,
  listArchiveBatches,
  getArchivePageDetail,
  archivePhotoGroup
} from '../../src/main/services/archiveService'
import { autoMatchArchivePageRows, fixArchiveRowAndRematch } from '../../src/main/services/archiveAutoMatchService'
import {
  extractArchiveBatchForPayroll,
  extractBriefRecordsFromArchiveBatches,
  getArchivePayrollYearReadiness,
  synthesizeBriefFromRostersAndActive
} from '../../src/main/services/archivePayrollBridgeService'
import {
  stageFilesIntoImportFolder,
  sweepLegacyArchiveImportFolder,
  writeDroppedFilesIntoImportFolder
} from '../../src/main/services/archiveImportWatcher'
import { queryArchiveRosterTable, queryArchivePersonRecords } from '../../src/main/services/archiveRosterExportService'
import type { BackpayActivePerson } from '../../src/shared/salaryAdjustmentBackpay'

const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex'
)

const ADJUST_HEADINGS = [
  '序号', '人员编号', '姓名', '参加工作时间', '工作年限', '应计学龄', '最高学历',
  '岗位等级', '起薪时间',
  '小计', '岗位工资', '见习工资', '薪级', '薪级工资',
  '小计', '岗位工资', '见习工资', '薪级', '薪级工资',
  '月增资额', '起薪年月', '月数', '金额'
]

describe('工资档案 → 年度调资 / 绩效工资桥接与标准表自动校准', () => {
  let root = ''
  let originalsRoot = ''
  let db: Database.Database
  let unitId = ''
  const unitKey = 'TEST-BRIDGE-01'

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'archive-payroll-bridge-'))
    originalsRoot = join(root, 'originals')
    mkdirSync(originalsRoot, { recursive: true })

    db = new Database(':memory:')
    ensureArchiveSchema(db as never)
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
        ('张明', '320101199001011234', '0118', '男', '2020-10', '002事业'),
        ('李雷', '320101199105052222', '0119', '男', '2021-11', '002事业');
    `)
    unitId = ensureArchiveUnit(db as never, unitKey).unitId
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

  it('无 Excel 时直接提取档案批次：正确行自动校准通过、错数字行拦出校准并在修正后自动通过', () => {
    const imported = importArchiveBatchFiles(db as never, originalsRoot, {
      unitId,
      batchId: '2024-adjust-batch',
      files: [{ fileName: 'page1.png', bytes: VALID_PNG, pageNo: 1 }],
      actor: '测试经办'
    })
    saveArchiveBatchMetadata(
      db as never,
      unitId,
      {
        batchId: '2024-adjust-batch',
        archiveYear: 2024,
        title: '2024调整工资标准花名册',
        changeType: 'salary_adjust'
      },
      '测试经办'
    )

    const pageId = imported.items[0].pageId!
    const ocrRun = recordArchiveOcrRun(db as never, {
      unitId,
      pageId,
      engine: 'test-ocr',
      template: 'adjust-2024',
      rotation: 0,
      actor: '测试经办',
      rows: [
        {
          kind: 'main',
          // 张明：2024 高中+10% 专技12级 2118 / 10级薪级 820 → 全部吻合标准表
          cells: [
            '108', '0118', '张明', '2020.10', '6年', '4年', '本科',
            '专技12级', '2024.07',
            '2620', '1892', '--', '10级', '728',
            '2938', '2118', '--', '10级', '820',
            '318', '2024.07', '3', '954'
          ]
        },
        {
          kind: 'main',
          // 李雷：故意把变动后岗位工资 2118 识别错成 2119
          cells: [
            '109', '0119', '李雷', '2021.11', '5年', '4年', '本科',
            '专技12级', '2024.07',
            '2568', '1892', '--', '9级', '676',
            '2880', '2119', '--', '9级', '762',
            '312', '2024.07', '5', '1560'
          ]
        }
      ]
    })

    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-bridge-1', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '测试经办')`
    ).run(
      unitId,
      pageId,
      JSON.stringify({
        runId: ocrRun.runId,
        template: 'adjust-2024',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 800,
        xs: [0, 1000],
        bands: [
          [100, 150],
          [150, 200]
        ],
        headings: ADJUST_HEADINGS,
        warnings: ['', ''],
        suspectedVoidIndices: []
      })
    )

    autoMatchArchivePageRows(db as never, unitId, pageId, unitKey, '测试经办')

    // 首次提取：张明自动通过，李雷被标为 calibration issue 且默认不入算（不出现在 entries 中）
    const firstExtract = extractArchiveBatchForPayroll(db as never, unitId, unitKey, '2024-adjust-batch')
    expect(firstExtract.summary.entryCount).toBe(1)
    expect(firstExtract.roster.entries.map((e) => e.name)).toEqual(['张明'])
    expect(firstExtract.summary.autoVerifiedCount).toBe(1)
    expect(firstExtract.summary.issueCount).toBe(1)
    expect(firstExtract.summary.issues[0].name).toBe('李雷')
    expect(firstExtract.roster.approvalCheck.passed).toBe(false)
    expect(firstExtract.roster.filePath).toBe('archive-batch:2024-adjust-batch')

    // 单页人工归属优先于识别年度。起薪年月、原始行、人员绑定均不变。
    const originalDetail = getArchivePageDetail(db as never, unitId, pageId)
    saveArchivePageYearOverride(db as never, unitId, { pageId, archiveYear: 2023 }, '测试经办')
    expect(getArchivePageYearOverride(db as never, unitId, pageId)).toBe(2023)
    expect(listArchiveBatches(db as never, unitId)[0].pageYears?.[pageId]).toEqual([2023])
    const moved = queryArchiveRosterTable(db as never, unitId, unitKey, '测试单位', { year: 2023 })
    expect(moved.rows).toHaveLength(2)
    expect(moved.rows.map(row => row.archiveYear)).toEqual([2023, 2023])
    expect(moved.rows.map(row => row.effectiveYm)).toEqual(['2024.07', '2024.07'])
    expect(queryArchiveRosterTable(db as never, unitId, unitKey, '测试单位', { year: 2024 }).rows).toHaveLength(0)
    expect(queryArchivePersonRecords(db as never, unitId, unitKey, '张明').records[0].archiveYear).toBe(2023)
    expect(getArchivePageDetail(db as never, unitId, pageId)).toEqual(originalDetail)
    expect(archivePhotoGroup(['2024-07'], 'salary_standard', '测试', 2024, 2023).year).toBe('2023年')
    expect(extractArchiveBatchForPayroll(db as never, unitId, unitKey, '2024-adjust-batch', { filterYear: 2023 }).roster.entries).toHaveLength(0)
    expect(getArchivePayrollYearReadiness(db as never, unitId, unitKey, 2024).totalEntryCount).toBe(1)
    expect(listArchiveBatches(db as never, unitId)[0].payrollYears).toEqual([2024])
    expect(() => saveArchivePageYearOverride(db as never, unitId, { pageId, archiveYear: 20800 }, '测试经办')).toThrow()
    expect(() => saveArchivePageYearOverride(db as never, 'bad-unit', { pageId, archiveYear: 2025 }, '测试经办')).toThrow()
    saveArchivePageYearOverride(db as never, unitId, { pageId, archiveYear: null }, '测试经办')
    expect(getArchivePageYearOverride(db as never, unitId, pageId)).toBeUndefined()
    expect(listArchiveBatches(db as never, unitId)[0].pageYears?.[pageId]).toEqual([2024])


    // 显式选择「忽略剩余差异」时，才允许异常行放行参与计算
    const ignoredExtract = extractArchiveBatchForPayroll(db as never, unitId, unitKey, '2024-adjust-batch', {
      includeMismatch: true
    })
    expect(ignoredExtract.summary.entryCount).toBe(2)
    expect(ignoredExtract.roster.entries.map((e) => e.name)).toEqual(['张明', '李雷'])

    // 验证年度就绪度：修正前 1 条已通过 + 1 条待校准（橙点），修正后 2 条通过 + 0 条待校准（绿点）
    const readinessBefore = getArchivePayrollYearReadiness(db as never, unitId, unitKey, 2024)
    expect(readinessBefore.totalEntryCount).toBe(1)
    expect(readinessBefore.totalIssueCount).toBe(1)

    const read = () => getArchivePayrollYearReadiness(db as never, unitId, unitKey, 2024)
    for (let i = 0; i < 120; i++) {
      recordOriginalView(db as never, unitId, 'tester', 'test', 'test')
      expect(read().batches).toBe(readinessBefore.batches)
    }
    expect(db.prepare("SELECT COUNT(*) n FROM archive_activity WHERE action='view_original'").get()).toEqual({ n: 120 })
    db.exec('BEGIN')
    try {
      expect(read().batches).not.toBe(readinessBefore.batches)
    } finally { db.exec('ROLLBACK') }
    db.prepare('UPDATE archive_units SET unit_key=unit_key WHERE unit_id=?').run(unitId)
    expect(read().batches).not.toBe(readinessBefore.batches)

    // 人工采纳标准值 2118 修正李雷这一行后，再次提取应全部自动通过
    const fixedCells = [...firstExtract.summary.issues[0].cells]
    fixedCells[15] = '2118'
    fixArchiveRowAndRematch(
      db as never,
      unitId,
      {
        pageId,
        rowId: firstExtract.summary.issues[0].rowId,
        runId: ocrRun.runId,
        reviewedCells: fixedCells,
        unitKey
      },
      '测试经办'
    )

    const readinessAfter = getArchivePayrollYearReadiness(db as never, unitId, unitKey, 2024)
    expect(readinessAfter.totalEntryCount).toBe(2)
    expect(readinessAfter.totalIssueCount).toBe(0)

    const secondExtract = extractArchiveBatchForPayroll(db as never, unitId, unitKey, '2024-adjust-batch')
    expect(secondExtract.summary.autoVerifiedCount).toBe(2)
    expect(secondExtract.summary.issueCount).toBe(0)
    expect(secondExtract.roster.approvalCheck.passed).toBe(true)

    // 验证无 Excel 简表模式：自动合成年度调资目标记录
    const activePeople: BackpayActivePerson[] = [
      {
        personKey: 'id:320101199001011234',
        recordId: 1,
        name: '张明',
        idCard: '320101199001011234',
        salaryCategory: '002事业',
        workStartYm: '2020-10',
        amounts: { 岗位工资: 1892, 薪级工资: 728, 岗位津贴: 705, 生活补贴: 985 }
      },
      {
        personKey: 'id:320101199105052222',
        recordId: 2,
        name: '李雷',
        idCard: '320101199105052222',
        salaryCategory: '002事业',
        workStartYm: '2021-11',
        amounts: { 岗位工资: 1892, 薪级工资: 676, 岗位津贴: 705, 生活补贴: 985 }
      }
    ]
    const synth = synthesizeBriefFromRostersAndActive([secondExtract.roster], activePeople)
    expect(synth.records).toHaveLength(2)
    const zhang = synth.records.find((r) => r.name === '张明')
    expect(zhang?.amounts['岗位工资']).toBe(2118)
    expect(zhang?.amounts['薪级工资']).toBe(820)
    expect(zhang?.amounts['岗位津贴']).toBe(705) // 未出现在花名册中的津贴沿用现行标准
    expect(zhang?.appointmentYm).toBe('2024-07')

    // 验证绩效工资分段记录提取
    const perfBrief = extractBriefRecordsFromArchiveBatches(db as never, unitId, unitKey, ['2024-adjust-batch'])
    expect(perfBrief.records).toHaveLength(2)
    expect(perfBrief.records.find((r) => r.name === '李雷')?.appointmentYm).toBe('2024-07')
    expect(perfBrief.records.find((r) => r.name === '李雷')?.amounts['岗位工资']).toBe(2118)
  })

  it('旧「工资档案待导入」目录残留原图自动迁入统一「数据导入」并清理空目录，页面上传/拖入同源落盘', () => {
    const legacyDir = join(root, '工资档案待导入')
    const unifiedImportDir = join(root, '数据导入')
    mkdirSync(join(legacyDir, '已归档'), { recursive: true })
    mkdirSync(join(legacyDir, '导入失败'), { recursive: true })
    writeFileSync(join(legacyDir, 'pending_01.png'), VALID_PNG)

    const migrated = sweepLegacyArchiveImportFolder(legacyDir, unifiedImportDir)
    expect(migrated).toBe(1)
    expect(existsSync(join(unifiedImportDir, 'pending_01.png'))).toBe(true)
    expect(existsSync(legacyDir)).toBe(false)

    // 页面「上传 Excel / 照片」及拖拽投递统一落入「数据导入」
    const externalDir = join(root, 'external')
    mkdirSync(externalDir, { recursive: true })
    const extExcel = join(externalDir, '简表.xlsx')
    const extPhoto = join(externalDir, '花名册_02.png')
    writeFileSync(extExcel, Buffer.from('mock-xlsx'))
    writeFileSync(extPhoto, VALID_PNG)

    const staged = stageFilesIntoImportFolder([extExcel, extPhoto], unifiedImportDir)
    expect(staged.stagedExcelPaths).toHaveLength(1)
    expect(staged.stagedImagePaths).toHaveLength(1)
    expect(existsSync(join(unifiedImportDir, '简表.xlsx'))).toBe(true)
    expect(existsSync(join(unifiedImportDir, '花名册_02.png'))).toBe(true)

    const dropped = writeDroppedFilesIntoImportFolder(
      [
        { fileName: '拖入花名册.xls', base64: Buffer.from('mock-xls').toString('base64') },
        { fileName: '拖入照片.jpg', base64: `data:image/jpeg;base64,${VALID_PNG.toString('base64')}` }
      ],
      unifiedImportDir
    )
    expect(dropped.stagedExcelPaths).toHaveLength(1)
    expect(dropped.stagedImagePaths).toHaveLength(1)
    expect(existsSync(join(unifiedImportDir, '拖入花名册.xls'))).toBe(true)
    expect(existsSync(join(unifiedImportDir, '拖入照片.jpg'))).toBe(true)

    // 超过 12 MiB 的拖入图片在落盘前即被拦截
    const oversizedB64 = 'A'.repeat(17 * 1024 * 1024)
    expect(() =>
      writeDroppedFilesIntoImportFolder([{ fileName: '超大照片.jpg', base64: oversizedB64 }], unifiedImportDir)
    ).toThrow(/超过 12 MiB/)
    expect(existsSync(join(unifiedImportDir, '超大照片.jpg'))).toBe(false)
  })

  it('同名老师按唯一身份精准区分不互相覆盖，未绑定身份的同名记录暂缓自动合并并给出提醒', async () => {
    const { createHash } = await import('node:crypto')
    const hashA = createHash('sha256').update('320101199001010001').digest('hex')
    const hashB = createHash('sha256').update('320101199202020002').digest('hex')

    const activePeople: BackpayActivePerson[] = [
      {
        name: '王强',
        idCard: '320101199001010001',
        deptOrder: 1,
        salaryType: '事业',
        basicBackpay: 0,
        workStartYm: '2015-09',
        amounts: { 岗位工资: 1892, 薪级工资: 728, 岗位津贴: 705, 生活补贴: 985 }
      },
      {
        name: '王强',
        idCard: '320101199202020002',
        deptOrder: 2,
        salaryType: '事业',
        basicBackpay: 0,
        workStartYm: '2019-09',
        amounts: { 岗位工资: 1892, 薪级工资: 624, 岗位津贴: 705, 生活补贴: 985 }
      }
    ]

    // 1. 已绑定唯一 identityHash 的两位同名老师分别精准计算，互不覆盖
    const boundSynth = synthesizeBriefFromRostersAndActive(
      [
        {
          sourceFileName: '档案测试',
          rosterType: 'title_change',
          rosterTypeLabel: '职称等级变动花名册',
          title: '2024调资',
          warnings: [],
          approvalCheck: { declaredCount: null, declaredMonthlyTotal: null, parsedCount: 2, parsedMonthlyTotal: 0, passed: true, warnings: [] },
          entries: [
            {
              sourceFileName: '档案测试',
              rosterType: 'title_change',
              rowNumber: 1,
              personCode: 'P01',
              name: '王强',
              identityHash: hashA,
              effectiveYm: '2024-07',
              before: {},
              after: { 岗位工资: 2118, 薪级工资: 820 },
              beforeSubtotal: 0,
              afterSubtotal: 2938,
              monthlyDelta: 0
            },
            {
              sourceFileName: '档案测试',
              rosterType: 'title_change',
              rowNumber: 2,
              personCode: 'P02',
              name: '王强',
              identityHash: hashB,
              effectiveYm: '2024-08',
              before: {},
              after: { 岗位工资: 2050, 薪级工资: 700 },
              beforeSubtotal: 0,
              afterSubtotal: 2750,
              monthlyDelta: 0
            }
          ]
        }
      ],
      activePeople
    )
    expect(boundSynth.warnings).toHaveLength(0)
    expect(boundSynth.records).toHaveLength(2)
    expect(boundSynth.records.find((r) => r.personCode === 'P01')?.amounts['岗位工资']).toBe(2118)
    expect(boundSynth.records.find((r) => r.personCode === 'P02')?.amounts['岗位工资']).toBe(2050)

    // 2. 未绑定身份的同名记录不自动套用到任何同名在职人员身上，并输出人工确认提醒
    const unboundSynth = synthesizeBriefFromRostersAndActive(
      [
        {
          sourceFileName: '未绑定档案',
          rosterType: 'title_change',
          rosterTypeLabel: '职称等级变动花名册',
          title: '2024未绑定',
          warnings: [],
          approvalCheck: { declaredCount: null, declaredMonthlyTotal: null, parsedCount: 1, parsedMonthlyTotal: 0, passed: true, warnings: [] },
          entries: [
            {
              sourceFileName: '未绑定档案',
              rosterType: 'title_change',
              rowNumber: 1,
              personCode: '',
              name: '王强',
              effectiveYm: '2024-07',
              before: {},
              after: { 岗位工资: 2300 },
              beforeSubtotal: 0,
              afterSubtotal: 2300,
              monthlyDelta: 0
            }
          ]
        }
      ],
      activePeople
    )
    expect(unboundSynth.warnings.some((w) => w.includes('同名人员') && w.includes('王强'))).toBe(true)
    expect(unboundSynth.records).toHaveLength(1)
    expect(unboundSynth.records[0].remark).toContain('同名人员待人工确认')
  })
})
