import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readExternalWorkbook } from '../../src/main/services/readExternalWorkbook'

describe('SheetJS 升级后的业务文件兼容性', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'sheetjs-compat-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it.each(['xlsx', 'xls'] as const)('%s 保留中文、证件文本、金额和工资期间', async (bookType) => {
    const rows = [
      ['姓名', '证件号码', '工资卡卡号', '金额', '业务年度', '业务月份'],
      ['张三', '320101199001010011', '0012345678901234567', 1234.56, 2026, 9],
      ['李四', '32010119900101002X', '0012345678901234568', -12.34, 2026, 9],
    ]
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '工资明细')
    const file = join(root, bookType === 'xlsx' ? '工资.xlsx' : '工资.xls')
    XLSX.writeFile(book, file, { bookType, codepage: 936 })
    const parsed = (await readExternalWorkbook(file))
    expect(parsed.SheetNames).toEqual(['工资明细'])
    expect(XLSX.utils.sheet_to_json(parsed.Sheets['工资明细'], { header: 1 })).toEqual(rows)
  })

  it('GBK 编码的旧式 CSV 仍正确读取中文', async () => {
    const file = join(root, '旧式编码.csv')
    // 姓名,金额\r\n张三,1234.56\r\n；固定 GBK 字节避免写入端与读取端同时出错却互相抵消。
    writeFileSync(file, Buffer.from('d0d5c3fb2cbdf0b6ee0d0ad5c5c8fd2c313233342e35360d0a', 'hex'))
    const book = (await readExternalWorkbook(file))
    expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 }))
      .toEqual([['姓名', '金额'], ['张三', 1234.56]])
  })

  it.each([
    ['UTF-8 CSV', '姓名,金额\r\n张三,1234.56\r\n'],
    ['UTF-8 BOM CSV', '\ufeff姓名,金额\r\n张三,1234.56\r\n']
  ])('%s 不会被 GBK 回退破坏', async (_label, content) => {
    const file = join(root, `${_label}.csv`)
    writeFileSync(file, Buffer.from(content, 'utf8'))
    const book = (await readExternalWorkbook(file))
    expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 }))
      .toEqual([['姓名', '金额'], ['张三', 1234.56]])
  })

  it.each([
    ['事业在职在编人员信息情况表.xls', '事业在职在编人员信息情况表', '证件号码*'],
    ['事业退休人员信息情况表.xls', '事业退休人员信息情况表', '证件号码*'],
    ['其他人员表.xls', '其他人员表', '证件号码'],
    ['正常工资薪金所得.xls', '正常工资薪金收入', '*证件号码'],
    ['grjcjsList.xls', 'Sheet 1', '证件号码'],
    ['参保职工列表模板.xlsx', '缴费工资申报数据', '单位社保费缴费工资年度申报'],
  ])('内置模板 %s 可读取中文表名与表头', async (file, sheet, header) => {
    const book = (await readExternalWorkbook(resolve('public/templates', file)))
    expect(book.SheetNames).toContain(sheet)
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[sheet], { header: 1 })
    expect(rows.flat()).toContain(header)
  })
})
