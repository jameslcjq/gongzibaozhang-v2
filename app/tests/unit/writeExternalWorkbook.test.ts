import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { link } from 'node:fs/promises'
import * as XLSX from 'xlsx'
import { writeExternalWorkbook } from '../../src/main/services/writeExternalWorkbook'
import { writeAoaWorkbook } from '../../src/main/services/excelIo'

let root: string
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, link: vi.fn(fs.link) }
})
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'payroll-export-worker-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('Excel 后台导出', () => {
  it.runIf(process.platform === 'win32')('无硬链接支持时独占移动，保留已有文件和特殊字符', async () => {
    const file = join(root, "测试 &'[1]$.xlsx")
    const old = join(root, 'existing.xlsx')
    writeFileSync(old, 'old')
    const unsupported = Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    vi.mocked(link).mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported)
    let calls = 0
    const result = await writeExternalWorkbook(() => ++calls === 1 ? old : file, [{ name: '合成', rows: [[123.45]] }])
    expect(result).toBe(file)
    expect(readFileSync(old, 'utf8')).toBe('old')
    expect(XLSX.readFile(file).Sheets.合成.A1.v).toBe(123.45)
    expect(readdirSync(root).sort()).toEqual([old, file].map(v => v.slice(root.length + 1)).sort())
  })
  it('保留合并单元格、数值精度、中文列宽及多 sheet', async () => {
    const path = join(root, 'export.xlsx')
    await writeExternalWorkbook(path, [
      {name: '在职工资', rows: [['合成标题'], ['序号','金额'], [1, 1234.56]], merges: ['A1:B1'], columnWidths: [8, 14]},
      {name: '退休工资', rows: [['姓名','金额'], ['模拟人员', 0]]}
    ])
    const wb = XLSX.readFile(path, { cellStyles: true })
    expect(wb.SheetNames).toEqual(['在职工资','退休工资'])
    expect(XLSX.utils.encode_range(wb.Sheets.在职工资['!merges']![0])).toBe('A1:B1')
    expect(wb.Sheets.在职工资.B3.v).toBe(1234.56)
    expect(wb.Sheets.在职工资['!cols']?.[1].wch).toBe(14)
    expect(wb.Sheets.退休工资.B2.v).toBe(0)
    expect(readdirSync(root)).toEqual(['export.xlsx'])
  })
  it('取消在途和排队任务后其他导出仍成功', async () => {
    const jobs = Array.from({length: 4}, () => new AbortController())
    const results = Promise.allSettled(jobs.map((controller, i) => writeExternalWorkbook(
      join(root, i + '.xlsx'), [{ name: '测试', rows: [[i]] }], controller.signal)))
    jobs[2].abort()
    jobs[0].abort()
    expect((await results).map(item => item.status)).toEqual(['rejected','fulfilled','rejected','fulfilled'])
    expect(readdirSync(root).sort()).toEqual(['1.xlsx', '3.xlsx'])
    expect(XLSX.readFile(join(root, '3.xlsx')).Sheets.测试.A1.v).toBe(3)
  })
  it('并行导出不覆盖已有文件；已有名固定路径报错，不遗留临时文件', async () => {
    const first = join(root, 'same.xlsx')
    writeFileSync(first, 'existing')
    const chosen = () => {
      const names = readdirSync(root)
      let n = 1
      while (names.includes('same(' + n + ').xlsx')) n++
      return join(root, 'same(' + n + ').xlsx')
    }
    const results = await Promise.all([
      writeAoaWorkbook(chosen, '工作表', [['甲', 1.23]]),
      writeAoaWorkbook(chosen, '工作表', [['乙', 2.34]])
    ])
    expect(new Set(results).size).toBe(2)
    expect(readFileSync(first, 'utf8')).toBe('existing')
    await expect(writeAoaWorkbook(first, '工作表', [['not overwritten']])).rejects.toThrow()
    expect(readFileSync(first, 'utf8')).toBe('existing')
    expect(readdirSync(root).sort()).toEqual(['same(1).xlsx', 'same(2).xlsx', 'same.xlsx'])
  })
})
