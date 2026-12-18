import { describe, expect, it } from 'vitest'
import {
  analyzeCentralizedPaymentVouchersFromRows,
  mergeBudgetIndicatorData,
  parseBudgetIndicatorRows
} from '../../src/shared/personnelBudgetAnalysis'

describe('personnelBudgetForecast', () => {
  it('解析指标余额表：过滤非人员/专户、默认剔除心理教师专项、智能区分追加30102', () => {
    const rows: unknown[][] = [
      [
        '指标说明',
        '指标文号',
        '经费来源',
        '项目',
        '指标下达数',
        '已支付数',
        '可支付余额',
        '预算单位',
        '资金性质',
        '部门支出经济分类'
      ],
      [
        '年初预算-公用经费-电费',
        '县财预〔2026〕00001号',
        '公共财政拨款',
        '公用经费',
        '100,000.00',
        '80,000.00',
        '20,000.00',
        '019999 示例学校',
        '111 一般公共预算资金',
        '30206 电费'
      ],
      [
        '年初预算-其他对个人和家庭的补助',
        '县财预〔2026〕00001号',
        '当年预算外',
        '其他对个人和家庭的补助',
        '500,000.00',
        '400,000.00',
        '100,000.00',
        '019999 示例学校',
        '2 财政专户管理资金',
        '30399 其他对个人和家庭的补助'
      ],
      [
        '年初预算-事业人员工资-基本工资',
        '县财预〔2026〕00001号',
        '公共财政拨款',
        '事业人员工资',
        '8,000,000.00',
        '8,000,000.00',
        '0.00',
        '019999 示例学校',
        '111 一般公共预算资金',
        '30101 基本工资'
      ],
      [
        '年初预算-事业人员提租补贴-津贴补贴',
        '县财预〔2026〕00001号',
        '公共财政拨款',
        '事业人员提租补贴',
        '4,000,000.00',
        '4,000,000.00',
        '0.00',
        '019999 示例学校',
        '111 一般公共预算资金',
        '30102 津贴补贴'
      ],
      [
        '2026年5-6月心理教师津贴',
        '县财行〔2026〕000133号',
        '公共财政拨款',
        '事业人员',
        '3,600.00',
        '0.00',
        '3,600.00',
        '019999 示例学校',
        '111 一般公共预算资金',
        '30102 津贴补贴'
      ],
      [
        '示例学校人员经费',
        '县财行〔2026〕000297号',
        '公共财政拨款',
        '事业人员工资',
        '420,000.00',
        '410,000.00',
        '10,000.00',
        '019999 示例学校',
        '111 一般公共预算资金',
        '30102 津贴补贴'
      ],
      [
        '示例学校人员经费',
        '县财行〔2026〕000297号',
        '公共财政拨款',
        '事业人员工资',
        '80,000.00',
        '75,000.00',
        '5,000.00',
        '019999 示例学校',
        '111 一般公共预算资金',
        '30102 津贴补贴'
      ]
    ]

    const result = parseBudgetIndicatorRows(rows, { filePath: 'test.xlsx', fileName: 'test.xlsx' })
    expect(result.unitCode).toBe('019999')
    expect(result.unitName).toBe('示例学校')
    expect(result.hasInitialBudget).toBe(true)
    expect(result.filteredOutCount).toBe(2)
    expect(result.rows).toHaveLength(5)

    const specialRow = result.rows.find((r) => r.description.includes('心理教师'))
    expect(specialRow?.isSpecialSubItem).toBe(true)
    expect(specialRow?.excluded).toBe(true)

    const adjRent = result.rows.find((r) => r.allocatedAmount === 420000)
    const adjAllow = result.rows.find((r) => r.allocatedAmount === 80000)
    expect(adjRent?.subjectKey).toBe('rentSubsidy')
    expect(adjAllow?.subjectKey).toBe('allowance')
  })

  it('仅导入直接支付录入追加文号时自动提示建议同时导入一般用款计划录入', () => {
    const rows: unknown[][] = [
      ['指标说明', '指标文号', '经费来源', '项目', '指标下达数', '已支付数', '可支付余额', '资金性质', '部门支出经济分类'],
      ['示例学校人员经费', '县财行〔2026〕000297号', '公共财政拨款', '事业人员工资', '1,000,000.00', '0.00', '1,000,000.00', '111 一般公共预算资金', '30101 基本工资']
    ]
    const result = parseBudgetIndicatorRows(rows, { filePath: 'adj.xlsx', fileName: 'adj.xlsx' })
    expect(result.formatType).toBe('balance')
    expect(result.hasInitialBudget).toBe(false)
    expect(result.warnings.some((w) => w.includes('一般用款计划录入'))).toBe(true)
  })

  it('解析一般用款计划录入并与直接支付录入合并：保留年初指标，总剩余=未下计划余额+计划可付余额', () => {
    const planRows: unknown[][] = [
      [
        '预算单位',
        '预算项目',
        '指标文号',
        '指标摘要',
        '部门支出经济分类',
        '指标总金额',
        '指标可用余额',
        '已申请计划数',
        '资金性质',
        '经费来源'
      ],
      [
        '019999 示例学校',
        '事业人员工资',
        '县财预〔2026〕00001号',
        '年初预算-事业人员工资-基本工资',
        '30101 基本工资',
        '8,000,000.00',
        '2,000,000.00',
        '6,000,000.00',
        '一般公共预算资金',
        '公共财政拨款'
      ],
      [
        '019999 示例学校',
        '事业人员工资',
        '县财行〔2026〕000297号',
        '示例学校人员经费',
        '30101 基本工资',
        '1,000,000.00',
        '0.00',
        '1,000,000.00',
        '一般公共预算资金',
        '公共财政拨款'
      ]
    ]
    const balanceRows: unknown[][] = [
      ['指标说明', '指标文号', '经费来源', '项目', '指标下达数', '已支付数', '可支付余额', '资金性质', '部门支出经济分类'],
      ['示例学校人员经费', '县财行〔2026〕000297号', '公共财政拨款', '事业人员工资', '1,000,000.00', '650,000.00', '350,000.00', '111 一般公共预算资金', '30101 基本工资']
    ]

    const planResult = parseBudgetIndicatorRows(planRows, { filePath: 'plan.xlsx', fileName: '一般用款计划录入.xlsx' })
    const balResult = parseBudgetIndicatorRows(balanceRows, { filePath: 'bal.xlsx', fileName: '直接支付录入.xlsx' })
    expect(planResult.formatType).toBe('plan-entry')
    expect(planResult.hasInitialBudget).toBe(true)
    expect(planResult.rows).toHaveLength(2)

    const merged = mergeBudgetIndicatorData(planResult, balResult)
    expect(merged).toHaveLength(2)
    const initRow = merged.find((r) => r.sourceType === 'initial')
    const adjRow = merged.find((r) => r.sourceType === 'adjustment')
    expect(initRow?.allocatedAmount).toBe(8000000)
    expect(initRow?.unplannedBalance).toBe(2000000)
    expect(initRow?.planAvailableBalance).toBe(0)
    expect(initRow?.availableBalance).toBe(2000000)
    expect(adjRow?.allocatedAmount).toBe(1000000)
    expect(adjRow?.unplannedBalance).toBe(0)
    expect(adjRow?.planAvailableBalance).toBe(350000)
    expect(adjRow?.availableBalance).toBe(350000)
  })

  it('集中支付串科体检：准确识别显性串科、隐性串科、单位混付个人与零星直付，且不误报30101个人代扣', () => {
    const rows: unknown[][] = [
      ['', '集中支付凭证明细查询表'],
      [
        '指标ID',
        '凭证编号',
        '经费来源',
        '部门支出经济分类',
        '项目名称',
        '支付金额',
        '支付日期',
        '收款人名称',
        '摘要',
        '指标文号',
        '指标金额',
        '指标摘要',
        '资金性质'
      ],
      ['', '', '', '', '总计', '1,000,000.00', '', '', '', '', '', '', ''],
      // 1. 合法 30101 个人代扣公积金（不应误报）
      [
        'ID1',
        '2026直001号',
        '0101公共财政拨款',
        '30101基本工资',
        '事业人员工资',
        '200,000.00',
        '2026-01-16',
        '市住房公积金管理中心',
        '缴住房公积金',
        '县财预〔2026〕00001号',
        '8,000,000.00',
        '年初预算-事业人员工资-基本工资',
        '111一般公共预算资金'
      ],
      // 2. 显性串科：从 30107 绩效指标列支 30101 基本工资
      [
        'ID2',
        '2026直002号',
        '0101公共财政拨款',
        '30101基本工资',
        '事业人员工资',
        '230,000.00',
        '2026-03-13',
        '市住房公积金管理中心',
        '缴住房公积金(3月份)',
        '县财预〔2026〕00001号',
        '7,000,000.00',
        '年初预算-事业人员工资-绩效工资',
        '111一般公共预算资金'
      ],
      // 3. 隐性串科：从 30113 住房公积金指标发 11月事业基本工资实发
      [
        'ID3',
        '2026工资汇总003号',
        '0101公共财政拨款',
        '30113住房公积金',
        '事业人员住房公积金',
        '400,000.00',
        '2026-11-19',
        '县财政零余额账户',
        '2026工资汇总003号-11月事业基本工资实发',
        '县财预〔2026〕00001号',
        '2,700,000.00',
        '年初预算-事业人员住房公积金-住房公积金',
        '111一般公共预算资金'
      ],
      // 4. 单位指标混付个人扣款
      [
        'ID4',
        '2026直004号',
        '0101公共财政拨款',
        '30108机关事业单位基本养老保险缴费',
        '事业人员工资',
        '300,000.00',
        '2026-12-14',
        '会计核算中心代扣代缴专户',
        '示例学校12月份在职养老保险（单位及部分个人）',
        '县财行〔2026〕000297号',
        '300,000.00',
        '示例学校人员经费',
        '111一般公共预算资金'
      ],
      // 5. 未进统发零星单笔直付
      [
        'ID1',
        '2026直005号',
        '0101公共财政拨款',
        '30101基本工资',
        '事业人员工资',
        '6,000.00',
        '2026-02-10',
        '张三',
        '付人员工资(2月份)',
        '县财预〔2026〕00001号',
        '8,000,000.00',
        '年初预算-事业人员工资-基本工资',
        '111一般公共预算资金'
      ],
      // 6. 退库冲销负数（不应作为串科重复报警）
      [
        'ID1',
        '退2026直005号_1',
        '0101公共财政拨款',
        '30101基本工资',
        '事业人员工资',
        '-6,000.00',
        '2026-02-11',
        '张三',
        '发放失败退库处理',
        '县财预〔2026〕00001号',
        '8,000,000.00',
        '年初预算-事业人员工资-基本工资',
        '111一般公共预算资金'
      ],
      // 7. 专职心理教师专项津贴（单独统计到 byIndicatorSpecialSubject，不计入日常津贴补贴已付）
      [
        'ID9',
        '2026直006号',
        '0101公共财政拨款',
        '30102津贴补贴',
        '事业人员工资',
        '9,000.00',
        '2026-03-10',
        '沭阳县某单位',
        '2026工资汇总006490号-3-321322000-019124-4月事业津贴补贴实发',
        '县财行〔2026〕000080号',
        '9,000.00',
        '2025年秋季学期专职心理教师岗位津贴',
        '111一般公共预算资金'
      ]
    ]

    const audit = analyzeCentralizedPaymentVouchersFromRows(rows, { filePath: 'v.xlsx', fileName: 'v.xlsx' })
    expect(audit.personnelVoucherRows).toBe(7)
    expect(audit.refundRowCount).toBe(1)
    expect(audit.issues.map((i) => i.kind)).toEqual([
      'explicit-mismatch',
      'implicit-summary-mismatch',
      'personal-in-unit-indicator',
      'non-central-direct-pay'
    ])
    expect(audit.crossSubjectAmount).toBe(630000)
    expect(audit.transferEdges).toHaveLength(2)
    expect(audit.byIndicatorSpecialSubject?.allowance).toBe(9000)
  })
})
