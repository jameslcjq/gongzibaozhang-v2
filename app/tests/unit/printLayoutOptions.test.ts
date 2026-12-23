import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import electronPath from 'electron'
import { PDFDocument } from 'pdf-lib'
import { expect, it } from 'vitest'
import fixture from '../fixtures/print-layout-options.json'
import { buildSalaryPrintHtml } from '../../src/main/services/monthly-payroll/salaryPrintHtml'
import { REPORT_PRINT_PAGINATION_SCRIPT } from '../../src/shared/reportPrintPagination'
import { normalizeReportPrintProfile, withReportPrintProfile, getReportPrintProfile, type ReportPrintProfile } from '../../src/shared/reportPrintSettings'

it('R-PRINT-OPTIONS-20261021 参数严格校验、按报表保存且旧参数不变', () => {
  const original = { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 }
  expect(normalizeReportPrintProfile(original)).toEqual(original)
  const options = { ...original, fontSizePt: 12, rowHeightMm: 10, marginTopMm: 10, marginBottomMm: 10,
    marginLeftMm: 10, marginRightMm: 10, widthMode: 'fit', heightMode: 'stretch', footerPosition: 'bottom',
    rowsPerPage: 20, repeatHeader: false, showPageNumbers: true } as const
  expect(normalizeReportPrintProfile(options)).toEqual(options)
  for (const patch of [{ fontSizePt: 99 }, { fontSizePt: null }, { rowHeightMm: -1 }, { marginTopMm: NaN }, { rowsPerPage: 1.5 }, { repeatHeader: 'false' }, { heightMode: 'invalid' }]) {
    expect(() => normalizeReportPrintProfile({ ...original, ...patch })).toThrow()
  }
  const settings = withReportPrintProfile({ salaryPaper: 'a4', reportPrinterName: 'test' }, 'salary', 'a4', options)
  expect(getReportPrintProfile(settings, 'salary', 'a4')).toEqual(options)
  expect(getReportPrintProfile(settings, 'insurance', 'a4').fontSizePt).toBeUndefined()
  expect(getReportPrintProfile(settings, 'salary', 'small').fontSizePt).toBeUndefined()
})

it.each([1, 2])('R-PRINT-OPTIONS-20261021 实际Chromium与PDF验证字号、边距、舒展、分页、页尾和页码（DPR %i）', async (scale) => {
  const dir = mkdtempSync(join(tmpdir(), 'gongzi-layout-options-'))
  const base: ReportPrintProfile = { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 }
  const cases: Record<string, Partial<ReportPrintProfile>> = {
    default: {},
    fit: { fontSizePt: 12, rowHeightMm: 10, widthMode: 'fit', marginLeftMm: 12, marginRightMm: 18, marginTopMm: 20, marginBottomMm: 15, showPageNumbers: true },
    stretch: { heightMode: 'stretch', marginTopMm: 20, marginBottomMm: 15 },
    bottom: { footerPosition: 'bottom', showPageNumbers: true },
    pages: { rowsPerPage: 2, repeatHeader: true, showPageNumbers: true, footerPosition: 'bottom' },
    noHeader: { rowsPerPage: 2, repeatHeader: false },
    multiStretch: { rowsPerPage: 2, heightMode: 'stretch' },
    fitDefault: { widthMode: 'fit' },
    fitOffset: { widthMode: 'fit', offsetXmm: 3 },
    landscape: { widthMode: 'fit', orientation: 'landscape', fontSizePt: 12, marginLeftMm: 10, marginRightMm: 10 },
    small: { heightMode: 'stretch', fontSizePt: 10, showPageNumbers: true },
    overflow: { marginLeftMm: 60, marginRightMm: 60, scalePercent: 200 },
    mergedFooter: { footerPosition: 'bottom' }
  }
  const unchanged = JSON.stringify(fixture)
  for (const [name, patch] of Object.entries(cases)) {
    writeFileSync(join(dir, name + '.html'), await buildSalaryPrintHtml('', {
      paper: name === 'small' ? 'small' : 'a4', printProfiles: { salary: { ...base, ...patch } },
      extraSheets: [name === 'mergedFooter' ? { ...fixture, merges: [...fixture.merges, 'C7:C8'] } : fixture]
    }))
  }
  expect(JSON.stringify(fixture)).toBe(unchanged)
  writeFileSync(join(dir, 'harness.cjs'), `
    const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path');
    app.setPath('userData',path.join(__dirname,'profile'));app.on('window-all-closed',()=>{});
    app.whenReady().then(async()=>{const results={};
      for(const name of ${JSON.stringify(Object.keys(cases))}) {
        const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        await win.loadFile(path.join(__dirname,name+'.html'));
        try {
          await win.webContents.executeJavaScript(${JSON.stringify(REPORT_PRINT_PAGINATION_SCRIPT)});
          results[name]=await win.webContents.executeJavaScript(\`Array.from(document.querySelectorAll('.print-profile-page')).map(page=>{
            const table=page.querySelector('table'), box=page.getBoundingClientRect(),rect=table.getBoundingClientRect();
            const rows=Array.from(table.tBodies[0].rows).filter(r=>r.dataset.sourceRow);
            const detail=rows.find(r=>!r.dataset.printFooter),cell=detail?.cells[0];
            return {dpr:devicePixelRatio,contentWidth:page.querySelector('.print-profile-content').getBoundingClientRect().width,
              width:box.width,height:box.height,left:rect.left-box.left,top:rect.top-box.top,tableWidth:rect.width,bottom:rect.bottom-box.top,
              rowHeight:detail?.getBoundingClientRect().height,font:cell?parseFloat(getComputedStyle(cell).fontSize)*parseFloat(getComputedStyle(page.querySelector('.print-profile-content')).zoom):0,
              header:!!table.tHead,sourceRows:rows.map(r=>Number(r.dataset.sourceRow)),numbers:page.querySelector('.print-page-number')?.textContent};
          })\`);
          fs.writeFileSync(path.join(__dirname,name+'.pdf'),await win.webContents.printToPDF({preferCSSPageSize:true,printBackground:true}));
          if(name==='fit'||name==='stretch') fs.writeFileSync(path.join(__dirname,name+'.png'),(await win.webContents.capturePage()).toPNG());
        } catch(error) {results[name]={error:error.message};}
        win.destroy();
      }fs.writeFileSync(path.join(__dirname,'results.json'),JSON.stringify(results));app.quit();
    }).catch(e=>{console.error(e);app.exit(1)});
  `)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(electronPath, [`--force-device-scale-factor=${scale}`, join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 60000 })
  expect(run.error, run.stderr).toBeUndefined(); expect(run.status, run.stderr).toBe(0)
  const results = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'))
  const mm = 96 / 25.4
  for (const name of Object.keys(cases).filter(name => name !== 'overflow' && name !== 'mergedFooter')) {
    expect(results[name].error, name).toBeUndefined()
    expect(results[name].flatMap((p: any) => p.sourceRows), name).toEqual([2, 3, 4, 5, 6, 7, 8])
    const pdf = await PDFDocument.load(readFileSync(join(dir, name + '.pdf')))
    expect(pdf.getPageCount(), name).toBe(results[name].length)
  }
  expect(results.overflow.error).toContain('左右边距')
  expect(results.mergedFooter.error).toContain('跨行合并')
  const fit = results.fit[0]
  expect(fit.left / mm).toBeCloseTo(12, 1); expect(fit.top / mm).toBeCloseTo(20, 1)
  // 0.5px 折叠边框在这两档缩放下左右各多出半个物理像素。分别检查内容与表格外沿。
  for (const [page, widthMm] of [[fit, 180], [results.fitOffset[0], 194]] as const) {
    expect(page.dpr).toBe(scale)
    expect(Math.abs(page.contentWidth - widthMm * mm)).toBeLessThan(0.05)
    expect(Math.abs(page.tableWidth - widthMm * mm - 1 / scale)).toBeLessThan(0.05)
  }
  expect(fit.font).toBeCloseTo(16, 1); expect(fit.rowHeight / mm).toBeCloseTo(10, 1)
  expect(results.stretch[0].rowHeight).toBeGreaterThan(results.default[0].rowHeight)
  expect(results.stretch[0].rowHeight / mm).toBeLessThanOrEqual(30.1)
  expect(results.bottom[0].bottom / mm).toBeCloseTo(287, 0)
  expect(results.pages).toHaveLength(3)
  expect(results.pages.map((p: any) => p.header)).toEqual([true, true, true])
  expect(results.noHeader.map((p: any) => p.header)).toEqual([true, false, false])
  expect(results.multiStretch).toHaveLength(3)
  expect(results.multiStretch[0].rowHeight).toBeCloseTo(results.pages[0].rowHeight, 1)
  expect(results.fitDefault[0].left / mm).toBeCloseTo(5, 1)
  expect(results.fitOffset[0].left / mm).toBeCloseTo(11, 1)
  expect(results.pages.map((p: any) => p.numbers)).toEqual(['第 1 页 / 共 3 页', '第 2 页 / 共 3 页', '第 3 页 / 共 3 页'])
  expect(results.landscape[0].width).toBeGreaterThan(results.landscape[0].height)
  expect(results.small[0].bottom / mm).toBeLessThan(123)
  console.log('排版验证产物:', dir)
}, 90000)
