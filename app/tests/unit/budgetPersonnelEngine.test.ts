import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BUDGET_PERSONNEL_RULES,
  validateBudgetPersonnelRules,
  type BudgetPersonnelRulesConfig
} from '../../src/shared/budgetPersonnelTypes'
import {
  computeRentSubsidy,
  extractSalaryRecordsFromGridSheet,
  formatMoneyText,
  runBudgetPersonnelReconcile,
  type NormalizedSalaryRecord,
  type RawGridSheet
} from '../../src/shared/budgetPersonnelEngine'

function makeActiveSheet(): RawGridSheet {
  return {
    name: '事业在职在编人员信息情况表',
    rows: [
      ['单位：元'],
      // 两层表头模拟财政合并模板
      [
        '序号',
        '人员序号',
        '变动类型',
        '单位代码',
        '单位名称',
        '姓名',
        '证件类型',
        '证件号码',
        '性别',
        '出生日期',
        '人员状态',
        '财政生效年月',
        '基本工资',
        '',
        '津贴补贴',
        '',
        '',
        '绩效工资',
        '',
        '实际执行工资',
        '是否财政供养人员',
        '是否参加养老保险'
      ],
      [
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '岗位工资',
        '薪级工资',
        '教龄津贴',
        '交通费',
        '其他津贴补贴',
        '基础性绩效工资',
        '奖励性绩效工资',
        '',
        '',
        ''
      ],
      // 合计行（应被删除）
      ['合计', '', '', '', '', '', '', '', '', '', '', '', 9999, 9999, 0, 0, 0, 0, 0, 0, '', ''],
      // 既有在职人员：张三（保留）、李四（转退休）、王五（预算有工资无 -> 删除）、赵六（同名不同证 -> 冲突）
      [1, '0001', '信息调整', '019064', '东兴小学', '张三', '身份证', '321322198501011234', '男', '19850101', '在岗', '202601', 0, 0, 0, 0, 0, 0, 0, 0, '', ''],
      [2, '0002', '信息调整', '019064', '东兴小学', '李四', '身份证', '321322196605051234', '男', '19660505', '在岗', '202601', 0, 0, 0, 0, 0, 0, 0, 0, '', ''],
      [3, '0003', '信息调整', '019064', '东兴小学', '王五', '身份证', '321322198002021234', '男', '19800202', '在岗', '202601', 0, 0, 0, 0, 0, 0, 0, 0, '', ''],
      [4, '0004', '原变动类型', '019064', '东兴小学', '赵六', '身份证', '321322198203031111', '男', '19820303', '在岗', '202601', 0, 0, 0, 0, 0, 0, 0, 0, '', '']
    ],
    merges: [
      { startRow: 2, endRow: 3, startCol: 1, endCol: 1 },
      { startRow: 2, endRow: 2, startCol: 13, endCol: 14 },
      { startRow: 2, endRow: 2, startCol: 15, endCol: 17 },
      { startRow: 2, endRow: 2, startCol: 18, endCol: 19 }
    ]
  }
}

function makeRetiredSheet(): RawGridSheet {
  return {
    name: '事业退休人员信息情况表',
    rows: [
      [
        '序号',
        '人员序号',
        '变动类型',
        '单位代码',
        '单位名称',
        '姓名',
        '证件类型',
        '证件号码',
        '性别',
        '出生日期',
        '人员状态',
        '退休时间',
        '财政生效年月',
        '退休费',
        '上年提租补贴月发放额',
        '提租补贴',
        '是否财政供养人员',
        '是否参加养老保险'
      ],
      [1, '0001', '信息调整', '019064', '东兴小学', '周老', '身份证', '321322195501011234', '男', '19550101', '退休', '201501', '202601', 0, 0, 0, '', ''],
      [2, '0002', '信息调整', '019064', '东兴小学', '重复老', '身份证', '321322195401011234', '女', '19540101', '退休', '201401', '202601', 0, 0, 0, '', '']
    ]
  }
}

function makeOtherSheet(): RawGridSheet {
  return {
    name: '其他人员表',
    rows: [
      [
        '序号',
        '人员序号',
        '变动类型',
        '单位代码',
        '单位名称',
        '姓名',
        '证件类型',
        '证件号码',
        '财政生效年月',
        '遗属生活补助',
        '小计',
        '年合计（元）',
        '是否财政供养人员',
        '是否保民生及其他刚性支出人员'
      ],
      [1, '0001', '信息调整', '019064', '东兴小学', '遗属甲', '身份证', '321322194001011234', '202601', 0, 0, 0, '', '']
    ]
  }
}

function makePersonnelSheetNewMode(): RawGridSheet {
  return {
    name: 'Sheet1',
    rows: [
      ['姓名', '证件号码', '对应费款所属期', '金额'],
      ['周老', '321322195501011234', '202608', 4000],
      ['周老', '321322195501011234', '202609', 4500.1],
      ['李四', '321322196605051234', '202609', 5000],
      // 同证件同期多条 -> 应拦截不写入
      ['重复老', '321322195401011234', '202609', 3000],
      ['重复老', '321322195401011234', '202609', 100]
    ]
  }
}

describe('budgetPersonnelEngine (V17 规则核对引擎)', () => {
  it('完整执行 V17 在职/退休/遗属核对、跨表新增、标红、冲突拦截与差异报告', () => {
    const salaryRecords: NormalizedSalaryRecord[] = [
      // 在职：张三
      {
        idCard: '321322198501011234',
        name: '张三',
        fields: {
          岗位工资: 2600,
          薪级工资: 1200,
          '教（工）龄补贴': 10,
          其他一: 500,
          岗位津贴: 1500,
          生活补贴: 800,
          应发工资: 6610
        }
      },
      // 在职：新入职人员（自动新增）
      {
        idCard: '321322199809092222',
        name: '新教师',
        fields: {
          岗位工资: 2100,
          薪级工资: 500,
          '教（工）龄补贴': 0,
          其他一: 300,
          岗位津贴: 1000,
          生活补贴: 600,
          应发工资: 4500
        }
      },
      // 在职：赵六同名不同证（应判定冲突，不更新不新增不改变动类型）
      {
        idCard: '321322198203039999',
        name: '赵六',
        fields: {
          岗位工资: 3000,
          薪级工资: 1000,
          应发工资: 4000
        }
      },
      // 退休：李四（原在职表 -> 跨表自动新增到退休表，原在职表标信息删除，退休时间留空标红）
      {
        idCard: '321322196605051234',
        name: '李四',
        fields: {
          住房补贴: 1000,
          备注一: '退休'
        }
      },
      // 退休：周老（既有）
      {
        idCard: '321322195501011234',
        name: '周老',
        fields: {
          住房补贴: 1100,
          备注一: '退休'
        }
      },
      // 退休：重复老（人员明细同期2条，不写退休费/提租补贴，记差异）
      {
        idCard: '321322195401011234',
        name: '重复老',
        fields: {
          住房补贴: 900,
          备注一: '退休'
        }
      },
      // 遗属：遗属甲
      {
        idCard: '321322194001011234',
        name: '遗属甲',
        fields: {
          其他一: 850,
          备注一: '遗属补助'
        }
      }
    ]

    const result = runBudgetPersonnelReconcile({
      budgetSheets: [makeActiveSheet(), makeRetiredSheet(), makeOtherSheet()],
      personnelSheet: makePersonnelSheetNewMode(),
      salaryRecords,
      salarySourceLabel: '历史工资（2026年09月）',
      periodDigits: '202609',
      fiscalEffectiveDigits: '202701',
      rules: DEFAULT_BUDGET_PERSONNEL_RULES
    })

    // 合计行删除
    const activeMutation = result.mutations.find((m) => m.category === '在职')!
    expect(activeMutation.deletedTotalRows).toEqual([4])

    // 汇总统计
    expect(result.summary.personnelDetailMode).toBe('new')
    expect(result.summary.personnelLatestPeriod).toBe('202609')
    expect(result.summary.activeUpdated).toBe(2) // 张三 + 新教师
    expect(result.summary.retiredUpdated).toBe(2) // 周老 + 李四（重复老跳过完整计算）
    expect(result.summary.otherUpdated).toBe(1) // 遗属甲
    expect(result.summary.newAdded).toBe(2) // 新教师 + 李四跨表新增
    expect(result.summary.changeDeleted).toBe(2) // 李四原在职表 + 王五
    expect(result.summary.changeManual).toBe(1) // 赵六证件冲突

    // 张三在删掉合计行(row 4)后位于 row 4：检查金额写入（交通费=300、基础性绩效=2300、奖励性=0、实际执行=0）
    const zhangUpdates = activeMutation.cellUpdates.filter((u) => u.row === 4)
    const byCol = new Map(zhangUpdates.map((u) => [u.col, u.value]))
    expect(byCol.get(13)).toBe('2,600.00') // 岗位工资
    expect(byCol.get(14)).toBe('1,200.00') // 薪级工资
    expect(byCol.get(15)).toBe('10.00') // 教龄津贴
    expect(byCol.get(16)).toBe('300.00') // 交通费
    expect(byCol.get(17)).toBe('500.00') // 其他津贴补贴
    expect(byCol.get(18)).toBe('2,300.00') // 基础性绩效工资 (1500+800)
    expect(byCol.get(19)).toBe('0.00') // 奖励性绩效工资
    expect(byCol.get(20)).toBe('0.00') // 实际执行工资
    expect(byCol.get(12)).toBe('202701') // 财政生效年月

    // 退休表：李四跨表新增，退休时间列（col 12）被标红
    const retiredMutation = result.mutations.find((m) => m.category === '退休')!
    expect(retiredMutation.appendedRows).toHaveLength(1)
    expect(retiredMutation.appendedRows[0].highlights).toEqual([{ row: 4, col: 12 }])
    // 周老（row 2）：(1100 + 4500.1) * 0.2 = 1120.02 -> 见分进元 = 1121.00
    const zhouUpdates = retiredMutation.cellUpdates.filter((u) => u.row === 2)
    expect(zhouUpdates.find((u) => u.col === 14)?.value).toBe('4,500.10')
    expect(zhouUpdates.find((u) => u.col === 15)?.value).toBe('1,100.00')
    expect(zhouUpdates.find((u) => u.col === 16)?.value).toBe('1,121.00')

    // 遗属表：遗属甲年合计 = 850 * 12 = 10,200.00
    const otherMutation = result.mutations.find((m) => m.category === '遗属')!
    const otherRow2 = otherMutation.cellUpdates.filter((u) => u.row === 2)
    expect(otherRow2.find((u) => u.col === 10)?.value).toBe('850.00')
    expect(otherRow2.find((u) => u.col === 12)?.value).toBe('10,200.00')

    // 差异检查
    const diffTypes = result.differences.map((d) => `${d.name}:${d.differenceType}`)
    expect(diffTypes).toContain('新教师:自动新增')
    expect(diffTypes).toContain('李四:跨表自动新增')
    expect(diffTypes).toContain('李四:人员类别变化')
    expect(diffTypes).toContain('王五:预算有、工资无')
    expect(diffTypes).toContain('赵六:证件号码冲突未处理')
    expect(diffTypes).toContain('重复老:人员明细同证件多条')
  })

  it('支持修改规则 JSON（如交通费改 400、提租补贴四舍五入）后直接生效', () => {
    const customRules: BudgetPersonnelRulesConfig = JSON.parse(JSON.stringify(DEFAULT_BUDGET_PERSONNEL_RULES))
    customRules.options.roundRentSubsidyUpToYuan = false
    const trafficRule = customRules.fieldMappings['在职'].find((m) => m.targetHeader === '交通费')!
    trafficRule.expression = { kind: 'constant', value: 400 }

    const validated = validateBudgetPersonnelRules(customRules)
    expect(validated.ok).toBe(true)
    expect(computeRentSubsidy(1100, 4500.1, 0.2, false)).toBe(1120.02)
    expect(formatMoneyText(1120.02)).toBe('1,120.02')

    const result = runBudgetPersonnelReconcile({
      budgetSheets: [makeActiveSheet(), makeRetiredSheet()],
      personnelSheet: makePersonnelSheetNewMode(),
      salaryRecords: [
        {
          idCard: '321322198501011234',
          name: '张三',
          fields: { 岗位工资: 2600, 薪级工资: 1200, 岗位津贴: 100, 生活补贴: 200 }
        },
        {
          idCard: '321322195501011234',
          name: '周老',
          fields: { 住房补贴: 1100, 备注一: '退休' }
        }
      ],
      salarySourceLabel: '测试工资',
      periodDigits: '202609',
      fiscalEffectiveDigits: '202701',
      rules: validated.config!
    })

    const activeMutation = result.mutations.find((m) => m.category === '在职')!
    const zhangTraffic = activeMutation.cellUpdates.find((u) => u.row === 4 && u.col === 16)
    expect(zhangTraffic?.value).toBe('400.00')

    const retiredMutation = result.mutations.find((m) => m.category === '退休')!
    const zhouRent = retiredMutation.cellUpdates.find((u) => u.row === 2 && u.col === 16)
    expect(zhouRent?.value).toBe('1,120.02')
  })

  it('兼容旧版人员明细导出（待遇类别含基本养老金）及多段工资条网格提取', () => {
    const legacyPersonnel: RawGridSheet = {
      name: 'Sheet1',
      rows: [
        ['姓名', '证件号码', '待遇类别', '待遇标准', '费款所属期'],
        ['周老', '321322195501011234', '基本养老金', 4200, '202609'],
        ['周老', '321322195501011234', '其他补贴', 999, '202609']
      ]
    }
    const salarySheet: RawGridSheet = {
      name: '工资条',
      rows: [
        ['月份', '姓名', '证件号码', '住房补贴', '其他一', '备注一'],
        [9, '周老', '321322195501011234', 1000, 0, '退休'],
        [8, '周老', '321322195501011234', 900, 0, '退休']
      ]
    }

    const salaryRecords = extractSalaryRecordsFromGridSheet(salarySheet, '202609')
    expect(salaryRecords).toHaveLength(1)

    const result = runBudgetPersonnelReconcile({
      budgetSheets: [makeRetiredSheet()],
      personnelSheet: legacyPersonnel,
      salaryRecords,
      salarySourceLabel: '2026年09月工资条',
      periodDigits: '202609',
      fiscalEffectiveDigits: '202701',
      rules: DEFAULT_BUDGET_PERSONNEL_RULES
    })

    expect(result.summary.personnelDetailMode).toBe('legacy')
    expect(result.summary.retiredUpdated).toBe(1)
    const retiredMutation = result.mutations[0]
    // (1000 + 4200) * 0.2 = 1040
    expect(retiredMutation.cellUpdates.find((u) => u.row === 2 && u.col === 16)?.value).toBe('1,040.00')
  })

  it('校验非法规则 JSON 时返回明确错误', () => {
    const res = validateBudgetPersonnelRules({ schemaVersion: 2 })
    expect(res.ok).toBe(false)
    expect(res.errors.length).toBeGreaterThan(0)
  })
})
