import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { parse } from '@vue/compiler-sfc'
import { baseParse, compile, NodeTypes } from '@vue/compiler-dom'
import ts from 'typescript'
import electronPath from 'electron'
import { expect, it } from 'vitest'

it('R-PRINT-20261021-02 真实模板打印设置居右对齐、默认折叠、三列且不含重复月结按钮', () => {
  const sfc = parse(readFileSync(resolve('src/renderer/src/components/MonthlyPayrollPage.vue'), 'utf8')).descriptor
  const ast = baseParse(sfc.template!.content)
  function find(node: any): any {
    if (node.type === NodeTypes.ELEMENT && node.props.some((p: any) => p.name === 'class' && p.value?.content === 'print-controls')) return node
    for (const child of node.children ?? []) { const found = find(child); if (found) return found }
  }
  const fragment = '<div class="report-toolbar"><div class="report-info">报表视图 · 2026年10月<br>工资导入文件</div>' + find(ast).loc.source + '</div>'
  const code = compile(fragment, { mode: 'function', expressionPlugins: ['typescript'] }).code
  const render = ts.transpileModule(`function makeRender(Vue){${code}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const fontSfc = parse(readFileSync(resolve('src/renderer/src/components/SystemPrintFontSelect.vue'), 'utf8')).descriptor
  const fontRender = compile(fontSfc.template!.content, { mode: 'function' }).code
  const dir = mkdtempSync(join(tmpdir(), 'gongzi-print-controls-'))
  const css = [...sfc.styles, ...fontSfc.styles].map(style => style.content.replace(/:deep\(([^)]+)\)/g, '$1')).join('\n')
  writeFileSync(join(dir, 'view.html'), `<!doctype html><html><head><meta charset="UTF-8">
    <link rel="stylesheet" href="${pathToFileURL(resolve('node_modules/element-plus/dist/index.css'))}">
    <style>body{margin:20px;font-family:sans-serif;--text-3:#606266;--text-2:#303133} ${css}</style></head><body><div id="app"></div>
    <script src="${pathToFileURL(resolve('node_modules/vue/dist/vue.global.js'))}"></script>
    <script src="${pathToFileURL(resolve('node_modules/element-plus/dist/index.full.js'))}"></script>
    <script>${render}
    const profile=Vue.ref({scalePercent:100,fontFamily:'',offsetXmm:0,offsetYmm:0});window.changes=[];
    Vue.createApp({render:makeRender(Vue),setup:()=>({
      printSettings:Vue.ref({reportPrinterName:'',voucherPrinterName:'',salaryPaper:'a4'}),reportPrintProfile:profile,
      reportGroup:'regular',activeSheet:{name:'五险一金'},activeReportSheet:'五险一金',printers:[],
      SALARY_PRINT_PAPERS:['small','a4'],SALARY_PRINT_PAPER_LABELS:{a4:'A4 整页',small:'A4 裁剪版'},normalizeSalaryPrintPaper:v=>v,
      printing:false,salaryPdfExporting:false,salaryExcelExporting:false,showA4DebugBorder:false,printPageRangeText:Vue.ref(''),
      selectedHistoryRun:{id:1},archivingId:null,isHtmlReportPreviewActive:true,isSalaryWebPreviewActive:true,salaryPreviewLoading:false,salaryPreviewHtml:'ready',salaryPreviewError:'',
      canArchiveHistoryRun:()=>true,canPrintAll:true,hasSalaryPrintSource:true,salaryPrintMode:'integrated',schoolHirePrintSheet:null,
      FolderOpened:null,Printer:null,Download:null,Document:null,printButtonText:'打印当前视图',currentPrinterLabel:'报表打印机',currentPrinterName:'',
      savePrintSettings:()=>{},updateCurrentReportProfile:p=>{Object.assign(profile.value,p);window.changes.push(p)},restoreRecommendedReportProfile:()=>{},
      archiveHistoryRun:()=>{},printCurrentReport:()=>{},printAllReports:()=>{},exportSalaryWorkbookPdf:()=>{},exportSalaryExcel:()=>{},openSourceSalaryWorkbook:()=>{},
      isReportPrintSheet:()=>true,isVoucherPrintSheet:()=>false
    })}).use(ElementPlus).component('SystemPrintFontSelect',{props:['modelValue','disabled'],render:(function(Vue){${fontRender}})(Vue),setup:()=>({loading:false,loaded:false,missing:false,error:'',fonts:[],sampleStyle:{},PRINT_FONT_SAMPLE:'工资发放汇总 123,456.78',refresh:()=>{},selectFont:()=>{}})}).mount('#app');
    </script></body></html>`)
  writeFileSync(join(dir, 'harness.cjs'), `
    const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path');
    app.disableHardwareAcceleration();
    app.setPath('userData',path.join(__dirname,'profile'));
    app.whenReady().then(async()=>{
      const win=new BrowserWindow({show:false,width:1100,height:720,useContentSize:true,enableLargerThanScreen:true,webPreferences:{zoomFactor:1}});
      win.setContentSize(1100,720);
      await win.loadFile(path.join(__dirname,'view.html'));
      win.webContents.setZoomFactor(1);
      await new Promise(resolve=>setTimeout(resolve,50));
      const result=await win.webContents.executeJavaScript(\`(async()=>{
        const wideViewportWidth=window.innerWidth;
        const panel=document.querySelector('details'),grid=document.querySelector('.print-settings-grid'),buttons=document.querySelector('.print-button-row');
        const initial={open:panel.open,visible:grid.checkVisibility({contentVisibilityAuto:true}),buttonsOutside:!panel.contains(buttons),actions:buttons.textContent};
        panel.querySelector('summary').click();await Vue.nextTick();
        const columns=getComputedStyle(grid).gridTemplateColumns.split(' ').length;
        const info=document.querySelector('.report-info').getBoundingClientRect(),right=document.querySelector('.print-controls').getBoundingClientRect();
        const fields=Array.from(grid.querySelectorAll('.printer-selects > label,.print-font-control'));
        const labelTops=fields.map(e=>e.getBoundingClientRect().top);
        const controlTops=fields.map(e=>e.querySelector('.el-select').getBoundingClientRect().top);
        const aligned=labelTops.every(v=>Math.abs(v-labelTops[0])<1)&&controlTops.every(v=>Math.abs(v-controlTops[0])<1);
        const rightAligned=right.left>=info.right&&Math.abs(right.top-info.top)<1;
        Array.from(panel.querySelectorAll('.el-radio-button')).find(e=>e.textContent.includes('横向')).querySelector('input').click();await new Promise(requestAnimationFrame);await Vue.nextTick();
        const summary=panel.querySelector('summary').textContent;
        panel.querySelector('summary').click();await Vue.nextTick();
        return {wideViewportWidth,initial,columns,aligned,rightAligned,summary,changes:window.changes,closed:!panel.open,buttonsVisible:buttons.getBoundingClientRect().height>0};
      })()\`);
      // 校验窄屏（<=960px）断点切换为上下单列布局
      win.setContentSize(760,720);
      await new Promise(resolve=>setTimeout(resolve,80));
      const narrow=await win.webContents.executeJavaScript(\`(()=>{
        const info=document.querySelector('.report-info').getBoundingClientRect(),right=document.querySelector('.print-controls').getBoundingClientRect();
        return {narrowViewportWidth:window.innerWidth,stacked:right.top>=info.bottom-1};
      })()\`);
      win.setContentSize(1100,720);
      fs.writeFileSync(path.join(__dirname,'result.json'),JSON.stringify({...result,...narrow}));
      await win.webContents.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      fs.writeFileSync(path.join(__dirname,'collapsed.png'),(await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript("document.querySelector('details').open=true;new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      await new Promise(resolve=>setTimeout(resolve,200));
      fs.writeFileSync(path.join(__dirname,'expanded.png'),(await win.webContents.capturePage()).toPNG());app.quit();
    }).catch(e=>{console.error(e);app.exit(1)});
  `)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 45000 })
  expect(run.error, run.stderr).toBeUndefined()
  expect(run.status, run.stderr).toBe(0)
  const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
  expect(result.wideViewportWidth).toBeGreaterThanOrEqual(1000)
  expect(result.initial).toMatchObject({ open: false, visible: false, buttonsOutside: true })
  for (const label of ['打印当前视图', '全部打印', '导出PDF', '导出Excel']) expect(result.initial.actions).toContain(label)
  expect(result.initial.actions).not.toContain('月结该月')
  expect(result.rightAligned).toBe(true)
  expect(result.aligned).toBe(true)
  expect(result.columns).toBe(3)
  expect(result.changes).toEqual([{ orientation: 'landscape' }])
  expect(result.summary).toContain('横向')
  expect(result.closed && result.buttonsVisible).toBe(true)
  expect(result.narrowViewportWidth).toBeLessThanOrEqual(960)
  expect(result.stacked).toBe(true)
  console.log('打印布局截图:', join(dir, 'expanded.png'))
}, 60000)
