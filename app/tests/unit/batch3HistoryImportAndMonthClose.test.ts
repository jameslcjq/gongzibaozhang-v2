import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { integratedActiveInsuranceFields, integratedActivePayFields } from '../../src/main/services/monthly-payroll/integratedPayrollRules'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  failLog: 0,
  logged: 0,
  failAdvanceAfterHistory: false,
  columns: [] as string[],
  openDialogFiles: ['fictional-retired.xlsx'] as string[],
  confirmResponses: [] as number[],
  confirmMessages: [] as string[],
  inferredName: '退休工资',
  workbookRows: [] as Array<Record<string, unknown>>,
  existingPeriods: [] as Array<{ year: number; month: number; snapshotSource: string; sealed: boolean; rowCount: number }>,
  existingRecordsByPeriod: new Map<string, Array<{ salaryTypeId: string; salaryCategory: string; name: string; idCard: string; values: Record<string, unknown> }>>(),
  saveCalls: [] as unknown[][],
  unit: { unitImportCode: '512001', unitFullName: '测试第一小学' }
}))

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: state.openDialogFiles }),
    showMessageBox: async (options: { message?: string; detail?: string }) => {
      state.confirmMessages.push(`${options.message ?? ''}\n${options.detail ?? ''}`)
      const next = state.confirmResponses.shift()
      return { response: next ?? 0 }
    }
  }
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql).all(...(params as never[])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql).get(...(params as never[])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    if (sql.includes('INSERT INTO file_operation_logs') && state.failLog > 0 && ++state.logged === state.failLog) {
      throw new Error('模拟文件搬移日志失败')
    }
    state.db!.prepare(sql).run(...(params as never[]))
  },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...(params as never[]))
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  },
  refreshAllPersonnelStatuses: async () => undefined
}))

vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => state.columns.map((name) => ({ columnName: name, field: { name } }))
}))

vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({
    worksheetId: `ws-${name}`,
    name,
    fields: state.columns.map((col) => ({ fieldId: col, name: col, type: 'text', controlType: 1 }))
  }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))

vi.mock('../../src/main/services/worksheetInference', () => ({
  inferWorksheet: async () => ({
    worksheet: { worksheetId: `ws-${state.inferredName}`, name: state.inferredName, fields: [] }
  })
}))

vi.mock('../../src/main/services/excelWorkbookRows', () => ({
  readWorkbookRows: async () => state.workbookRows
}))

vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ ...state.unit, hasTemporaryStaff: false })
}))

vi.mock('../../src/main/config/paths', () => ({
  getSalaryPeriodOutputPath: (...parts: unknown[]) => join(state.root, 'archive', ...parts.map(String))
}))

vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: () => undefined }))

vi.mock('../../src/main/services/monthly-payroll/salaryHtmlPrintService', () => ({
  countReportSheetPrintPages: async () => 1
}))

vi.mock('../../src/main/services/historySalary', async (original) => {
  const actual = await original<typeof import('../../src/main/services/historySalary')>()
  return {
    ...actual,
    listHistorySalaryPeriods: async () => {
      if (state.existingPeriods.length > 0) return state.existingPeriods as never
      return actual.listHistorySalaryPeriods()
    },
    savePeriod: async (...args: Parameters<typeof actual.savePeriod>) => {
      state.saveCalls.push(args)
      if (state.db && state.db.prepare("SELECT 1 FROM sqlite_master WHERE name='history_salary_periods'").get()) {
        return actual.savePeriod(...args)
      }
      return actual.savePeriod(...args)
    }
  }
})

import { importHistorySalaryFiles } from '../../src/main/services/historySalaryFileImport'
import { archiveMonthlyPayrollRun, cancelMonthlyPayrollMonthClose } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'

function setupDb() {
  state.root = mkdtempSync(join(tmpdir(), 'batch3-history-month-'))
  state.db = new DatabaseSync(':memory:')
  state.failLog = 0
  state.logged = 0
  state.failAdvanceAfterHistory = false
  state.confirmResponses = []
  state.confirmMessages = []
  state.saveCalls = []
  state.existingPeriods = []
  state.existingRecordsByPeriod = new Map()
  state.unit = { unitImportCode: '512001', unitFullName: '测试第一小学' }
  state.columns = [
    ...new Set([
      '业务年度', '月份', '单位编码', '单位名称', '姓名', '证件号码', '工资类别名称',
      '工资批次编码', '工资批次名称', '备注一', '补发工资', '补扣工资', '当月个人所得税',
      '应发工资', '应发工资小计', '代扣工资', '代扣合计', '实发合计',
      ...integratedActivePayFields, ...integratedActiveInsuranceFields
    ])
  ]
  state.db.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT,
      source_salary_path TEXT, source_social_path TEXT, source_tax_path TEXT, insurance_import_path TEXT,
      salary_import_path TEXT, payroll_backpay_path TEXT, voucher_import_path TEXT, report_snapshot TEXT,
      retired_salary_import_path TEXT, retired_backpay_path TEXT, push_file_results TEXT,
      archived_at TEXT, archive_dir TEXT, archive_manifest TEXT, is_outdated INTEGER DEFAULT 0,
      outdated_at TEXT, outdated_reason TEXT, insurance_push_status TEXT, voucher_push_status TEXT, salary_push_status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE file_operation_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, action TEXT, file_path TEXT, target_path TEXT, file_label TEXT, existed INTEGER, file_size INTEGER, sha256 TEXT, error TEXT);
  `)
  for (const name of ['在职工资', '退休工资', '其他工资']) {
    state.db.exec(`CREATE TABLE "${name}" (id INTEGER PRIMARY KEY, ${state.columns.map((column) => `"${column}" TEXT`).join(',')}, md_updated_at TEXT)`)
    state.db.prepare(
      `INSERT INTO "${name}" (id,"业务年度","月份","单位编码","单位名称","姓名","证件号码","工资类别名称","补发工资","补扣工资","实发合计",md_updated_at)
       VALUES (1,'2026','8','512001','测试第一小学','测试甲','TEST-${name}-001','002事业','100','20','3000','initial')`
    ).run()
  }
}

beforeEach(() => setupDb())
afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('R-AUDIT-20261126-06 历史工资文件导入校验', () => {
  it('明确属于外校的文件禁止导入，不写入任何历史记录', async () => {
    state.inferredName = '在职工资'
    state.openDialogFiles = ['external-school.xlsx']
    state.workbookRows = [{
      业务年度: 2025,
      月份: 11,
      单位编码: '999888',
      单位名称: '外校测试中学',
      姓名: '外校张三',
      证件号码: 'TEST-EXT-001',
      工资类别名称: '在职人员',
      实发合计: 5000
    }]
    await expect(importHistorySalaryFiles()).rejects.toThrow(/单位.*不一致|外校/)
    expect(state.saveCalls).toHaveLength(0)
  })

  it('缺少单位信息的旧文件要求人工确认，取消则中止、确认则继续导入', async () => {
    state.inferredName = '在职工资'
    state.openDialogFiles = ['legacy-no-unit.xlsx']
    state.workbookRows = [{
      业务年度: 2025,
      月份: 10,
      姓名: '旧表李四',
      证件号码: 'TEST-LEG-001',
      工资类别名称: '在职人员',
      实发合计: 4200
    }]
    state.confirmResponses = [1] // 取消
    await expect(importHistorySalaryFiles()).rejects.toThrow(/取消/)
    expect(state.confirmMessages.length).toBeGreaterThan(0)
    expect(state.saveCalls).toHaveLength(0)

    state.confirmResponses = [0] // 确认归属本校
    const res = await importHistorySalaryFiles()
    expect(res.syncedRows).toBe(1)
    expect(state.saveCalls).toHaveLength(1)
  })

  it('退休文件按备注一非空或类别拆分至历史其他工资，不混入退休档', async () => {
    state.inferredName = '退休工资'
    state.openDialogFiles = ['retired-with-other.xlsx']
    state.workbookRows = [
      {
        业务年度: 2025,
        月份: 12,
        单位编码: '512001',
        单位名称: '测试第一小学',
        姓名: '退休甲',
        证件号码: 'TEST-RET-001',
        工资类别名称: '006事业退休',
        备注一: '',
        实发合计: 3600
      },
      {
        业务年度: 2025,
        月份: 12,
        单位编码: '512001',
        单位名称: '测试第一小学',
        姓名: '遗属乙',
        证件号码: 'TEST-OTH-001',
        工资类别名称: '006事业退休',
        备注一: '遗属生活补助',
        实发合计: 800
      }
    ]
    const res = await importHistorySalaryFiles()
    expect(res.syncedRows).toBe(2)
    expect(state.saveCalls).toHaveLength(1)
    const records = state.saveCalls[0][2] as Array<{ name: string; salaryTypeId: string }>
    expect(records.find((r) => r.name === '退休甲')?.salaryTypeId).toBe('file-退休工资')
    expect(records.find((r) => r.name === '遗属乙')?.salaryTypeId).toBe('file-其他工资')
    const options = state.saveCalls[0][6] as { replaceSalaryTypeIds: string[] }
    expect(options.replaceSalaryTypeIds.sort()).toEqual(['file-其他工资', 'file-退休工资'])
  })

  it('全空白行跳过；缺姓名或证件号码但有金额的行阻止入库并列出文件名、行号及异常内容', async () => {
    state.inferredName = '在职工资'
    state.openDialogFiles = ['broken-row.xlsx']
    state.workbookRows = [
      { 业务年度: '', 月份: '', 姓名: '', 证件号码: '', 实发合计: '' },
      {
        业务年度: 2025,
        月份: 11,
        单位编码: '512001',
        单位名称: '测试第一小学',
        姓名: '无证王五',
        证件号码: '',
        工资类别名称: '在职人员',
        实发合计: 3888
      }
    ]
    await expect(importHistorySalaryFiles()).rejects.toThrow(/broken-row\.xlsx.*第.*行.*3888|证件号码/)
    expect(state.saveCalls).toHaveLength(0)
  })

  it('未封存外部同月已存在历史时，需人工确认差异后才允许替换', async () => {
    state.inferredName = '在职工资'
    state.openDialogFiles = ['reimport-unsealed.xlsx']
    state.workbookRows = [{
      业务年度: 2025,
      月份: 9,
      单位编码: '512001',
      单位名称: '测试第一小学',
      姓名: '在职甲',
      证件号码: 'TEST-ACT-001',
      工资类别名称: '在职人员',
      实发合计: 4500
    }]
    // 第一次导入建立未封存外部历史
    await importHistorySalaryFiles()
    expect(state.saveCalls).toHaveLength(1)

    // 第二次替换同月未封存外部历史：取消应中止
    state.workbookRows = [{
      业务年度: 2025,
      月份: 9,
      单位编码: '512001',
      单位名称: '测试第一小学',
      姓名: '在职甲',
      证件号码: 'TEST-ACT-001',
      工资类别名称: '在职人员',
      实发合计: 4800
    }]
    state.confirmMessages = []
    state.confirmResponses = [1]
    await expect(importHistorySalaryFiles()).rejects.toThrow(/取消/)
    expect(state.confirmMessages.some((msg) => msg.includes('2025年9月') && msg.includes('4500') && msg.includes('4800'))).toBe(true)
    expect(state.saveCalls).toHaveLength(1)

    // 确认后允许替换
    state.confirmResponses = [0]
    await importHistorySalaryFiles()
    expect(state.saveCalls).toHaveLength(2)
  })
})

describe('R-AUDIT-20261126-09 反月结后再次月结失败恢复隔离与残留清理', () => {
  it('反月结后再次月结在文件搬移阶段中断，撤销未完成月结时不误用第一轮记录且清理半成品归档文件', async () => {
    mkdirSync(join(state.root, 'input'), { recursive: true })
    const salary = join(state.root, 'input', '工资.xlsx')
    const social = join(state.root, 'input', '社保.xls')
    const insurance = join(state.root, 'input', '保险导入.xls')
    for (const file of [salary, social, insurance]) writeFileSync(file, `round1:${file}`)
    state.db!.prepare(
      'INSERT INTO monthly_payroll_runs (id,year,month,unit_full_name,source_salary_path,source_social_path,insurance_import_path) VALUES (1,2026,8,?,?,?,?)'
    ).run('测试学校', salary, social, insurance)

    // 第一轮月结成功，随后反月结
    await archiveMonthlyPayrollRun(1)
    await cancelMonthlyPayrollMonthClose(1)

    // 反月结后，模拟重新生成了新的导出文件并尝试第二轮月结，但在第 2 个文件搬移写日志时失败
    writeFileSync(insurance, 'round2:insurance')
    state.db!.prepare('UPDATE monthly_payroll_runs SET is_outdated = 0, insurance_import_path = ? WHERE id = 1').run(insurance)
    state.logged = 0
    state.failLog = 2
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟文件搬移日志失败')

    // 确认第二轮在归档目录里留下了至少 1 个半成品归档文件
    const archiveDir = join(state.root, 'archive', '2026', '8')
    expect(existsSync(archiveDir)).toBe(true)
    expect(readdirSync(archiveDir).length).toBeGreaterThan(0)

    // 取消故障注入，执行撤销未完成月结
    state.failLog = 0
    await cancelMonthlyPayrollMonthClose(1)

    // 1. 三张工资表仍保持 2026-08（未误用第一轮 period-advance 报错或破坏）
    const activeRow = state.db!.prepare('SELECT "月份", "补发工资" FROM "在职工资" WHERE id = 1').get() as { 月份: string; 补发工资: string }
    expect(Number(activeRow.月份)).toBe(8)
    expect(Number(activeRow.补发工资)).toBe(100)
    // 2. 源文件恢复在原位
    expect(existsSync(salary)).toBe(true)
    expect(existsSync(social)).toBe(true)
    // 3. 第二轮半成品归档文件与空归档目录已清理干净
    expect(existsSync(archiveDir) ? readdirSync(archiveDir) : []).toEqual([])
  })
})
