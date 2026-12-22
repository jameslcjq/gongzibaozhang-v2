import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as Vue from 'vue'
import * as panelReads from '../../src/renderer/src/composables/settingsPanelReads'
import * as voucherRules from '../../src/renderer/src/composables/useVoucherRules'
import * as externalSites from '../../src/shared/externalSites'
import * as voucherCheckRules from '../../src/shared/voucherCheckRules'
import { createDefaultUnifiedRuleLibrary } from '../../src/shared/ruleLibrary'
import * as recycleNotice from '../../src/renderer/src/utils/recycleBinRestoreMessage'

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
  ElMessageBox: { confirm: vi.fn(), prompt: vi.fn() }
}))
import * as elementPlus from 'element-plus'

const renderer = Vue.createRenderer<any, any>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText: () => undefined, setElementText: () => undefined, insert: () => undefined,
  remove: () => undefined, patchProp: () => undefined, parentNode: () => null, nextSibling: () => null
})

const source = readFileSync(resolve('src/renderer/src/components/SettingsDialog.vue'), 'utf8')
function compileComponent(): Vue.Component {
  const { descriptor } = parse(source)
  const compiled = compileScript(descriptor, { id: 'settings-read-test' })
  const js = ts.transpileModule(compiled.content, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText
  const mod = { exports: {} as { default?: Vue.Component } }
  const fakeRequire = (name: string) => {
    const mocks: Record<string, unknown> = {
      vue: Vue, 'element-plus': elementPlus, '../composables/settingsPanelReads': panelReads,
      '../composables/useVoucherRules': voucherRules, '@shared/externalSites': externalSites,
      '@shared/voucherCheckRules': voucherCheckRules, '../utils/recycleBinRestoreMessage': recycleNotice,
      '../syncDataRefresh': { notifySyncDataChanged: vi.fn() },
      '../internalToolsMode': { internalToolsEnabled: Vue.ref(false), setInternalToolsEnabled: vi.fn(), unlockInternalTools: vi.fn() },
      './AutoVoucherGenerateRulesPage.vue': { default: Vue.defineComponent({render: () => null}) }
    }
    if (name in mocks) return mocks[name]
    throw Error('Unexpected import: '+name)
  }
  new Function('require','module','exports',js)(fakeRequire,mod,mod.exports)
  const component = mod.exports.default! as Vue.Component & { render: () => null }
  // Execute the actual script setup and watchers; the template's Element Plus components are intentionally not mounted.
  component.render = () => null
  return component
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

function fixture(overrides: Record<string, unknown> = {}) {
  const api = {
    getUnitSettings: vi.fn(async () => ({ unitFullName: '模拟学校' })),
    getUnitSettingsLockState: vi.fn(async () => ({ locked: true, rowCount: 4, tables: [] })),
    getMonthlyPayrollSettings: vi.fn(async () => ({ taxField: '补扣工资', dataSourceMode: 'salary-workbook' })),
    getExternalSiteUrls: vi.fn(async () => externalSites.defaultExternalSiteUrls()),
    getExternalSiteCredentials: vi.fn(async () => ({})),
    getRuleLibrary: vi.fn(async () => createDefaultUnifiedRuleLibrary()),
    listFullBackups: vi.fn(async () => [{ fileName: 'fixture.zip' }]),
    listRecycleBinBatches: vi.fn(async () => [{ id: 1 }]),
    budgetPersonnel: { getRules: vi.fn(async () => ({ rules: {} })) },
    getAppVersion: vi.fn(async () => 'test'),
    ...overrides
  }
  vi.stubGlobal('window',{salaryApi:api,localStorage:{getItem:()=>null}})
  const props=Vue.reactive({modelValue: false, initialTab:'unit', databasePath:'test-a', licenseValid:true})
  const Child=compileComponent()
  const holder=Vue.defineComponent({render:()=>Vue.h(Child,{...props})})
  const app=renderer.createApp(holder); const root=app.mount({}) as any
  const state=root.$.subTree.component.setupState
  return {api,props,app,state}
}

async function flush() { for(let i=0;i<5;i++){await Vue.nextTick();await Promise.resolve()} }

afterEach(()=>vi.unstubAllGlobals())

describe('SettingsDialog actual setup integration',()=>{
  it('does not read hidden business tabs; reads each only when visited, refreshes on reopen',async()=>{
    const {api,props,app,state}=fixture()
    try{
      props.modelValue=true; await flush()
      expect(api.getUnitSettings).toHaveBeenCalledTimes(1)
      expect(api.getUnitSettingsLockState).toHaveBeenCalledTimes(1)
      expect(api.listFullBackups).not.toHaveBeenCalled()
      expect(api.listRecycleBinBatches).not.toHaveBeenCalled()
      expect(api.getExternalSiteUrls).not.toHaveBeenCalled()
      expect(api.getRuleLibrary).not.toHaveBeenCalled()
      expect(api.budgetPersonnel.getRules).not.toHaveBeenCalled()
      expect(api.getMonthlyPayrollSettings).not.toHaveBeenCalled()
      expect(api.getAppVersion).not.toHaveBeenCalled()
      const firstOpenCalls = [api.getUnitSettings,api.getUnitSettingsLockState,api.listFullBackups,api.listRecycleBinBatches,api.getMonthlyPayrollSettings,api.getExternalSiteUrls,api.getExternalSiteCredentials,api.getRuleLibrary,api.budgetPersonnel.getRules,api.getAppVersion].reduce((sum,fn)=>sum+fn.mock.calls.length,0)
      expect(firstOpenCalls).toBe(2)
      state.activeTab='salary'; await flush()
      expect(api.getMonthlyPayrollSettings).toHaveBeenCalledTimes(1)
      expect(api.getUnitSettings).toHaveBeenCalledTimes(1)
      state.activeTab='database'; await flush()
      expect(api.listFullBackups).toHaveBeenCalledTimes(1)
      expect(api.listRecycleBinBatches).not.toHaveBeenCalled()
      state.dataMaintenanceView='recycle'; await flush()
      expect(api.listRecycleBinBatches).toHaveBeenCalledTimes(1)
      state.dataMaintenanceView='backup'; await flush()
      expect(api.listFullBackups).toHaveBeenCalledTimes(1)
      props.modelValue=false;await flush();props.modelValue=true;await flush()
      expect(api.getUnitSettings).toHaveBeenCalledTimes(2)
    }finally{app.unmount()}
  })

  it('ignores an old read when authorization or database changes',async()=>{
    const late=deferred<any>()
    const fresh=vi.fn().mockImplementationOnce(()=>late.promise).mockResolvedValue({unitFullName:'新库'})
    const {api,props,app,state}=fixture({getUnitSettings:fresh})
    try{
      props.modelValue=true;await flush()
      expect(fresh).toHaveBeenCalledTimes(1)
      props.databasePath='test-b';await flush()
      expect(fresh).toHaveBeenCalledTimes(2)
      late.resolve({unitFullName:'旧库'});await flush()
      expect(state.unitForm.unitFullName).toBe('新库')
      props.licenseValid=false;state.activeTab='external-sites';await flush()
      expect(api.getExternalSiteUrls).not.toHaveBeenCalled()
      props.licenseValid=true;await flush()
      expect(api.getExternalSiteUrls).toHaveBeenCalledTimes(1)
    }finally{app.unmount()}
  })


  it('loads one unified rule library when the lazy editor first becomes available',async()=>{
    const {api,props,app,state}=fixture()
    const editor={applyRuleLibrary:vi.fn(),getRuleLibrary:vi.fn(),loadRuleLibrary:vi.fn()}
    try {
      props.modelValue=true;await flush()
      expect(api.getRuleLibrary).not.toHaveBeenCalled()
      state.autoVoucherRulesEditor=editor
      state.activeTab='voucher-rules';await flush()
      expect(api.getRuleLibrary).toHaveBeenCalledTimes(1)
      expect(editor.applyRuleLibrary).toHaveBeenCalledTimes(1)
      expect(state.sectionReady('voucher')).toBe(true)
      state.activeTab='unit';await flush();state.activeTab='voucher-rules';await flush()
      expect(api.getRuleLibrary).toHaveBeenCalledTimes(1)
    }finally{app.unmount()}
  })

  it('does not enable salary saving when the settings read fails',async()=>{
    const write=vi.fn(async()=>({}))
    const {props,app,state}=fixture({getMonthlyPayrollSettings:vi.fn(async()=>{throw Error('read failed')}),setMonthlyPayrollSettings:write})
    try{
      props.initialTab='salary';props.modelValue=true;await flush()
      expect(state.sectionReady('unit','salary')).toBe(false)
      await state.saveSalarySettings()
      expect(write).not.toHaveBeenCalled()
    }finally{app.unmount()}
  })

  it('has lazy edit panes and prevents child auto-read duplication',()=>{
    expect(source).toContain('name="voucher-rules" lazy')
    expect(source).toContain('name="database" lazy')
    expect(source).toContain(':auto-load="false"')
    expect(source).toContain('v-show="props.licenseValid !== false && sectionReady(\'voucher\')"')
  })
})
