import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const body = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/MonthlyPayrollPage.vue'), 'utf8')

describe('月度工资历史视图安全', () => {
  it('历史报表请求只允许最新响应更新页面', () => {
    expect(body).toContain('const requestId = ++historyReportRequestId')
    expect(body).toContain('if (requestId !== historyReportRequestId) return')
  })

  it('查看历史月份时优先使用历史记录绑定的工资和个税素材', () => {
    expect(body).toContain('const viewingHistory = !isSelectedMonthCurrent.value && Boolean(selectedHistoryRun.value)')
    expect(body).toMatch(/viewingHistory\s*\? selectedHistoryRun\.value\?\.sourceSalaryPath \|\| salarySourcePath\.value/)
    expect(body).toMatch(/viewingHistory\s*\? selectedHistoryRun\.value\?\.sourceTaxPath \|\| effectiveSourcePath/)
  })

  it('当前期间由定时更新的响应式时间驱动', () => {
    expect(body).toContain('const currentDate = ref(new Date())')
    expect(body).toContain('currentDateTimer = setInterval')
    expect(body).toContain('const now = currentDate.value')
    expect(body).toContain('if (currentDateTimer) clearInterval(currentDateTimer)')
  })
})
