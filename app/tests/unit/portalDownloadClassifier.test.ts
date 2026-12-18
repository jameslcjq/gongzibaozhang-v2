import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { classifyPortalDownloadWorkbook } from '../../src/main/services/portalDownloadClassifier'

let tmpDir: string

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'portal-download-classify-'))
})

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

function writeWorkbook(fileName: string, sheets: Array<{ name: string; rows: unknown[][] }>): string {
  const workbook = XLSX.utils.book_new()
  for (const item of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(item.rows), item.name)
  }
  const filePath = join(tmpDir, fileName)
  XLSX.writeFile(workbook, filePath)
  return filePath
}

const salaryHeaders = [
  '单位编码', '单位名称', '工资类别名称', '业务年度', '月份', '姓名', '证件号码',
  '工资批次编码', '岗位工资', '薪级工资', '应发工资'
]

describe('一体化下载工作簿内容分流', () => {
  it('历史工资不看文件名，按工资表头和业务期间留在下载待识别', async () => {
    const year = new Date().getFullYear() - 1
    const filePath = writeWorkbook('人员信息.xlsx', [
      {
        name: '导出数据',
        rows: [
          salaryHeaders,
          ['001', '测试单位', '事业单位在职人员', year, 12, '张三', '320000197001010000', '001', 1000, 800, 2000]
        ]
      }
    ])

    const result = (await classifyPortalDownloadWorkbook(filePath))

    expect(result.kind).toBe('history-salary')
    expect(result.period).toEqual({ year, month: 12 })
  })

  it('预算五张固定业务表不看文件名，按固定 sheet 与人员表头进入预算确认', async () => {
    const sheetNames = [
      '行政在职在编人员信息情况表',
      '事业在职在编人员信息情况表',
      '行政离退休人员信息情况表',
      '事业退休人员信息情况表',
      '其他人员表'
    ]
    const filePath = writeWorkbook('工资明细.xlsx', sheetNames.map((name) => ({
      name,
      rows: [['姓名', '证件号码'], ['张三', '320000197001010000']]
    })))

    expect((await classifyPortalDownloadWorkbook(filePath)).kind).toBe('budget-personnel')
  })

  it('只有工资表头、没有人员数据时留在待确认，不交给导入监听器', async () => {
    const filePath = writeWorkbook('工资.xlsx', [{ name: '导出数据', rows: [salaryHeaders] }])
    const result = (await classifyPortalDownloadWorkbook(filePath))

    expect(result.kind).toBe('unknown')
    expect(result.reason).toContain('没有有效人员数据')
  })
})
