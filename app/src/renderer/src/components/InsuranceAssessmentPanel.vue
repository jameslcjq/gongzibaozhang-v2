<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { AssessmentInput, AssessmentPreview, InsuranceFinalResult, InsuranceKind } from '@shared/insuranceAssessment'

const kindLabels: Record<InsuranceKind,string> = {'pension-established':'机关事业养老','pension-employee':'职工基本养老',annuity:'职业年金',medical:'基本医疗',unemployment:'失业','major-medical':'大额医疗（来源单列）'}
const employmentLabels: Record<string,string> = {established:'在编',employee:'正式工资人员',temporary:'临时人员（只核对）',unresolved:'待核查'}
const form=ref<AssessmentInput & {batchSelections:Record<string,string>}>({mode:'auto',files:[],batchCode:'',batchSelections:{},excludedIds:[],action:'both',currentYearHistory:true,historyMonths:[],priorHandlingVerified:false})
const busy=ref(false), confirmed=ref(false), showExclusions=ref(false)
const preview=ref<AssessmentPreview|null>(null), results=ref<InsuranceFinalResult[]>([])
const candidatePeople=ref<Array<{idCard:string;name:string}>>([])
const batchChoices=ref<NonNullable<AssessmentPreview['batchChoices']>>([])
let generation=0
watch(form,()=>{generation++;preview.value=null;confirmed.value=false},{deep:true})
onBeforeUnmount(()=>{generation++})
const kindList=(kinds:InsuranceKind[])=>kinds.map(kind=>kindLabels[kind]).join('、')||'未识别'
const total=(field:'arrears'|'refund')=>((preview.value?.arrearsSummary??[]).reduce((sum,row)=>sum+Math.round(row[field]*100),0)/100).toFixed(2)

async function choose(){
  busy.value=true
  try{
    const files=await window.salaryApi.chooseAnnualAdjustmentFiles({title:'选择五险逐月核定文件（可多选，按内容识别）',multi:true})
    if(files){
      form.value.files=[...new Map([...form.value.files,...files.map(file=>({path:file.filePath}))].map(file=>[file.path,file])).values()]
      candidatePeople.value=[];batchChoices.value=[]
    }
  }catch(error){ElMessage.error(String(error))}finally{busy.value=false}
}
async function calculate(){
  busy.value=true;confirmed.value=false
  const request=generation
  try{
    const value=await window.salaryApi.previewInsuranceAssessment(structuredClone(JSON.parse(JSON.stringify(form.value))))
    if(request===generation){
      preview.value=value
      candidatePeople.value=[...new Map((value.persons??[]).map(person=>[person.idCard,{idCard:person.idCard,name:person.name}])).values()]
      batchChoices.value=value.batchChoices??[]
    }
  }catch(error){ElMessage.error(String(error))}finally{busy.value=false}
}
async function exportReview(){
  if(!preview.value)return
  busy.value=true;confirmed.value=false
  const request=generation, token={previewId:preview.value.previewId,version:preview.value.version}
  try{const value=await window.salaryApi.exportInsuranceAssessment(token);if(request===generation)preview.value=value}catch(error){ElMessage.error(String(error))}finally{busy.value=false}
}
async function apply(){
  if(!preview.value||!confirmed.value||!preview.value.canApply||form.value.action==='arrears')return
  busy.value=true
  const request=generation, token={previewId:preview.value.previewId,version:preview.value.version}
  try{
    const value=await window.salaryApi.applyInsuranceAssessment(token)
    if(request===generation)preview.value=value
    await loadResults();ElMessage.success(value.message||'正常工资四项已保存')
  }catch(error){ElMessage.error(String(error))}finally{busy.value=false}
}
async function loadResults(){try{results.value=await window.salaryApi.listInsuranceFinalResults()}catch(error){ElMessage.error(String(error))}}
async function openReview(){if(preview.value?.reviewPath)await window.salaryApi.openLocalPath(preview.value.reviewPath)}
async function changeResult(result:InsuranceFinalResult,action:'execute'|'cancel'){
  try{
    const answer=await ElMessageBox.prompt(action==='execute'?'请填写已实际扣款的凭证依据；本操作仅登记状态，不发起扣款，文件上传成功也不等于实际扣款。':'确认该旧补扣尚未执行，填写取消依据。','已有补扣记录',{inputValidator:value=>Boolean(value?.trim())||'依据不能为空'})
    busy.value=true
    await window.salaryApi.changeInsuranceFinalResult({key:result.key,action,evidence:answer.value});await loadResults();preview.value=null;confirmed.value=false;generation++
  }catch(error){if(error!=='cancel'&&error!=='close')ElMessage.error(String(error))}finally{busy.value=false}
}
onMounted(loadResults)
</script>
<template>
  <section class="insurance-panel">
    <h2>五险核定与补缴</h2>
    <p>一次选择全部核定文件，按表内征收项目、征收品目和实际工资名册识别。医疗是否包含大额部分不明确时保留待核查。</p>
    <p>正常四项须生成核对表、人工确认后写入。历史补扣只生成每人净额与汇总，后续手动处理，不改历史工资。</p>
    <el-form :disabled="busy" label-width="130px">
      <el-form-item label="核定文件">
        <el-button @click="choose">选择核定文件（可多选）</el-button>
        <div v-for="file in form.files" :key="file.path" class="file-row">
          <span>{{file.path}}</span><el-button @click="form.files=form.files.filter(row=>row.path!==file.path)">移除</el-button>
        </div>
      </el-form-item>
      <template v-if="batchChoices.length">
        <p>以下人员有多个工资批次。选择唯一扣款批次后重新预览，其他批次四项会清零；不能唯一定位时仍会阻断。</p>
        <el-form-item v-for="person in batchChoices" :key="person.idCard" :label="person.name+'扣款批次'"><el-select v-model="form.batchSelections[person.idCard]" placeholder="选择唯一扣款批次"><el-option v-for="batch in person.batches" :key="batch" :value="batch" :label="batch||'空批次编码（须核查）'"/></el-select></el-form-item>
      </template>
      <template v-if="candidatePeople.length">
        <el-form-item><el-checkbox v-model="showExclusions">需要显式排除部分人员（可选）</el-checkbox></el-form-item>
        <el-form-item v-if="showExclusions" label="排除人员"><el-checkbox-group v-model="form.excludedIds"><el-checkbox v-for="person in candidatePeople" :key="person.idCard" :value="person.idCard">{{person.name}}（{{person.idCard}}）</el-checkbox></el-checkbox-group></el-form-item>
      </template>
      <p v-if="form.excludedIds.length">已显式排除：{{form.excludedIds.join('、')}}。名单会进入核对表；修改选择后请重新预览。</p>
      <el-button type="primary" :loading="busy" @click="calculate">计算预览（不写入）</el-button>
    </el-form>
    <template v-if="preview">
      <p>单位：{{preview.unitName}}；执行工资期：{{preview.executionMonth}}；预览版本：{{preview.version}}</p>
      <p>历史范围：当前工资年度、本期之前，本次导入人员已有历史工资及核定来源月份（{{preview.historyMonths?.join("、") || "无历史月份"}}）。不将本期标准套用到其他月份。</p>
      <el-table v-if="preview.files?.length" :data="preview.files"><el-table-column prop="path" label="所选文件"/><el-table-column label="内容识别险种"><template #default="scope">{{kindList(scope.row.kinds)}}</template></el-table-column><el-table-column label="文件待核查"><template #default="scope">{{scope.row.issues.join('；')}}</template></el-table-column></el-table>
      <p v-if="preview.missingKinds?.length">尚缺适用文件险种：{{kindList(preview.missingKinds)}}。同文件可包含多险种，仍需逐人逐月完整。</p>
      <el-table v-if="preview.persons?.length" :data="preview.persons" max-height="260"><el-table-column prop="name" label="姓名"/><el-table-column prop="month" label="月份"/><el-table-column label="人员身份"><template #default="scope">{{employmentLabels[scope.row.employment]}}</template></el-table-column><el-table-column label="缺少适用险种"><template #default="scope">{{scope.row.missingKinds.length?kindList(scope.row.missingKinds):'无'}}</template></el-table-column><el-table-column label="待核查／排除"><template #default="scope">{{scope.row.excluded?'已显式排除':scope.row.issues.join('；')}}</template></el-table-column></el-table>
      <el-alert v-for="message in preview.blockers" :key="message" :title="message" type="error" :closable="false"/>
      <el-alert v-for="message in preview.warnings" :key="message" :title="message" type="warning" :closable="false"/>
      <h3>确认后实际写入的全部差异（含清零和重算）</h3>
      <el-table :data="preview.writeRows ?? []" max-height="420"><el-table-column prop="name" label="姓名"/><el-table-column prop="idCard" label="证件号码"/><el-table-column prop="batchCode" label="工资批次"/><el-table-column prop="fieldName" label="字段"/><el-table-column prop="oldValue" label="原值"/><el-table-column prop="newValue" label="新值"/><el-table-column prop="reason" label="说明"/></el-table>
      <el-table :data="preview.rows" max-height="380"><el-table-column prop="name" label="姓名"/><el-table-column prop="month" label="月份"/><el-table-column prop="field" label="险种"/><el-table-column prop="batchCode" label="目标批次"/><el-table-column prop="oldValue" label="原已扣"/><el-table-column prop="newValue" label="核定金额"/><el-table-column prop="difference" label="差额"/><el-table-column prop="remaining" label="本次剩余"/></el-table>
      <el-alert v-if="(preview.historyBlockers ?? preview.blockers).length" title="历史补扣未完整计算。以下金额仅为已识别部分参考，不可作为完整办理依据；缺失人员不计为零。" type="error" :closable="false"/>
      <template v-if="preview.arrearsSummary?.length">
        <h3>{{(preview.historyBlockers ?? preview.blockers).length?'已识别部分历史差额（不完整）':'每人历史补扣汇总（仅计算）'}}</h3>
        <el-table :data="preview.arrearsSummary"><el-table-column prop="name" label="姓名"/><el-table-column prop="net" label="个人净额"/><el-table-column prop="arrears" :label="(preview.historyBlockers ?? preview.blockers).length?'已识别补扣参考':'补扣总额'"/><el-table-column prop="refund" :label="(preview.historyBlockers ?? preview.blockers).length?'已识别应退参考':'应退总额'"/></el-table>
        <p v-if="(preview.historyBlockers ?? preview.blockers).length">已识别补扣参考：{{total('arrears')}}；已识别应退参考：{{total('refund')}}。不是完整合计，缺失人员不计为零。</p>
        <p v-else>补扣合计：{{total('arrears')}}；应退合计：{{total('refund')}}。不跨人抵销。</p>
      </template>
      <el-button :disabled="busy||preview.applied" @click="exportReview">生成核对表（不修改工资）</el-button>
      <p v-if="preview.reviewPath">核对表：{{preview.reviewPath}} <el-button @click="openReview">打开</el-button></p>
      <el-checkbox v-if="preview.canApply" v-model="confirmed" :disabled="busy">已核对单位、执行期、逐项金额和其他批次清零；确认仅写入正常四项，历史补扣手动处理</el-checkbox>
      <el-button v-if="form.action!=='arrears'" type="danger" :disabled="busy||!preview.canApply||!confirmed" @click="apply">确认写入当前工资数据库</el-button>
      <p v-if="preview.message">{{preview.message}}</p>
      <p v-else-if="preview.reviewPath&&!preview.canApply&&!preview.blockers.length">核对表已生成；本次无需写入工资，历史补扣由经办手动处理。</p>
    </template>
    <h3>已有补扣记录</h3><el-button :disabled="busy" @click="loadResults">刷新</el-button>
    <p>旧记录保留。本入口不新增待执行补扣；已有待执行安排仍会进入原补发文件的负“支出一”，请核对后按原保护流程取消，勿重复手动办理。登记实际执行只更新记录，不发起扣款。</p>
    <el-table :data="results"><el-table-column prop="name" label="姓名"/><el-table-column prop="executionMonth" label="执行期"/><el-table-column prop="amount" label="补扣金额"/><el-table-column prop="status" label="状态"/><el-table-column label="操作"><template #default="scope"><el-button :disabled="busy||scope.row.status!=='scheduled'" @click="changeResult(scope.row,'execute')">登记实际执行</el-button><el-button :disabled="busy||scope.row.status!=='scheduled'" @click="changeResult(scope.row,'cancel')">取消未执行安排</el-button></template></el-table-column></el-table>
  </section>
</template>
<style scoped>.insurance-panel{padding:20px;border:1px solid var(--el-border-color);border-radius:8px;margin-bottom:20px}.file-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:100%;margin-top:8px}.file-row span{overflow-wrap:anywhere;max-width:80%}.insurance-panel p{line-height:1.6}.el-alert{margin:6px 0}</style>
