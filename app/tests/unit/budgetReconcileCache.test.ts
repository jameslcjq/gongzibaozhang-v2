import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
const state=vi.hoisted(()=>({folder:'', db:{}, unit:'虚构单位', records:[] as any[], reads:0, calculations:0, outputSeq:0, history:vi.fn(), onRead:undefined as ((path:string)=>void)|undefined}))
vi.mock('../../src/main/db/connection',()=>({getDatabase:async()=>state.db,all:async()=>[]}))
vi.mock('../../src/main/services/unitSettings',()=>({readUnitSettings:async()=>({unitFullName:state.unit,unitImportCode:'TEST'})}))
vi.mock('../../src/main/config/paths',()=>({
  get dataRoot(){return state.folder},
  getUniqueDataOutputPath:(name:string)=>join(state.folder,(++state.outputSeq)+'-'+name)
}))
vi.mock('../../src/main/services/historySalary',()=>({
  listHistorySalaryPeriods:async()=>[],
  listHistorySalaryRecords:state.history
}))
vi.mock('../../src/main/services/readExternalWorkbook',()=>({
  readExternalWorkbook:async(path:string,options:XLSX.ParsingOptions)=>{state.reads++; const wb=XLSX.readFile(path,options);state.onRead?.(path);return wb}
}))
vi.mock('../../src/shared/budgetPersonnelEngine',async importOriginal=>{
  const actual=await importOriginal<typeof import('../../src/shared/budgetPersonnelEngine')>()
  return {...actual,runBudgetPersonnelReconcile:(input:Parameters<typeof actual.runBudgetPersonnelReconcile>[0])=>{
    state.calculations++;return actual.runBudgetPersonnelReconcile(input)
  }}
})
import { previewBudgetPersonnelReconcile, exportBudgetPersonnelReconcile } from '../../src/main/services/budgetPersonnelService'
import type { BudgetPersonnelRunInput } from '../../src/shared/budgetPersonnelTypes'

let input:BudgetPersonnelRunInput
const name='虚构人士', id='999999199001019999'
function writeBudget(path:string, initial=0){
  const rows=[
    ['单位：元'],
    ['序号','人员序号','变动类型','单位代码','单位名称','姓名','证件类型','证件号码','性别','出生日期','人员状态','财政生效年月','基本工资','','津贴补贴','','','绩效工资','','实际执行工资','是否财政供养人员','是否参加养老保险'],
    ['','','','','','','','','','','','','岗位工资','薪级工资','教龄津贴','交通费','其他津贴补贴','基础性绩效工资','奖励性绩效工资','','',''],
    [1,'0001','信息调整','TEST','虚构单位',name,'身份证',id,'男','19900101','在岗','202601',initial,0,0,0,0,0,0,0,'','']
  ]
  const ws=XLSX.utils.aoa_to_sheet(rows);ws['!merges']=[
    {s:{r:1,c:12},e:{r:1,c:13}},{s:{r:1,c:14},e:{r:1,c:16}},{s:{r:1,c:17},e:{r:1,c:18}}
  ]
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,ws,'事业在职在编人员信息情况表');XLSX.writeFile(book,path)
}
function salary(pay:number){return [{idCard:id,name,salaryTypeId:'standard',salaryCategory:'在职',values:{岗位工资:pay,薪级工资:1000,岗位津贴:100,生活补贴:100}}]}
beforeEach(()=>{
  state.folder=mkdtempSync(join(tmpdir(),'budget-cache-synthetic-'))
  state.db={};state.unit='虚构单位';state.reads=0;state.calculations=0;state.outputSeq=0;state.onRead=undefined
  state.history.mockReset();state.history.mockResolvedValue(salary(2000))
  const budget=join(state.folder,'template.xlsx'),personnel=join(state.folder,'personnel.xlsx')
  writeBudget(budget)
  const book=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['姓名','证件号码','对应费款所属期','金额'],['虚构退休','999999195001019999','202612',100]]),'人员明细')
  XLSX.writeFile(book,personnel)
  input={budgetFilePath:budget,personnelFilePath:personnel,salarySourceMode:'history',salaryPeriod:'202612',fiscalEffectiveMonth:'202701'}
})
afterEach(()=>rmSync(state.folder,{recursive:true,force:true}))

describe('预算预览与导出严格复用',()=>{
  it('相同来源和经校验工资快照的预览、导出共用一次计算，仍复核工资来源',async()=>{
    const preview=await previewBudgetPersonnelReconcile(input)
    expect(state.reads).toBe(2);expect(state.calculations).toBe(1)
    const exported=await exportBudgetPersonnelReconcile(input)
    expect(exported.summary).toEqual(preview.summary)
    expect(exported.differences).toEqual(preview.differences)
    expect(state.reads).toBe(2);expect(state.calculations).toBe(1)
    expect(state.history).toHaveBeenCalledTimes(2)
    const actual=XLSX.readFile(exported.budgetOutputPath)
    expect(actual.Sheets[actual.SheetNames[0]].M4.v).toBe('2,000.00')
  })
  it('解析过程中来源文件变化不接受结果，下一次正常读取',async()=>{
    state.onRead=path=>{
      if(path===input.budgetFilePath){state.onRead=undefined;writeBudget(path,777)}
    }
    await expect(previewBudgetPersonnelReconcile(input)).rejects.toThrow('来源文件已变化')
    await previewBudgetPersonnelReconcile(input)
    expect(state.calculations).toBe(2)
    expect(state.reads).toBe(4)
  })
  it('工资行变化强制重新计算，文件变化强制重新解析，切单位隔离缓存',async()=>{
    await previewBudgetPersonnelReconcile(input)
    state.history.mockResolvedValue(salary(2500))
    const changed=await exportBudgetPersonnelReconcile(input)
    const actual=XLSX.readFile(changed.budgetOutputPath)
    expect(actual.Sheets[actual.SheetNames[0]].M4.v).toBe('2,500.00')
    expect(state.calculations).toBe(2);expect(state.reads).toBe(2)
    writeBudget(input.budgetFilePath,20)
    await previewBudgetPersonnelReconcile(input)
    expect(state.reads).toBe(4);expect(state.calculations).toBe(3)
    await previewBudgetPersonnelReconcile({...input,roundRentSubsidyUpToYuan:false})
    expect(state.calculations).toBe(4);expect(state.reads).toBe(4)
    state.unit='另一虚构单位'
    await previewBudgetPersonnelReconcile({...input,roundRentSubsidyUpToYuan:false})
    expect(state.calculations).toBe(5);expect(state.reads).toBe(6)
  })
})
