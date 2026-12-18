import { readFileSync } from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ── #18 portalDownloadClassifier ──────────────────────────────────────────
const cycleState = vi.hoisted(() => ({
  period: { year: 2026, month: 10 } as { year: number; month: number } | null,
  error: null as Error | null
}))

vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => {
    if (cycleState.error) throw cycleState.error
    if (!cycleState.period) throw new Error('三张工资表里没有数据，无法判断当前月份。')
    return cycleState.period
  }
}))

import { classifyPortalDownloadWorkbook } from '../../src/main/services/portalDownloadClassifier'

let tempDir = ''

function writeSalaryWorkbook(filePath: string, year: number, month: number): void {
  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['单位编码', '单位名称', '工资类别名称', '工资批次编码', '业务年度', '月份', '姓名', '证件号码', '实发合计'],
    ['512001', '测试小学', '002事业', '001', year, month, '测试甲', '320101199001010011', 4200]
  ])
  XLSX.utils.book_append_sheet(wb, sheet, '在职工资')
  XLSX.writeFile(wb, filePath)
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'batch4-invoice-portal-'))
  cycleState.period = { year: 2026, month: 10 }
  cycleState.error = null
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('R-AUDIT-20261126-18 跨自然月下载工资表按本地在办期间分流', () => {
  it('11 月初仍办 10 月未月结工资时，10 月工资表识别为当期工资而非历史工资', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-03T09:00:00+08:00'))
      cycleState.period = { year: 2026, month: 10 }
      const fileOct = join(tempDir, 'salary-2026-10.xlsx')
      const fileSep = join(tempDir, 'salary-2026-09.xlsx')
      writeSalaryWorkbook(fileOct, 2026, 10)
      writeSalaryWorkbook(fileSep, 2026, 9)

      const resOct = await classifyPortalDownloadWorkbook(fileOct)
      const resSep = await classifyPortalDownloadWorkbook(fileSep)
      expect(resOct.kind).toBe('salary-current')
      expect(resSep.kind).toBe('history-salary')
    } finally {
      vi.useRealTimers()
    }
  })

  it('跨年 1 月仍在办上年 12 月工资时，12 月工资表识别为当期工资', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2027-01-04T09:00:00+08:00'))
      cycleState.period = { year: 2026, month: 12 }
      const fileDec = join(tempDir, 'salary-2026-12.xlsx')
      writeSalaryWorkbook(fileDec, 2026, 12)

      const resDec = await classifyPortalDownloadWorkbook(fileDec)
      expect(resDec.kind).toBe('salary-current')
    } finally {
      vi.useRealTimers()
    }
  })

  it('本地三张工资表期间冲突时，识别为 unknown 交人工核实，不擅自释放自动导入', async () => {
    cycleState.error = new Error('三张工资表里同时存在多个月份（2026年10月、2026年11月），状态异常')
    const fileOct = join(tempDir, 'salary-conflict.xlsx')
    writeSalaryWorkbook(fileOct, 2026, 10)

    const res = await classifyPortalDownloadWorkbook(fileOct)
    expect(res.kind).toBe('unknown')
    expect(res.reason).toContain('冲突')
  })
})

describe('R-AUDIT-20261126-17 门户最新配置刷新与冷启动单独自动送审', () => {
  it('门户冷启动 onMounted 支持仅自动送审、失效旧配置缓存', () => {
    const portalSrc = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/IntegratedPortalPage.vue'), 'utf8')
    expect(portalSrc).toMatch(/pendingPushQueue\.value\.length\s*>\s*0\s*\|\|\s*pendingPushAutomation\.value\?\.mode\s*===\s*'full-auto'/)
    expect(portalSrc).toContain('invalidatePortalAutomationPayloads')
  })
})
