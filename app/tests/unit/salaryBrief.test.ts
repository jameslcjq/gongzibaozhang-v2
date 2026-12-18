import { describe, expect, it } from 'vitest'
import {
  diffSalaryBrief,
  looksLikeSalaryBrief,
  matchSalaryBrief,
  parseSalaryBrief,
  type SalaryBriefLocalPerson
} from '../../src/shared/salaryBrief'

// 原始导出格式：第 1 行标题（合并单元格）、第 2 行表头（带换行）、末尾合计行。
const HEADER = ['序号', '单位名称', '人员\n编号', '姓名', '最高\n学历', '工作\n时间', '工作\n年限', '应计\n学龄', '工资\n类型', '工资\n职级', '性别', '任职\n时间', '级别\n档次', '本人\n身份', '出生\n年月', '工资\n总额', '职务\n工资', '级别\n工资', '义教\n津贴', '义教\n补贴', '备注']

function briefRow(no: number, code: string, name: string, rank: string, amounts: [number, number, number, number]): unknown[] {
  const total = amounts.reduce((a, b) => a + b, 0)
  return [no, '测试学校', code, name, '本科', '2016.01', '11', '4 年', '事业(专技)', rank, '男', '2024.12', '15 级', '国干', '1984.06', total, ...amounts, '']
}

const aoa: unknown[][] = [
  ['塘沟高中　（截止：2026.09）'],
  HEADER,
  briefRow(1, '6182010001', '叶志中', '专技10级', [2404, 1196, 882, 985]),
  briefRow(2, '6182010254', '慧晶晶', '见习试用', [0, 0, 578, 985]),
  briefRow(3, '6182010050', '陈春建', '专技8级', [2607, 1947, 1000, 985]),
  ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
  ['合计', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 99999, 0, 0, 0, 0, '']
]

describe('调资简表解析', () => {
  it('按内容认简表，读出标题截止月份、跳过空行与合计行', () => {
    expect(looksLikeSalaryBrief(aoa)).toBe(true)
    expect(looksLikeSalaryBrief([['姓名', '证件号码', '岗位工资']])).toBe(false)
    const parsed = parseSalaryBrief(aoa)
    expect(parsed.cutoff).toBe('2026-09')
    expect(parsed.records.map((record) => record.personCode)).toEqual(['6182010001', '6182010254', '6182010050'])
    expect(parsed.records[0].amounts).toEqual({ 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })
    expect(parsed.warnings).toEqual([])
  })

  it('4 项合计与工资总额不一致时提醒；缺人员编号、编号重复的行跳过并提醒', () => {
    const bad = [
      HEADER,
      [...briefRow(1, 'X1', '甲', '专技10级', [1, 1, 1, 1]).slice(0, 15), 999, 1, 1, 1, 1, ''],
      briefRow(2, '', '乙', '专技10级', [1, 1, 1, 1]),
      briefRow(3, 'X1', '丙', '专技10级', [1, 1, 1, 1])
    ]
    const parsed = parseSalaryBrief(bad)
    expect(parsed.records.map((record) => record.name)).toEqual(['甲'])
    expect(parsed.warnings.join('\n')).toContain('与工资总额 999 不一致')
    expect(parsed.warnings.join('\n')).toContain('没有人员编号')
    expect(parsed.warnings.join('\n')).toContain('出现多次')
  })
})

const local = (idCard: string, name: string, amounts: [number, number, number, number]): SalaryBriefLocalPerson => ({
  idCard,
  name,
  amounts: { 岗位工资: amounts[0], 薪级工资: amounts[1], 岗位津贴: amounts[2], 生活补贴: amounts[3] }
})

describe('对人', () => {
  const records = parseSalaryBrief(aoa).records
  const active = [
    local('ID-YE', '叶志中', [2404, 1196, 882, 985]),
    local('ID-HUI', '惠晶晶', [2398, 0, 578, 985]),
    local('ID-CHEN', '陈春建', [2915, 2173, 1000, 985])
  ]

  it('按姓名唯一匹配；错别字对不上时给出只差一个字的候选', () => {
    const result = matchSalaryBrief({ records, active, assignments: {} })
    expect(result.matches.map((item) => [item.record.name, item.person.idCard, item.via])).toEqual([
      ['叶志中', 'ID-YE', 'name'],
      ['陈春建', 'ID-CHEN', 'name']
    ])
    expect(result.unmatched).toHaveLength(1)
    expect(result.unmatched[0].record.name).toBe('慧晶晶')
    expect(result.unmatched[0].candidates).toEqual([{ idCard: 'ID-HUI', name: '惠晶晶' }])
  })

  it('人工指定后对上，且优先于姓名匹配', () => {
    const assigned = matchSalaryBrief({ records, active, assignments: { '6182010254': 'ID-HUI' } })
    expect(assigned.unmatched).toEqual([])
    expect(assigned.matches.find((item) => item.record.name === '慧晶晶')?.via).toBe('assigned')
  })

  it('重名不猜，交人工指定', () => {
    const dup = [...active, local('ID-YE2', '叶志中', [0, 0, 0, 0])]
    const result = matchSalaryBrief({ records, active: dup, assignments: {} })
    const item = result.unmatched.find((entry) => entry.record.name === '叶志中')
    expect(item?.reason).toContain('同名')
    expect(item?.candidates.map((candidate) => candidate.idCard).sort()).toEqual(['ID-YE', 'ID-YE2'])
  })

  it('本地有、简表没有的人单独列出', () => {
    const result = matchSalaryBrief({
      records: records.filter((record) => record.name !== '陈春建'),
      active,
      assignments: { '6182010254': 'ID-HUI' }
    })
    expect(result.localOnly.map((person) => person.name)).toEqual(['陈春建'])
  })
})

describe('差异', () => {
  it('逐项比较，清零与降低单独标出', () => {
    const records = parseSalaryBrief(aoa).records
    const active = [
      local('ID-YE', '叶志中', [2404, 1100, 882, 985]),
      local('ID-HUI', '惠晶晶', [2398, 0, 578, 985]),
      local('ID-CHEN', '陈春建', [2915, 2173, 1000, 985])
    ]
    const matches = matchSalaryBrief({ records, active, assignments: { '6182010254': 'ID-HUI' } }).matches
    const changes = diffSalaryBrief(matches)
    expect(changes.map((change) => [change.name, change.field, change.localValue, change.briefValue, change.flag])).toEqual([
      ['叶志中', '薪级工资', 1100, 1196, 'normal'],
      ['惠晶晶', '岗位工资', 2398, 0, 'zeroing'],
      ['陈春建', '岗位工资', 2915, 2607, 'decrease'],
      ['陈春建', '薪级工资', 2173, 1947, 'decrease']
    ])
  })
})
