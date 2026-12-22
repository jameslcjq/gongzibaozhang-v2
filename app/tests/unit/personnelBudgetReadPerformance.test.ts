import { mkdtempSync, rmSync, utimesSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
const state=vi.hoisted(()=>({runs:[] as unknown[],periods:[] as unknown[],records:vi.fn(),read:vi.fn()}))
vi.mock('../../src/main/db/connection',()=>({getDatabase:async()=>({}),all:async()=>state.runs}))
vi.mock('../../src/main/services/unitSettings',()=>({readUnitSettings:async()=>({unitImportCode:'TEST',unitFullName:'虚构单位'})}))
vi.mock('../../src/main/services/historySalary',()=>({
  listHistorySalaryPeriods:async()=>state.periods,
  listHistorySalaryRecords:state.records
}))
vi.mock('../../src/main/config/paths',()=>({
  get dataRoot(){throw Error('禁止访问真实库')},
  get importFolder(){throw Error('禁止访问真实导入目录')},
  getUniqueDataOutputPath:()=>{throw Error('禁止真实输出')}
}))
vi.mock('../../src/main/services/readExternalWorkbook',()=>({readExternalWorkbook:state.read}))
import { detectBudgetFilesInImportFolder, loadLocalBudgetBaseline } from '../../src/main/services/personnelBudgetForecast'

let folder:string
beforeEach(()=>{
  folder=mkdtempSync(join(tmpdir(),'budget-detect-synthetic-'))
  state.runs=[];state.periods=[];state.records.mockReset();state.read.mockReset()
  state.read.mockImplementation(async(path:string,options:Record<string,unknown>)=>XLSX.readFile(path,options))
})
afterEach(()=>rmSync(folder,{force:true,recursive:true}))
const plan=['指标说明','指标文号','部门支出经济分类','指标总金额','指标可用余额','指标下达数']
const indicator=['指标说明','指标文号','部门支出经济分类','指标下达数']
const voucher=['凭证编号','部门支出经济分类','支付金额','指标摘要']
function write(path:string,headers:string[][]){
  const book=XLSX.utils.book_new()
  headers.forEach((h,i)=>XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([h]),'Sheet'+i))
  XLSX.writeFile(book,path)
}
describe('经费检测缓存与月结凭证复用',()=>{
  it('不重新解析未变化的 Excel，同一工作表判定优先级不变',async()=>{
    const newest=join(folder,'new.xlsx'),older=join(folder,'old.xlsx')
    write(older,[indicator,voucher]);utimesSync(older,new Date(1000),new Date(1000))
    write(newest,[plan])
    const first=await detectBudgetFilesInImportFolder(folder)
    expect(first).toMatchObject({planEntryFilePath:newest,indicatorFilePath:older,voucherFilePath:older})
    expect(state.read).toHaveBeenCalledTimes(2)
    const second=await detectBudgetFilesInImportFolder(folder)
    expect(second).toEqual(first)
    expect(state.read).toHaveBeenCalledTimes(2)
    // Keep the visible mtime unchanged; actual contents, not only file timestamps, invalidate cache.
    const oldTime=statSync(newest).mtime
    write(newest,[voucher]);utimesSync(newest,oldTime,oldTime)
    const changed=await detectBudgetFilesInImportFolder(folder)
    expect(changed.planEntryFilePath).toBeUndefined()
    expect(changed.voucherFilePath).toBe(newest)
    expect(state.read).toHaveBeenCalledTimes(3)
  })
  it('读取中源文件被替换，不采用旧表头结果',async()=>{
    const file=join(folder,'changing.xlsx');write(file,[plan])
    state.read.mockImplementationOnce(async(path:string,options:Record<string,unknown>)=>{
      const book=XLSX.readFile(path,options)
      write(path,[voucher])
      return book
    })
    const first=await detectBudgetFilesInImportFolder(folder)
    expect(first.planEntryFilePath).toBeUndefined()
    expect(first.voucherFilePath).toBeUndefined()
    expect((await detectBudgetFilesInImportFolder(folder)).voucherFilePath).toBe(file)
    expect(state.read).toHaveBeenCalledTimes(2)
  })
  it('文件解析失败不缓存，下一次能够重试',async()=>{
    const file=join(folder,'test.xlsx');write(file,[indicator])
    state.read.mockRejectedValueOnce(Error('模拟瞬时失败'))
    expect((await detectBudgetFilesInImportFolder(folder)).indicatorFilePath).toBeUndefined()
    expect((await detectBudgetFilesInImportFolder(folder)).indicatorFilePath).toBe(file)
    expect(state.read).toHaveBeenCalledTimes(2)
  })
  it('已月结凭证覆盖月份无需读历史工资，缺失月份仍按原口径计算',async()=>{
    state.runs=[{id:1,year:2026,month:1,report_snapshot:JSON.stringify({sheets:[{name:'凭证',columns:['会计科目编码','借方金额','部门支出经济分类（账务）编码','摘要'],rows:[['7201010101',100,'30101','工资']]}]})}]
    state.periods=[{year:2026,month:1,sealed:true},{year:2026,month:2,sealed:true}]
    state.records.mockResolvedValue([{salaryTypeId:'standard',salaryCategory:'在职',values:{岗位工资:200,薪级工资:50}}])
    const result=await loadLocalBudgetBaseline(2026)
    expect(state.records).toHaveBeenCalledExactlyOnceWith({year:2026,month:2})
    expect(result.monthsCovered).toEqual([1,2])
    expect(result.monthlyDetails.map(m=>m.source)).toEqual(['voucher-run','history-salary'])
    expect(result.ytdBySubject.baseSalary).toBe(350)
  })
})
