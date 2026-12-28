import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: ''
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params as []),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params as []),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const res = state.db!.prepare(sql).run(...params as [])
    return { lastID: Number(res.lastInsertRowid), changes: Number(res.changes) }
  }
}))

vi.mock('../../src/main/config/paths', () => ({
  get dataRoot() { return state.root },
  getDataOutputPath: () => state.root,
  getUniqueDataOutputPath: (fileName: string) => join(state.root, fileName)
}))

vi.mock('../../src/main/config/developmentIsolation', () => ({
  developmentCheckedPath: (p: string) => p
}))

vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'U01', unitFullName: '测试学校' })
}))

import {
  getPayrollAnnualReport,
  savePayrollAnnualReportRows
} from '../../src/main/services/payrollAnnualReportService'
import { ensurePayrollAnnualReportSchema } from '../../src/main/db/payrollAnnualReportSchema'
import { commitBudgetDualOutputFiles } from '../../src/main/services/budgetPersonnelService'
import type { AnnualReportRow } from '../../src/shared/payrollAnnualReport'

function sampleRow(name: string, idCard: string, remark = ''): AnnualReportRow {
  return {
    序号: 1,
    姓名: name,
    身份证号: idCard,
    性别: '男',
    民族: '汉族',
    出生年月: '199001',
    学历: '本科',
    是否在编: '是',
    人员类别: '专技人员',
    '学科门类(选填)': '',
    是否从事基础研究: '否',
    领取工资月数: 12,
    '12月份是否在岗': '是',
    参加工作时间: '201209',
    '乡镇工作年限（年）': 5,
    '工龄（年）': 14,
    '不计算工龄的大专以上学龄（年）': 0,
    职务名称: '',
    是否军转干部: '否',
    执行基本工资对应岗位: '专技十级',
    执行基本工资对应岗位聘用起始时间: '202001',
    '薪级（含浮动薪级和浮动改固定薪级）': 15,
    是否属于义务教育教师: '是',
    '是否属于护士或教师（基本工资提高10%）': '是',
    '是否属于地质、测绘行业野外工作人员': '否',
    '岗位工资（试用期工资）': 2200,
    薪级工资: 1000,
    岗位津贴: 880,
    生活补贴: 400,
    农村学校教师补贴: 0,
    奖励性绩效工资: 0,
    基础绩效增核: 0,
    教龄津贴: '是',
    教龄津贴金额: 10,
    '乡镇工作补贴（元/月）': 0,
    '教师课后延时补贴（元/年）': 0,
    '单位缴存的住房公积金（元/月）': 0,
    '住房补贴（元/月）': 0,
    '上下班交通费补贴（元/月）': 0,
    '公务用车改革补贴（元/月）': 0,
    备注: remark,
    说明: ''
  }
}

beforeEach(async () => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-batch5-'))
  state.db = new DatabaseSync(':memory:')
  await ensurePayrollAnnualReportSchema(state.db as never)
  state.db.prepare(
    `INSERT INTO payroll_annual_reports (year, base_period, base_source, rows_json, updated_at)
     VALUES (2025, '2025-12', 'history', ?, '2026-01-01T00:00:00.000Z'),
            (2026, '2026-12', 'history', ?, '2026-01-01T00:00:00.000Z')`
  ).run(
    JSON.stringify([sampleRow('甲', '321322199001010001', '2025初始')]),
    JSON.stringify([sampleRow('甲', '321322199001010001', '2026初始')])
  )
})

afterEach(() => {
  state.db?.close()
  state.db = undefined
  rmSync(state.root, { recursive: true, force: true })
})

describe('第五批（09）：年报版本比对与并发冲突保护', () => {
  it('同年度并发及同步后继续编辑均由版本比对拦截旧页面覆盖，不同年度互不影响', async () => {
    const pageA = (await getPayrollAnnualReport(2026))!
    const pageB = (await getPayrollAnnualReport(2026))!
    expect(pageA.updatedAt).toBe(pageB.updatedAt)

    // 页面 A 先保存成功
    const savedA = await savePayrollAnnualReportRows({
      year: 2026,
      rows: [sampleRow('甲', '321322199001010001', '页面A修改')],
      expectedUpdatedAt: pageA.updatedAt
    })
    expect(savedA.updatedAt).not.toBe(pageA.updatedAt)

    // 页面 B 拿着旧版本保存 -> 必须拒绝覆盖，保留页面 A 最新数据
    await expect(
      savePayrollAnnualReportRows({
        year: 2026,
        rows: [sampleRow('甲', '321322199001010001', '页面B旧覆盖')],
        expectedUpdatedAt: pageB.updatedAt
      })
    ).rejects.toThrow('已取消保存')
    expect((await getPayrollAnnualReport(2026))!.rows[0].备注).toBe('页面A修改')

    // 模拟同步写入更新了 2026 年度 updated_at 后，页面 A 继续拿着上次版本保存 -> 同样拦截
    state.db!.prepare(
      `UPDATE payroll_annual_reports SET rows_json = ?, updated_at = '2026-12-28T10:00:00.000Z' WHERE year = 2026`
    ).run(JSON.stringify([sampleRow('甲', '321322199001010001', '远端同步更新')]))
    await expect(
      savePayrollAnnualReportRows({
        year: 2026,
        rows: [sampleRow('甲', '321322199001010001', '页面A继续编辑')],
        expectedUpdatedAt: savedA.updatedAt
      })
    ).rejects.toThrow('已取消保存')
    expect((await getPayrollAnnualReport(2026))!.rows[0].备注).toBe('远端同步更新')

    // 不同年度（2025）互不影响，可正常保存
    const report2025 = (await getPayrollAnnualReport(2025))!
    const saved2025 = await savePayrollAnnualReportRows({
      year: 2025,
      rows: [sampleRow('甲', '321322199001010001', '2025独立更新')],
      expectedUpdatedAt: report2025.updatedAt
    })
    expect(saved2025.rows[0].备注).toBe('2025独立更新')
    expect((await getPayrollAnnualReport(2026))!.rows[0].备注).toBe('远端同步更新')
  })

  it('前端 PayrollAnnualReportPage.vue 保存时传递 expectedUpdatedAt 且冲突时不清空未保存编辑', () => {
    const vue = readFileSync(resolve('src/renderer/src/components/PayrollAnnualReportPage.vue'), 'utf8')
    expect(vue).toContain('expectedUpdatedAt: reportDetail.value?.updatedAt')
    // 只有 save 成功路径才会把 hasUnsavedChanges 置为 false
    const saveStart = vue.indexOf('async function saveRows()')
    const saveEnd = vue.indexOf('async function handleExport', saveStart)
    const saveBody = vue.slice(saveStart, saveEnd)
    expect(saveBody.indexOf('hasUnsavedChanges.value = false')).toBeLessThan(saveBody.indexOf('catch (error)'))
  })
})

describe('第五批（10/合并PDF）：合并凭证 PDF 使用 getUniqueDataOutputPath 按当天日期归档', () => {
  it('main.ts 的 saveMergedVoucherPdf 调用 getUniqueDataOutputPath 而非直接写入 dataOutputRoot', () => {
    const mainSrc = readFileSync(resolve('src/main/main.ts'), 'utf8')
    const start = mainSrc.indexOf('function saveMergedVoucherPdf(')
    const end = mainSrc.indexOf('// 公积金个人信息表落地时', start)
    const body = mainSrc.slice(start, end)
    expect(body).toContain('getUniqueDataOutputPath(')
    expect(body).not.toContain('join(dir,')
  })
})

describe('第五批（12）：预算双文件临时写入校验、安装包先验后删与 CI 分支复核', () => {
  async function writeValidXlsx(path: string, title: string): Promise<void> {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet(title)
    ws.addRow(['列1', '列2'])
    ws.addRow([title, 100])
    await wb.xlsx.writeFile(path)
  }

  it('预算双文件先写临时并校验，第二份失败时完整回退且无半套残留', async () => {
    const budgetPath = join(state.root, '预算人员表_202612_核对后.xlsx')
    const diffPath = join(state.root, '核对差异_202612.xlsx')

    await expect(
      commitBudgetDualOutputFiles({
        budgetOutputPath: budgetPath,
        differenceOutputPath: diffPath,
        writeBudget: (tmp) => writeValidXlsx(tmp, '预算人员'),
        writeDifference: async () => { throw new Error('模拟第二份写入失败') }
      })
    ).rejects.toThrow('已回退本次输出')

    expect(existsSync(budgetPath)).toBe(false)
    expect(existsSync(diffPath)).toBe(false)
    expect(readdirSync(state.root)).toEqual([])

    // 正常写入时两份文件均校验落位且无临时文件残留
    await commitBudgetDualOutputFiles({
      budgetOutputPath: budgetPath,
      differenceOutputPath: diffPath,
      writeBudget: (tmp) => writeValidXlsx(tmp, '预算人员'),
      writeDifference: (tmp) => writeValidXlsx(tmp, '核对差异')
    })
    expect(existsSync(budgetPath)).toBe(true)
    expect(existsSync(diffPath)).toBe(true)
    expect(readdirSync(state.root).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('publish-installer-to-tools.mjs 验证新包后再清理同实例旧包，保留另一实例与校验失败时不误删旧包', () => {
    const releaseDir = join(state.root, 'release')
    const toolsDir = join(state.root, 'tools')
    mkdirSync(releaseDir, { recursive: true })
    mkdirSync(toolsDir, { recursive: true })

    const oldInst1Exe = join(toolsDir, '老九工资报账系统安装包-2.7.27.exe')
    const oldInst1Map = join(toolsDir, '老九工资报账系统安装包-2.7.27.exe.blockmap')
    const otherInst2Exe = join(toolsDir, '老九工资报账系统2安装包-2.7.27.exe')
    writeFileSync(oldInst1Exe, 'old-exe-content')
    writeFileSync(oldInst1Map, 'old-map-content')
    writeFileSync(otherInst2Exe, 'inst2-exe-content')

    const scriptPath = resolve('scripts/publish-installer-to-tools.mjs')

    // 场景 1：新安装包为空（校验失败）-> 非零退出，且同实例旧包绝不被删除
    const newInst1Exe = join(releaseDir, '老九工资报账系统安装包-2.7.28.exe')
    writeFileSync(newInst1Exe, '')
    const failedRun = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, LAOJIU_RELEASE_DIR: releaseDir, LAOJIU_TOOLS_DIR: toolsDir, LAOJIU_RELEASE_VERSION: '2.7.28' },
      encoding: 'utf8'
    })
    expect(failedRun.status).not.toBe(0)
    expect(existsSync(oldInst1Exe)).toBe(true)
    expect(existsSync(oldInst1Map)).toBe(true)
    expect(existsSync(otherInst2Exe)).toBe(true)

    // 场景 2：新安装包与 blockmap 完整有效 -> 先校验落位，再仅清理同实例旧包，保留实例 2 安装包
    const newInst1Map = join(releaseDir, '老九工资报账系统安装包-2.7.28.exe.blockmap')
    writeFileSync(newInst1Exe, 'new-valid-installer-binary-payload')
    writeFileSync(newInst1Map, 'new-valid-blockmap-payload')
    const okRun = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, LAOJIU_RELEASE_DIR: releaseDir, LAOJIU_TOOLS_DIR: toolsDir, LAOJIU_RELEASE_VERSION: '2.7.28' },
      encoding: 'utf8'
    })
    expect(okRun.status, okRun.stderr).toBe(0)
    expect(existsSync(join(toolsDir, '老九工资报账系统安装包-2.7.28.exe'))).toBe(true)
    expect(existsSync(join(toolsDir, '老九工资报账系统安装包-2.7.28.exe.blockmap'))).toBe(true)
    expect(existsSync(oldInst1Exe)).toBe(false)
    expect(existsSync(oldInst1Map)).toBe(false)
    // 实例 2 隔离保护
    expect(existsSync(otherInst2Exe)).toBe(true)
  })

  it('CI 配置覆盖 main、codex/** 与 fix/** 推送分支', () => {
    const ci = readFileSync(resolve('..', '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toContain("branches: [main, 'codex/**', 'fix/**']")
  })
})
