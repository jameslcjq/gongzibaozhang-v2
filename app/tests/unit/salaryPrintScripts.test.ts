import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SALARY_PAPER_NAME,
  buildPrintSalaryScript,
  buildSalaryPageSummaryScript,
  type SalaryScriptInput
} from '../../src/main/services/monthly-payroll/salaryPrintScripts'

/**
 * 工资表打印脚本的两条铁律。
 *
 * 一、**打印与页数统计的版式必须逐字一致**。统计出来的页数会写进报销凭证的附件数，
 *     两边版式差一点，报出去的页数就是错的。以前这两段是各抄一份的，2.5.14 加 130mm、
 *     2.5.17 改下边距反算，两次都要改两处——改漏一处不报错，只是页数悄悄错掉。
 *
 * 二、**纸型规则：打印机有「发票」自定义纸型就用它，没有就退回 A4**。这是业务要的
 *     （本单位常见 210x130mm 的窄纸），不是遗留缺陷——曾按"遗留缺陷"改成固定 A4，
 *     业务确认后回退。"退回 A4"靠 $PaperId/$PaperHeightMm 的初值实现，别把初值挪走。
 */

const baseInput: SalaryScriptInput = {
  salaryWorkbookPath: 'D:/x/工资表.xlsx',
  printerName: 'JM153',
  salarySheetNames: ['公办在职', '遗补', '遗属补助']
}

/** 取出脚本里的版式设置段（PageSetup 到重复标题行为止）。 */
function pageSetupBlock(script: string): string {
  const start = script.indexOf('$pageSetup = $ws.PageSetup')
  const end = script.indexOf('PrintTitleRows', start)
  expect(start, '脚本里应当有 PageSetup 段').toBeGreaterThan(-1)
  expect(end, '脚本里应当设置重复标题行').toBeGreaterThan(start)
  return script.slice(start, script.indexOf('\n', end))
}

describe('工资表打印脚本', () => {
  const printScript = buildPrintSalaryScript({ ...baseInput, taxByIdCard: {} })
  const countScript = buildSalaryPageSummaryScript(baseInput)

  it('★打印与页数统计的版式段逐字一致，否则报出去的附件页数会和实际打印对不上', () => {
    expect(pageSetupBlock(countScript)).toBe(pageSetupBlock(printScript))
  })

  it('★默认按「发票」自定义纸型找，且两个脚本用同一个默认值', () => {
    for (const script of [printScript, countScript]) {
      expect(script).toContain(`$PaperName = '${DEFAULT_SALARY_PAPER_NAME}'`)
      expect(script).toContain('$p.PaperName -match $PaperName')
      // RawKind >= 256 才是用户自定义纸型，系统内置纸型不参与匹配
      expect(script).toContain('$p.RawKind -ge 256')
    }
  })

  it('★打印机没有该自定义纸型时退回 A4——靠的是这两个初值，不能挪走', () => {
    for (const script of [printScript, countScript]) {
      const paperId = script.indexOf('$PaperId = 9')
      const lookup = script.indexOf('$p.PaperName -match $PaperName')
      expect(paperId, '应有 A4 初值').toBeGreaterThan(-1)
      expect(script).toContain('$PaperHeightMm = 297.0')
      // 初值必须在查找之前，否则查不到时就没有兜底值了
      expect(paperId).toBeLessThan(lookup)
    }
  })

  it('可以显式指定别的纸型名', () => {
    const script = buildSalaryPageSummaryScript({ ...baseInput, paperName: '工资专用纸' })
    expect(script).toContain("$PaperName = '工资专用纸'")
    expect(script).not.toContain(`$PaperName = '${DEFAULT_SALARY_PAPER_NAME}'`)
  })

  it('两个脚本都保留 130mm 内容高度与逐页重复表头', () => {
    for (const script of [printScript, countScript]) {
      expect(script).toContain('$SalaryPageContentMm = 130.0')
      expect(script).toContain("$pageSetup.PrintTitleRows = '$1:$4'")
      // 下边距按实际纸高反算，且算出不为正就不设（矮纸上会算出负值）
      expect(script).toContain('$bottomMm = $PaperHeightMm - $topMm - $SalaryPageContentMm')
      expect(script).toContain('if ($bottomMm -gt 0)')
    }
  })

  it('打印脚本切打印机、统计脚本也切——统计用错打印机页数就是错的', () => {
    for (const script of [printScript, countScript]) {
      expect(script).toContain('Select-ExcelDefaultPrinter $PrinterName')
      expect(script).toContain('Restore-ExcelDefaultPrinter $DefaultPrinterToRestore')
    }
  })

  it('路径与打印机名做了 PowerShell 转义，单引号不会截断脚本', () => {
    const script = buildSalaryPageSummaryScript({
      ...baseInput,
      salaryWorkbookPath: "D:/o'brien/工资表.xlsx"
    })
    expect(script).toContain("$Path = 'D:/o''brien/工资表.xlsx'")
  })
})
