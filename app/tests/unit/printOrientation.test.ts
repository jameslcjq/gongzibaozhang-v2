import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import electronPath from 'electron'
import { PDFDocument } from 'pdf-lib'
import { expect, it } from 'vitest'
import fixture from '../fixtures/print-insurance-width.json'
import { buildSalaryPrintHtml } from '../../src/main/services/monthly-payroll/salaryPrintHtml'
import { REPORT_PRINT_PAGINATION_SCRIPT } from '../../src/shared/reportPrintPagination'

it('R-PRINT-20261021-01 横纵向预览和实际PDF同尺寸，组合输出保留每张表的方向', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gongzi-orientation-'))
  const profile = { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 }
  for (const paper of ['a4', 'small'] as const) {
    writeFileSync(join(dir, `${paper}.html`), await buildSalaryPrintHtml('', {
      paper,
      printProfiles: { insurance: { ...profile, orientation: 'landscape' }, salary: { ...profile, orientation: 'portrait' } },
      extraSheets: [fixture, { ...fixture, name: '校聘工资表' }]
    }))
  }
  writeFileSync(join(dir, 'harness.cjs'), `
    const {app,BrowserWindow}=require('electron'); const fs=require('node:fs'); const path=require('node:path');
    app.setPath('userData',path.join(__dirname,'profile')); app.on('window-all-closed',()=>{});
    app.whenReady().then(async()=>{
      const results=[];
      for(const paper of ['a4','small']){
        const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        await win.loadFile(path.join(__dirname,paper+'.html'));
        await win.webContents.executeJavaScript(${JSON.stringify(REPORT_PRINT_PAGINATION_SCRIPT)});
        results.push({paper,pages:await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('.print-profile-page')).map(p=>({width:p.getBoundingClientRect().width,height:p.getBoundingClientRect().height,name:p.dataset.sheetName,text:p.textContent}))")});
        fs.writeFileSync(path.join(__dirname,paper+'.pdf'),await win.webContents.printToPDF({preferCSSPageSize:true,printBackground:true}));
        win.destroy();
      }
      fs.writeFileSync(path.join(__dirname,'results.json'),JSON.stringify(results));app.quit();
    }).catch(e=>{console.error(e);app.exit(1)});
  `)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 60000 })
  expect(run.error, run.stderr).toBeUndefined()
  expect(run.status, run.stderr).toBe(0)
  const results = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'))
  for (const result of results) {
    const pdf = await PDFDocument.load(readFileSync(join(dir, result.paper + '.pdf')))
    expect(pdf.getPageCount()).toBe(result.pages.length)
    expect(result.pages.some((page: any) => page.width > page.height)).toBe(true)
    expect(result.pages.some((page: any) => page.height > page.width)).toBe(true)
    result.pages.forEach((page: any, index: number) => {
      const actual = pdf.getPage(index).getSize()
      expect(Math.abs(actual.width - page.width * 72 / 96)).toBeLessThan(2)
      expect(Math.abs(actual.height - page.height * 72 / 96)).toBeLessThan(2)
      expect(page.text).toContain('1234567.89')
    })
  }
}, 90000)
