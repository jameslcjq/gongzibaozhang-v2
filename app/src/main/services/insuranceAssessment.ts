import { developmentCheckedPath } from '../config/developmentIsolation'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, renameSync, existsSync, unlinkSync } from 'node:fs'
import * as XLSX from 'xlsx'
import type { AssessmentInput, AssessmentPreview, AssessmentToken, AssessmentRow, InsuranceResultAction } from '../../shared/insuranceAssessment'
import { all, getDatabase, run } from '../db/connection'
import { getDataOutputPath, getUniqueDataOutputPath } from '../config/paths'
import { readUnitSettings } from './unitSettings'
import { readMonthlyPayrollSettings } from './monthly-payroll/monthlyPayrollSettings'
import { markPayrollRunsOutdatedForPeriods } from './monthly-payroll/invalidateWorksheetPayrollRuns'
import { buildFullActiveReviewRows, readSocialBaseTargetSnapshot, applyIntegratedPlan, type IntegratedChange } from './annualAdjustmentHelpers'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import { insuranceFields, insuranceKinds, parseAssessmentFiles, assessmentMonth, personalMoney, v7Money, type AssessmentContext } from './insuranceAssessmentRules'
import { readFinalInsuranceResults, parseInsuranceSnapshot } from './insuranceFinalResults'
import { historyUnitKey } from './historySalary'
import { readLastBusinessRestoreAt } from './restoreMarker'
import { createOperationBatch, logRecordSnapshots } from './operationLog'
import { readTemporaryPayrollStoredPeriod, readTemporaryPayrollLedgerRows } from './temporary-payroll/temporaryPayrollLedgerService'

type Snapshot = Awaited<ReturnType<typeof readSocialBaseTargetSnapshot>>
type Draft = { input: AssessmentInput; preview: AssessmentPreview; target: Snapshot; sourceHashes: Map<string,string>; historyHash: string; finalHash: string; contextHash: string; changes: IntegratedChange[]; reviewHash?: string }
const drafts = new Map<string,Draft>()
const hash = (value: unknown) => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
const monthOf = (year: number, month: number) => `${year}-${String(month).padStart(2,'0')}`
const idOf = (values: Record<string,unknown>) => String(values['证件号码'] ?? values['身份证号'] ?? '').trim().toUpperCase()

async function assessmentContext(input: AssessmentInput, target: Snapshot, unit: Awaited<ReturnType<typeof readUnitSettings>>) {
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const period = target.period ? monthOf(target.period.year, target.period.month) : ''
  // These low-level reads do not acquire a nested business lock or create any data.
  const record = unit.hasTemporaryStaff === true && input.mode === 'auto' && period ? await readTemporaryPayrollStoredPeriod(unitKey, period) : undefined
  const temporaryPeople = record ? await readTemporaryPayrollLedgerRows(record.id) : []
  const medicalRate = input.mode === 'auto' ? unit.largeMedicalMonthlyRate : (unit.largeMedicalMonthlyRate ?? 5)
  if (typeof medicalRate !== 'number' || !Number.isFinite(medicalRate) || medicalRate < 0) throw new Error('单位大额医疗月标准缺失或无效')
  const context: AssessmentContext = {
    hasTemporaryStaff: unit.hasTemporaryStaff === true,
    largeMedicalMonthlyRate: medicalRate,
    regularPeople: target.activeRows.map(row => ({ idCard: idOf(row.values), name: String(row.values['姓名'] ?? '').trim() })),
    temporaryPeople
  }
  return { context, fingerprint: hash({ unitKey, hasTemporaryStaff: unit.hasTemporaryStaff, largeMedicalMonthlyRate: unit.largeMedicalMonthlyRate, record, temporaryPeople }) }
}
function validateAssessmentInput(input: AssessmentInput) {
  if (!input || !Array.isArray(input.files) || !Array.isArray(input.historyMonths) || !Array.isArray(input.excludedIds) ||
      !['normal', 'arrears', 'both'].includes(input.action) ||
      (input.mode !== undefined && !['auto', 'manual'].includes(input.mode)) ||
      (input.mode !== 'auto' && !['established', 'employee', 'temporary'].includes(input.employment ?? '')) ||
      (input.employment !== undefined && !['established', 'employee', 'temporary'].includes(input.employment)) ||
      (input.currentYearHistory !== undefined && typeof input.currentYearHistory !== 'boolean') ||
      typeof input.batchCode !== 'string' || typeof input.priorHandlingVerified !== 'boolean' ||
      input.historyMonths.some(month => typeof month !== 'string') || input.excludedIds.some(id => typeof id !== 'string' || !/^(\d{15}|\d{17}[\dX])$/.test(id.trim().toUpperCase()))) throw new Error('核定范围格式无效')
  if (input.files.some(file => !file || typeof file.path !== 'string' || !file.path.trim() ||
      (file.kind !== undefined && !insuranceKinds.includes(file.kind)) || (input.mode !== 'auto' && file.kind === undefined) ||
      (file.medicalMode !== undefined && !['included', 'excluded', 'separate'].includes(file.medicalMode)))) throw new Error('核定文件格式无效')
  if (new Set(input.files.map(file => file.path)).size !== input.files.length) throw new Error('核定文件重复选择')
  if (input.batchSelections !== undefined && (!input.batchSelections || typeof input.batchSelections !== 'object' || Array.isArray(input.batchSelections) || (Object.getPrototypeOf(input.batchSelections) !== Object.prototype && Object.getPrototypeOf(input.batchSelections) !== null) ||
      Object.entries(input.batchSelections).some(([id, batch]) => !/^(\d{15}|\d{17}[\dX])$/.test(id) || typeof batch !== 'string'))) throw new Error('人员扣款批次格式无效')
}

async function historyRows(unitKey: string) {
  const db = await getDatabase()
  const tables = await all(db, "SELECT name FROM sqlite_master WHERE name='history_salary_records'")
  if (!tables.length) return []
  return all<{ id: number; year: number; month: number; id_card: string; name: string; values_json: string; raw_complete: number }>(db,
    'SELECT r.id, p.year, p.month, r.id_card, r.name, r.values_json, p.raw_complete FROM history_salary_records r JOIN history_salary_periods p ON r.period_id=p.id WHERE p.unit_key=? AND COALESCE(r.salary_type_id, \'\') <> \'local-temporary\' ORDER BY r.id', [unitKey])
}
function token(input: AssessmentToken): Draft {
  const draft = drafts.get(input?.previewId)
  if (!draft || draft.preview.version !== input.version) throw new Error('预览已失效，请重新预览并生成核对表')
  return draft
}
function assertSources(draft: Draft) {
  for (const [path, fingerprint] of draft.sourceHashes) if (hash(readFileSync(developmentCheckedPath(path))) !== fingerprint) throw new Error('核定源文件已变化，请重新预览')
  if (draft.preview.reviewPath && hash(readFileSync(developmentCheckedPath(draft.preview.reviewPath))) !== draft.reviewHash) throw new Error('核对表已变化，请重新生成预览')
}
async function assertCurrent(draft: Draft) {
  assertSources(draft)
  const unit = await readUnitSettings()
  if ((await readSocialBaseTargetSnapshot()).fingerprint !== draft.target.fingerprint) throw new Error('工资、批次、单位或封存状态已变化')
  if ((await assessmentContext(draft.input, draft.target, unit)).fingerprint !== draft.contextHash) throw new Error('单位保险配置或临时人员名册已变化，请重新预览')
  if (hash(await historyRows(historyUnitKey(unit.unitImportCode,unit.unitFullName))) !== draft.historyHash) throw new Error('历史依据已变化')
  if (hash((await readFinalInsuranceResults(unit.unitFullName)).rows) !== draft.finalHash) throw new Error('最终补扣或报账结果已变化，请重新核对')
}
export async function previewInsuranceAssessment(input: AssessmentInput): Promise<AssessmentPreview> {
  return withExclusiveBusinessOperation('核定预览', async () => {
    validateAssessmentInput(input)
    if (!input.files.length || input.files.length > 100 || drafts.size >= 100) throw new Error('请选择核定文件；会话最多100个预览')
    const copy = structuredClone(input)
    if (copy.currentYearHistory) copy.action = 'both'
    copy.excludedIds = copy.excludedIds.map(id => id.trim().toUpperCase())
    copy.historyMonths = [...new Set(copy.historyMonths.map(assessmentMonth))].sort()
    const target = await readSocialBaseTargetSnapshot()
    const unit = await readUnitSettings()
    if (unit.hasTemporaryStaff !== true && copy.employment === 'temporary') throw new Error('本单位未启用临时人员，不能核定临时人员保险。')
    const settings = await readMonthlyPayrollSettings()
    const unitKey = historyUnitKey(unit.unitImportCode,unit.unitFullName)
    const historical = await historyRows(unitKey)
    const final = await readFinalInsuranceResults(unit.unitFullName)
    if (final.items.some(item => item.result.unitKey !== unitKey)) throw new Error('同名单位最终补扣来源不一致，请核查单位代码')
    const bytes = new Map(copy.files.map(file => [file.path, readFileSync(developmentCheckedPath(file.path))]))
    const context = await assessmentContext(copy,target,unit)
    const parsed = parseAssessmentFiles(copy,bytes,unit.unitFullName,unit.unitImportCode,context.context)
    const personIssues = new Set(parsed.persons.flatMap(person => person.issues.map(issue => person.name + ' ' + person.month + ': ' + issue)))
    const sharedBlockers = parsed.blockers.filter(issue => !personIssues.has(issue))
    const normalBlockers = [...sharedBlockers], historyBlockers = [...sharedBlockers]
    const blockers = normalBlockers
    const executionMonth = target.period ? monthOf(target.period.year,target.period.month) : ''
    if (!executionMonth || !target.activeRows.length) blockers.push('当前工资期或在职工资为空')
    if (target.sealed) blockers.push('当前工资期已封存')
    if (settings.dataSourceMode !== 'integrated') blockers.push('工资表兼容模式只核对，不自动切换数据库模式')
    if (insuranceFields.some(field => !target.activeFields.includes(field))) blockers.push('当前工资缺四项扣款字段')
    const wantsArrears = copy.action !== 'normal'
    const inYear = (month: string) => Boolean(target.period) && month.startsWith(target.period!.year + '-') && month < executionMonth
    const importedIds = new Set([...parsed.people, ...parsed.persons.filter(person => !person.excluded)].map(person => person.idCard))
    if (copy.currentYearHistory) copy.historyMonths = [...new Set([
      ...historical.filter(row => importedIds.has(row.id_card.trim().toUpperCase())).map(row => monthOf(row.year,row.month)),
      ...parsed.people.map(person => person.month), ...parsed.persons.filter(person => !person.excluded).map(person => person.month)
    ].filter(inYear))].sort()
    for (const person of parsed.persons.filter(person => !person.excluded)) {
      const messages = person.issues.map(issue => person.name + ' ' + person.month + ': ' + issue)
      if (person.month === executionMonth) normalBlockers.push(...messages)
      if (copy.historyMonths.includes(person.month)) historyBlockers.push(...messages)
    }
    if (!executionMonth) historyBlockers.push('当前工资期缺失，不能确定年度历史范围')
    if (wantsArrears && !copy.currentYearHistory && !copy.historyMonths.length) historyBlockers.push('补扣需明确历史月份')
    if (wantsArrears && readLastBusinessRestoreAt()) historyBlockers.push('检测到业务数据库恢复记录，补扣需先核实恢复后的最终结果，计算结果需人工复核')
    if (copy.historyMonths.some(month => month >= executionMonth)) historyBlockers.push('历史补扣月份必须早于执行工资期，当前未发工资不得重复补扣')
    const changes: IntegratedChange[] = [], rows: AssessmentRow[] = []
    const batchChoices: NonNullable<AssessmentPreview['batchChoices']> = []
    const ids = [...importedIds]
    for (const id of ids) {
      const current = target.activeRows.filter(row => idOf(row.values) === id)
      const people = parsed.people.filter(person => person.idCard === id)
      const name = people[0]?.name ?? parsed.persons.find(person => person.idCard === id)!.name
      if ((people.length && people.every(person => (person.employment ?? copy.employment) === 'temporary')) || parsed.persons.some(person => person.idCard === id && person.employment === 'temporary')) {
        if (wantsArrears) {
          const issue = '临时人员历史补扣缺少受支持的历史扣款依据，本次未计算；不能按零额办理'
          historyBlockers.push(name + '：' + issue)
          const diagnosticMonths = [...new Set([...people.map(person => person.month), ...copy.historyMonths])]
          for (const month of diagnosticMonths) {
            const diagnostic = parsed.persons.find(person => person.idCard === id && person.month === month)
            if (diagnostic) diagnostic.issues.push(issue)
            else parsed.persons.push({idCard:id,name,month,employment:'temporary',missingKinds:[],issues:[issue],excluded:false})
          }
        }
        for (const person of people) for (const field of insuranceFields) {
          const value = person.values[field]
          if (value !== undefined) rows.push({idCard:id,name,month:person.month,field,oldValue:0,newValue:value,difference:0,remaining:0,batchCode:'临时人员个人额核对（不代表完整工资）',historical:false})
        }
        continue
      }
      if (!current.length) blockers.push(`${name} 不在当前正式工资中，不能自动判为临时人员或安排正式补发`)
      if (current.some(row => String(row.values['姓名']).trim() !== name)) { const issue = `${name} 证件与当前工资姓名不一致`; normalBlockers.push(issue); historyBlockers.push(issue); continue }
      if (copy.action !== 'arrears' && current.length) {
        const standard = people.find(person => person.month === executionMonth)
        if (!standard) blockers.push(`${name} 缺执行工资期核定标准`)
        else {
          if (current.length > 1) batchChoices.push({idCard:id,name,batches:[...new Set(current.map(row => String(row.values['工资批次编码'] ?? '').trim()))]})
          const batchCode = String(copy.mode === 'auto' ? copy.batchSelections?.[id] ?? '' : copy.batchCode ?? '').trim()
          const candidates = current.length === 1 ? current : batchCode
            ? current.filter(row => String(row.values['工资批次编码'] ?? '').trim() === batchCode)
            : []
          const chosen = candidates.length === 1 ? candidates[0] : undefined
          if (!chosen) blockers.push(`${name} 需选择唯一扣款批次`)
          else for (const field of insuranceFields) {
            const updates: Array<{rowId:number;value:number}> = []
            for (const row of current) {
              let oldValue: number
              try { oldValue = personalMoney(row.values[field]) } catch { blockers.push(`${name} 当前${field}缺失或异常`); continue }
              const newValue = row.id === chosen.id ? standard.values[field]! : 0
              const difference = v7Money(newValue-oldValue)
              rows.push({idCard:id,name,month:executionMonth,field,oldValue,newValue,difference,batchCode:String(row.values['工资批次编码'] ?? ''),historical:false,remaining:difference})
              if (difference) updates.push({rowId:row.id,value:newValue})
            }
            if (updates.length) changes.push({idCard:id,name,fieldName:field,sourceValue:standard.values[field]!,targetValue:0,reason:'正式核定；选定批次扣款，其他批次清零',updates})
          }
        }
      }
      const personMonths = copy.currentYearHistory ? copy.historyMonths.filter(month =>
        historical.some(row => row.id_card.trim().toUpperCase() === id && monthOf(row.year,row.month) === month) ||
        people.some(person => person.month === month) || parsed.persons.some(person => person.idCard === id && person.month === month)) : copy.historyMonths
      if (wantsArrears && copy.currentYearHistory && target.period && target.period.month > 1 && !personMonths.length) historyBlockers.push(name + ' 本年度此前无历史工资或核定月份依据，未计算历史补扣，不能视为零')
      if (wantsArrears) for (const month of personMonths) {
        const standard = people.find(person => person.month === month)
        const old = historical.filter(row => row.id_card.trim().toUpperCase() === id && monthOf(row.year,row.month) === month)
        if (!standard || !old.length || old.some(row => !row.raw_complete || row.name.trim() !== name)) { historyBlockers.push(`${name} ${month} 缺完整历史工资或该月核定标准`); continue }
        for (const field of insuranceFields) {
          try {
            const oldValue = v7Money(old.reduce((sum,row) => sum + personalMoney(JSON.parse(row.values_json)[field]),0))
            const newValue = standard.values[field]!
            const priorDetails = final.items.filter(item => item.result.idCard === id && item.result.status !== 'cancelled').flatMap(item => item.result.details).filter(item => item.month === month && item.field === field)
            if (priorDetails.some(item => item.historyDeducted !== oldValue)) throw new Error('历史已扣与最终补扣依据不同，须核查是否已包含追加扣款')
            const consumed = priorDetails.reduce((sum,item) => sum+item.amount,0)
            const difference = v7Money(newValue-oldValue)
            rows.push({idCard:id,name,month,field,oldValue,newValue,difference,batchCode:'历史所有批次合计',historical:true,remaining:v7Money(difference-consumed)})
          } catch { historyBlockers.push(`${name} ${month} ${field}历史金额缺失或异常`) }
        }
      }
    }
    const previewId = randomUUID()
    const arrearsSummary = ids.map(id => {
      const historicalRows = rows.filter(row => row.idCard === id && row.historical)
      const net = v7Money(historicalRows.reduce((sum,row) => sum + row.remaining,0))
      return {idCard:id,name:(parsed.people.find(person => person.idCard === id) ?? parsed.persons.find(person => person.idCard === id))!.name,net,arrears:Math.max(net,0),refund:Math.max(-net,0)}
    }).filter(item => rows.some(row => row.idCard === item.idCard && row.historical))
    const warnings = ['历史结果须与以前 VBS 或人工已扣款复核；系统无法证明外部处理情况，请勿重复办理','历史补扣仅计算每人净额和汇总，不写历史工资，不生成待执行补扣；后续由经办手动处理','同人逐月正负差额净额核对；应退单独显示，不跨人抵销','临时人员只核对个人金额，不写正式工资']
    if (normalBlockers.length || historyBlockers.length) warnings.push('存在待核查项目，金额仅为已识别部分参考，不可作为完整办理依据')
    if (final.items.some(item => item.result.status === 'scheduled')) warnings.push('已有待执行补扣安排保留，仍会进入原补发文件负支出一；请核对后按原保护流程取消，勿与本次手动处理重复')
    const preview: AssessmentPreview = {writeRows:buildFullActiveReviewRows(target,changes),previewId,version:1,unitName:unit.unitFullName,executionMonth,rows,files:parsed.files,persons:parsed.persons,missingKinds:parsed.missingKinds,batchChoices,arrearsSummary,normalBlockers:[...new Set(normalBlockers)],historyBlockers:[...new Set(historyBlockers)],historyMonths:copy.historyMonths,blockers:[...new Set([...normalBlockers,...historyBlockers])],warnings,canApply:false,applied:false}
    const draft: Draft = {input:copy,preview,target,sourceHashes:new Map([...bytes].map(([path,data])=>[path,hash(data)])),historyHash:hash(historical),finalHash:hash(final.rows),contextHash:context.fingerprint,changes}
    await assertCurrent(draft)
    drafts.set(previewId,draft)
    return structuredClone(preview)
  })
}
export async function exportInsuranceAssessment(input: AssessmentToken): Promise<AssessmentPreview> {
  return withExclusiveBusinessOperation('导出核定',async()=>{
    const draft=token(input)
    if(draft.preview.applied) return structuredClone(draft.preview)
    await assertCurrent(draft)
    draft.preview.canApply=false; draft.preview.reviewPath=undefined; draft.reviewHash=undefined
    mkdirSync(getDataOutputPath(),{recursive:true})
    const path=getUniqueDataOutputPath('五险核定_'+draft.preview.previewId+'.xlsx')
    const temp=path+'.tmp.xlsx'
    const book=XLSX.utils.book_new()
    const rows=draft.preview.rows
    const summary = draft.preview.arrearsSummary ?? []
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['调整编号',draft.preview.previewId],['预览版本',draft.preview.version],['单位',draft.preview.unitName],['执行期',draft.preview.executionMonth],['状态',(draft.preview.historyBlockers ?? draft.preview.blockers).length?'待核查：历史补扣未完整计算，金额仅为部分参考，缺失人员不计为零':'尚未写入工资数据库；历史补扣仅计算'],['规则','V7 Double/Int两位；医疗依据来源证据及单位配置'],[(draft.preview.historyBlockers ?? draft.preview.blockers).length?'已识别补扣参考（非完整合计）':'补扣总额',v7Money(summary.reduce((sum,row)=>sum+row.arrears,0))],[(draft.preview.historyBlockers ?? draft.preview.blockers).length?'已识别应退参考（非完整合计）':'应退总额',v7Money(summary.reduce((sum,row)=>sum+row.refund,0))],['办理方式','由经办手动处理，不新增补发安排']]),'说明')
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([...((draft.preview.historyBlockers ?? draft.preview.blockers).length?[['警示','历史补扣未完整计算；以下仅为已识别部分参考，不可作为完整办理依据；缺失人员不计为零']]:[]),['姓名','证件号码','个人净额','补扣总额','应退总额'],...summary.map(row=>[row.name,row.idCard,row.net,row.arrears,row.refund]),[(draft.preview.historyBlockers ?? draft.preview.blockers).length?'已识别部分参考（非完整合计）':'合计','','',v7Money(summary.reduce((sum,row)=>sum+row.arrears,0)),v7Money(summary.reduce((sum,row)=>sum+row.refund,0))]]),'每人补扣汇总')
    if(draft.preview.files?.length) XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['文件','识别险种','待核查'],...draft.preview.files.map(file=>[file.path,file.kinds.join('、'),file.issues.join('；')])]),'文件识别')
    if(draft.preview.persons?.length) XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['姓名','证件号码','月份','身份','缺少险种','待核查','显式排除'],...draft.preview.persons.map(person=>[person.name,person.idCard,person.month,person.employment,person.missingKinds.join('、'),person.issues.join('；'),person.excluded?'是':'否'])]),'人员核查')
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['姓名','证件号码','月份','险种','原已扣','核定','差额','已安排后剩余','批次','历史'],...rows.map(r=>[r.name,r.idCard,r.month,r.field,r.oldValue,r.newValue,r.difference,r.remaining,r.batchCode,r.historical?'是':'否'])]),'逐项核对')
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['异常与限制'],...draft.preview.blockers.map(s=>[s]),...draft.preview.warnings.map(s=>[s]),['排除人员'],...draft.input.excludedIds.map(s=>[s])]),'待核查')
    if(draft.input.employment==='temporary') XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['临时人员','证件号码','月份','险种','个人核定额'],...rows.map(r=>[r.name,r.idCard,r.month,r.field,r.newValue])]),'临时人员单独核对')
    try { XLSX.writeFile(book,temp); if(!XLSX.read(readFileSync(developmentCheckedPath(temp)),{type:'buffer'}).SheetNames.length) throw new Error('核对文件校验失败'); if(existsSync(path))throw new Error('目标文件已存在'); renameSync(temp,path) } finally {if(existsSync(temp))unlinkSync(temp)}
    await assertCurrent(draft)
    draft.preview.reviewPath=path; draft.reviewHash=hash(readFileSync(developmentCheckedPath(path)))
    draft.preview.canApply=draft.input.action!=='arrears' && !(draft.input.currentYearHistory ? draft.preview.normalBlockers ?? draft.preview.blockers : draft.preview.blockers).length && Boolean(draft.changes.length)
    return structuredClone(draft.preview)
  })
}
export async function applyInsuranceAssessment(input: AssessmentToken): Promise<AssessmentPreview> {
  return withExclusiveBusinessOperation('确认核定',async()=>{
    const draft=token(input)
    if(draft.preview.applied)return structuredClone(draft.preview)
    if(draft.input.action==='arrears') throw new Error('历史补扣仅计算和导出，不允许写入或安排扣款')
    if(!draft.preview.canApply||!draft.reviewHash)throw new Error('请先生成核对表并解决阻断异常；无差异无需写入')
    await assertCurrent(draft)
    const db=await getDatabase()
    await applyIntegratedPlan({changes:draft.changes,manual:[],missing:[],existingRowCount:draft.target.activeRows.length},()=>assertCurrent(draft),()=>assertSources(draft),async()=>{
      const unit=await readUnitSettings()
      const batchId=await createOperationBatch(db,{kind:'insurance-assessment.apply',targetType:'payroll',targetName:draft.preview.executionMonth,reason:'确认正常工资四项核定；历史补扣仅计算',meta:{unitKey:historyUnitKey(unit.unitImportCode,unit.unitFullName),normalIds:[...new Set(draft.changes.map(change=>change.idCard))]}})
      await logRecordSnapshots(db,{batchId,tableName:'在职工资',action:'update',rows:draft.target.activeRows.filter(row=>draft.changes.some(change=>change.updates.some(update=>update.rowId===row.id))).map(row=>({id:row.id,...row.values}))})
      if(draft.target.period)await run(db,'UPDATE monthly_payroll_runs SET is_outdated=1, outdated_reason=?, payroll_backpay_path=NULL WHERE year=? AND month=? AND archived_at IS NULL',['正常工资四项核定已确认，请重生成本期报表',draft.target.period.year,draft.target.period.month])
    })
    draft.preview.applied=true;draft.preview.canApply=false;draft.preview.message='正常工资四项已保存，请重新生成本期报表；历史补扣仅计算，未安排扣款，请按核对表手动处理。'
    return structuredClone(draft.preview)
  })
}
export async function listInsuranceFinalResults(){const unit=await readUnitSettings();return (await readFinalInsuranceResults(unit.unitFullName)).items.map(item=>item.result)}
export async function changeInsuranceFinalResult(input: InsuranceResultAction){
  return withExclusiveBusinessOperation('更新补扣执行状态',async()=>{
    if(!input?.evidence?.trim()||!['execute','cancel'].includes(input.action))throw new Error('需提供实际执行或取消依据')
    const unit=await readUnitSettings();const db=await getDatabase()
    await run(db,'BEGIN IMMEDIATE')
    try{
      const final=await readFinalInsuranceResults(unit.unitFullName);const owner=final.items.find(item=>item.result.key===input.key)
      if(!owner)throw new Error('最终补扣结果不存在')
      if(owner.result.status===(input.action==='execute'?'executed':'cancelled')){await run(db,'COMMIT');return owner.result}
      const target=await readSocialBaseTargetSnapshot()
      if(owner.archived||target.sealed||!target.period||owner.result.executionMonth!==monthOf(target.period.year,target.period.month))throw new Error('执行期已变更或封存，需专门核实，不可普通修改')
      if(owner.result.status!=='scheduled')throw new Error('已执行或已取消结果不能普通重来')
      const [year,month]=owner.result.executionMonth.split('-').map(Number)
      const pushes=await all(db,"SELECT id FROM monthly_payroll_backpay_push_ledger WHERE year=? AND month=? AND outcome IN ('success','unknown')",[year,month])
      if(input.action==='cancel'&&pushes.length)throw new Error('本期存在已上传或结果不明补发，不能普通取消')
      const row=final.rows.find(row=>row.id===owner.runId)!
      const snapshot=parseInsuranceSnapshot(row.report_snapshot)!
      const item=snapshot.insuranceFinalResults!.find(item=>item.key===input.key)!
      item.status=input.action==='execute'?'executed':'cancelled';item.evidence=input.evidence.trim()
      if(input.action==='execute')item.executedAt=new Date().toISOString();else item.cancelledAt=new Date().toISOString()
      const batchId=await createOperationBatch(db,{kind:'insurance-assessment.'+input.action,targetType:'monthly-payroll-run',targetName:String(owner.runId),reason:input.evidence.trim()})
      await logRecordSnapshots(db,{batchId,tableName:'monthly_payroll_runs',action:'update',rows:[row]})
      await run(db,'UPDATE monthly_payroll_runs SET report_snapshot=? WHERE id=?',[JSON.stringify(snapshot),owner.runId])
      await markPayrollRunsOutdatedForPeriods(db,[{year,month}],{reason:'五险核定补扣状态已变更，请重新生成报表'})
      await run(db,'UPDATE monthly_payroll_runs SET payroll_backpay_path=NULL WHERE year=? AND month=? AND archived_at IS NULL',[year,month])
      await run(db,'COMMIT');return item
    }catch(error){await run(db,'ROLLBACK');throw error}
  })
}
