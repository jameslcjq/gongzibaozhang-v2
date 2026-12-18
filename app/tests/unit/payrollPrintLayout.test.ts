import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import electronPath from 'electron'
import { expect, it } from 'vitest'
import fixture from '../fixtures/print-insurance-width.json'
import { buildSalaryPrintHtml } from '../../src/main/services/monthly-payroll/salaryPrintHtml'
import { REPORT_PRINT_PAGINATION_SCRIPT } from '../../src/shared/reportPrintPagination'

// R-PRINT-20261020-01：真实 Chromium 测量，不能靠关闭溢出校验或隐藏文字通过。
it('五险一金百万金额和长项目名称在两种纸型上完整显示，工资金额居中', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gongzi-print-layout-'))
  const cases: string[] = []
  for (const paper of ['small', 'a4'] as const) {
    for (const fontFamily of ['', '宋体', '微软雅黑']) {
      const name = `${paper}-${cases.length}`
      cases.push(name)
      writeFileSync(join(dir, `${name}.html`), await buildSalaryPrintHtml('', {
        paper, printProfiles: { insurance: { scalePercent: 100, fontFamily, offsetXmm: 0, offsetYmm: 0 } }, extraSheets: [fixture]
      }))
    }
  }
  const salaryCases = ['salary-small', 'salary-a4']
  const labels = ['序号', '姓名', '岗位工资', '薪级工资', '岗位津贴', '生活补贴', '绩效工资', '工作性津贴', '住房补贴', '补发工资', '补扣工资', '当月个人所得税', '公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险', '支出一', '支出二', '支出三', '代扣工资', '代扣合计', '实发合计']
  for (const paper of ['small', 'a4'] as const) {
    writeFileSync(join(dir, `salary-${paper}.html`), await buildSalaryPrintHtml('', {
      paper, printProfiles: {}, salarySheets: [{ name: '在职工资', merges: ['A1:W1'], rows: [['虚构学校工资表'], labels,
        ...Array.from({ length: 241 }, (_, i) => [i + 1, '测试人员', ...labels.slice(2).map(() => 6157.25)]),
        ['合计', '', ...labels.slice(2).map(() => 1483897.25)]
      ] }]
    }))
  }
  writeFileSync(join(dir, 'harness.cjs'), `
    const {app,BrowserWindow}=require('electron'); const fs=require('node:fs'); const path=require('node:path');
    app.setPath('userData',path.join(__dirname,'profile')); app.on('window-all-closed',()=>{});
    app.whenReady().then(async()=>{
      const result=[];
      for(const name of ${JSON.stringify([...cases, ...salaryCases])}){
        const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        await win.loadFile(path.join(__dirname,name+'.html'));
        try {
          await win.webContents.executeJavaScript(${JSON.stringify(REPORT_PRINT_PAGINATION_SCRIPT)});
          result.push({name, ...(await win.webContents.executeJavaScript("({amounts:Array.from(document.querySelectorAll('td.num')).map(c=>({text:c.textContent,align:getComputedStyle(c).textAlign})),text:document.body.textContent})"))});
          fs.writeFileSync(path.join(__dirname,name+'.pdf'),await win.webContents.printToPDF({preferCSSPageSize:true,printBackground:true}));
        } catch(e) {result.push({name,error:e.message});}
        win.destroy();
      }
      fs.writeFileSync(path.join(__dirname,'result.json'),JSON.stringify(result)); app.quit();
    }).catch(e=>{console.error(e);app.exit(1)});
  `)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 60000 })
  expect(run.error, run.stderr).toBeUndefined()
  expect(run.status, run.stderr).toBe(0)
  const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
  for (const item of result) {
    expect(item.error, `${item.name}: ${item.error}; evidence ${dir}`).toBeUndefined()
    if (item.name.startsWith('salary')) {
      expect(item.amounts.length).toBeGreaterThan(241)
      expect(item.amounts.every((a: {align: string}) => a.align === 'center')).toBe(true)
      for (const label of labels) expect(item.text).toContain(label)
    }
    else {
      expect(item.amounts.some((a: {text: string}) => a.text === '1234567.89')).toBe(true)
      expect(item.text).toContain('9674银行存款')
    }
  }
}, 90000)
