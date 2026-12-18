/**
 * 工资年报纯规则：42 列标准口径、2025/2026 岗位与薪级反查表、
 * 上年年报（75 列官方 8-sheet 模板 & 42 列简表）解析、绩效/延时随机与均摊分配、
 * 以及无上年年报时的降级生成与空缺项标注。
 *
 * 纯函数，不碰数据库、文件系统或 Electron。
 */

export const ANNUAL_REPORT_COLUMNS = [
  '序号',
  '姓名',
  '身份证号',
  '性别',
  '民族',
  '出生年月',
  '学历',
  '是否在编',
  '人员类别',
  '学科门类(选填)',
  '是否从事基础研究',
  '领取工资月数',
  '12月份是否在岗',
  '参加工作时间',
  '乡镇工作年限（年）',
  '工龄（年）',
  '不计算工龄的大专以上学龄（年）',
  '职务名称',
  '是否军转干部',
  '执行基本工资对应岗位',
  '执行基本工资对应岗位聘用起始时间',
  '薪级（含浮动薪级和浮动改固定薪级）',
  '是否属于义务教育教师',
  '是否属于护士或教师（基本工资提高10%）',
  '是否属于地质、测绘行业野外工作人员',
  '岗位工资（试用期工资）',
  '薪级工资',
  '岗位津贴',
  '生活补贴',
  '农村学校教师补贴',
  '基础绩效增核',
  '奖励性绩效工资',
  '教龄津贴',
  '教龄津贴金额',
  '乡镇工作补贴（元/月）',
  '教师课后延时补贴（元/年）',
  '单位缴存的住房公积金（元/月）',
  '住房补贴（元/月）',
  '上下班交通费补贴（元/月）',
  '公务用车改革补贴（元/月）',
  '备注',
  '说明'
] as const

export type AnnualReportColumnName = (typeof ANNUAL_REPORT_COLUMNS)[number]

export type AnnualReportRow = Record<AnnualReportColumnName, string | number>

/** 在年报明细中缺失时需要醒目提示人工补充的关键人事/职级列。 */
export const ANNUAL_REPORT_REQUIRED_HR_COLUMNS: readonly AnnualReportColumnName[] = [
  '民族',
  '学历',
  '参加工作时间',
  '工龄（年）',
  '执行基本工资对应岗位',
  '执行基本工资对应岗位聘用起始时间',
  '薪级（含浮动薪级和浮动改固定薪级）'
]

/** 前端可编辑列（同时允许人工补充缺失项、调整绩效与备注）。 */
export const ANNUAL_REPORT_EDITABLE_COLUMNS: readonly AnnualReportColumnName[] = [
  '民族',
  '学历',
  '是否在编',
  '人员类别',
  '学科门类(选填)',
  '是否从事基础研究',
  '领取工资月数',
  '12月份是否在岗',
  '参加工作时间',
  '乡镇工作年限（年）',
  '工龄（年）',
  '不计算工龄的大专以上学龄（年）',
  '职务名称',
  '是否军转干部',
  '执行基本工资对应岗位',
  '执行基本工资对应岗位聘用起始时间',
  '薪级（含浮动薪级和浮动改固定薪级）',
  '是否属于义务教育教师',
  '是否属于护士或教师（基本工资提高10%）',
  '是否属于地质、测绘行业野外工作人员',
  '农村学校教师补贴',
  '基础绩效增核',
  '奖励性绩效工资',
  '乡镇工作补贴（元/月）',
  '教师课后延时补贴（元/年）',
  '备注',
  '说明'
]

export const ANNUAL_REPORT_NUMERIC_COLUMNS: ReadonlySet<AnnualReportColumnName> = new Set<AnnualReportColumnName>([
  '序号',
  '领取工资月数',
  '乡镇工作年限（年）',
  '工龄（年）',
  '不计算工龄的大专以上学龄（年）',
  '薪级（含浮动薪级和浮动改固定薪级）',
  '岗位工资（试用期工资）',
  '薪级工资',
  '岗位津贴',
  '生活补贴',
  '农村学校教师补贴',
  '基础绩效增核',
  '奖励性绩效工资',
  '教龄津贴金额',
  '乡镇工作补贴（元/月）',
  '教师课后延时补贴（元/年）',
  '单位缴存的住房公积金（元/月）',
  '住房补贴（元/月）',
  '上下班交通费补贴（元/月）',
  '公务用车改革补贴（元/月）'
])

/**
 * 2025 实报口径 + 非提高 10% + 工勤岗位工资反查表（元/月 → 官方数据字典岗位名称）。
 * 所有标准均已核对 9 所学校 2025 年正式事业单位工资年报。
 */
export const POST_WAGE_TO_LEVEL: ReadonlyMap<number, string> = new Map<number, string>([
  // 提高 10% 专技岗位（2025 实报）
  [5779, '专技三级'],
  [5136, '专技四级'],
  [4219, '专技五级'],
  [3610, '专技六级'],
  [3356, '专技七级'],
  [2935, '专技八级'],
  [2669, '专技九级'],
  [2420, '专技十级'],
  [2160, '专技十一级'],
  [2133, '专技十二级'],
  [1956, '专技十三级'],
  // 未提高 10% 专技岗位（2025 实报及标准）
  [5225, '专技三级'],
  [4645, '专技四级'],
  [3810, '专技五级'],
  [3260, '专技六级'],
  [3030, '专技七级'],
  [2650, '专技八级'],
  [2410, '专技九级'],
  [2185, '专技十级'],
  [1950, '专技十一级'],
  [1925, '专技十二级'],
  [1765, '专技十三级'],
  // 工勤技能 / 普通工（2025 实报）
  [2470, '技术工一级'],
  [2165, '技术工二级'],
  [1940, '技术工三级'],
  [1830, '技术工四级'],
  [1730, '技术工五级'],
  [1710, '普通工']
])

/**
 * 2025 实报口径薪级工资反查表（元/月 → 纯数字薪级）。
 * 包含提高 10% 义务教育教师薪级（7~43 级）、未提高 10% 专技薪级与工勤薪级。
 */
export const GRADE_WAGE_TO_NUMBER: ReadonlyMap<number, number> = new Map<number, number>([
  // 提高 10% 专技薪级（7~43 级）
  [660, 7],
  [707, 8],
  [766, 9],
  [825, 10],
  [889, 11],
  [954, 12],
  [1033, 13],
  [1112, 14],
  [1203, 15],
  [1294, 16],
  [1384, 17],
  [1481, 18],
  [1580, 19],
  [1677, 20],
  [1774, 21],
  [1878, 22],
  [1980, 23],
  [2083, 24],
  [2187, 25],
  [2297, 26],
  [2408, 27],
  [2519, 28],
  [2630, 29],
  [2741, 30],
  [2859, 31],
  [2977, 32],
  [3096, 33],
  [3223, 34],
  [3352, 35],
  [3479, 36],
  [3618, 37],
  [3755, 38],
  [3894, 39],
  [4032, 40],
  [4187, 41],
  [4342, 42],
  [4497, 43],
  // 未提高 10% 专技薪级（2025 实报）
  [1427, 19],
  [1515, 20],
  [1603, 21],
  [1882, 24],
  [2375, 29],
  // 工勤薪级（2025 实报）
  [1383, 23],
  [1785, 28],
  [1954, 30],
  [2041, 31],
  [2407, 35],
  [2599, 37]
])

/** 乡镇工作补贴月标准 → 最低对应年限（档次）。 */
export const TOWNSHIP_AMOUNT_TO_YEARS: ReadonlyArray<{ amount: number; years: number }> = [
  { amount: 560, years: 1 },
  { amount: 620, years: 5 },
  { amount: 680, years: 10 },
  { amount: 740, years: 15 },
  { amount: 800, years: 20 },
  { amount: 860, years: 25 },
  { amount: 920, years: 30 },
  { amount: 980, years: 35 },
  { amount: 1040, years: 40 }
]

const CHINESE_NUMERAL_TO_DIGIT: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13
}

const DIGIT_TO_CHINESE_NUMERAL: Record<number, string> = {
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六',
  7: '七',
  8: '八',
  9: '九',
  10: '十',
  11: '十一',
  12: '十二',
  13: '十三'
}

export function normalizeIdCard(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/\s+/g, '')
}

export function normalizePersonName(value: unknown): string {
  return String(value ?? '').replace(/[\s　]+/g, '').trim()
}

export function normalizeHeaderKey(value: unknown): string {
  return String(value ?? '')
    .replace(/[\s\r\n　]+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .trim()
}

export function toMoney(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
  const raw = String(value ?? '').replace(/[,，\s]/g, '').trim()
  if (!raw) return 0
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0
}

export function toOptionalNonNegInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null
    return Math.round(value)
  }
  const cleaned = String(value).replace(/[^\d.-]/g, '').trim()
  if (!cleaned) return null
  const parsed = Number(cleaned)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  return Math.round(parsed)
}

/** 身份证号推导性别。 */
export function deriveGenderFromIdCard(idCard: string): string {
  const clean = normalizeIdCard(idCard)
  if (clean.length === 18) {
    const digit = Number(clean.charAt(16))
    if (Number.isInteger(digit)) return digit % 2 === 1 ? '男' : '女'
  }
  if (clean.length === 15) {
    const digit = Number(clean.charAt(14))
    if (Number.isInteger(digit)) return digit % 2 === 1 ? '男' : '女'
  }
  return ''
}

/** 身份证号推导出生年月（6 位 YYYYMM，符合 2025 官方年报口径）。 */
export function deriveBirthYmFromIdCard(idCard: string): string {
  const clean = normalizeIdCard(idCard)
  if (clean.length === 18 && /^\d{6}/.test(clean.slice(6, 12))) {
    return clean.slice(6, 12)
  }
  if (clean.length === 15 && /^\d{4}/.test(clean.slice(6, 10))) {
    return `19${clean.slice(6, 10)}`
  }
  return ''
}

/** 将各类年月输入统一转为 6 位 YYYYMM（如 202305）。 */
export function normalizeYearMonth6(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}${String(value.getMonth() + 1).padStart(2, '0')}`
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const intVal = Math.trunc(value)
    if (intVal >= 190001 && intVal <= 219912) {
      const m = intVal % 100
      if (m >= 1 && m <= 12) return String(intVal)
    }
    if (intVal >= 19000101 && intVal <= 21991231) {
      const y = Math.floor(intVal / 10000)
      const m = Math.floor((intVal % 10000) / 100)
      if (m >= 1 && m <= 12) return `${y}${String(m).padStart(2, '0')}`
    }
    if (value >= 1900 && value < 2200) {
      const match = /^(\d{4})\.(\d{2})$/.exec(value.toFixed(2))
      if (match) {
        const m = Number(match[2])
        if (m >= 1 && m <= 12) return `${match[1]}${match[2]}`
      }
    }
    if (intVal >= 18264 && intVal <= 73050) {
      const dt = new Date(Date.UTC(1899, 11, 30) + intVal * 86400 * 1000)
      return `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
    }
    return ''
  }
  const raw = String(value).trim()
  if (!raw) return ''
  const sep = /(\d{4})\s*[.\-/年]\s*(\d{1,2})/.exec(raw)
  if (sep) {
    const y = Number(sep[1])
    const m = Number(sep[2])
    if (y >= 1900 && y <= 2199 && m >= 1 && m <= 12) {
      return `${y}${String(m).padStart(2, '0')}`
    }
  }
  const compact = /^(\d{4})(\d{2})(?:\d{2})?$/.exec(raw.replace(/\s+/g, ''))
  if (compact) {
    const y = Number(compact[1])
    const m = Number(compact[2])
    if (y >= 1900 && y <= 2199 && m >= 1 && m <= 12) {
      return `${compact[1]}${compact[2]}`
    }
  }
  return ''
}

/** 标准化官方学历全称（与 2025 事业单位工资年报数据字典一致）。 */
export function normalizeEducationOfficial(value: unknown): string {
  const raw = String(value ?? '').replace(/\s+/g, '').trim()
  if (!raw) return ''
  if (raw.includes('博士')) return '博士研究生'
  if (raw.includes('硕士') || raw === '研究生') return '硕士研究生'
  if (raw.includes('本科')) return '大学本科'
  if (raw.includes('大专') || raw.includes('专科') || raw.includes('大学专')) return '大学专科'
  if (raw.includes('中专') || raw.includes('中等专业') || raw.includes('中师')) return '中专'
  if (raw.includes('高中') || raw.includes('高职')) return '高中'
  if (raw.includes('初中')) return '初中'
  if (raw.includes('小学')) return '小学'
  return raw
}

/** 标准化民族名称（去除空白；单字常见民族自动补“族”，如“汉”→“汉族”）。 */
export function normalizeEthnicity(value: unknown): string {
  const raw = String(value ?? '').replace(/\s+/g, '').trim()
  if (!raw) return ''
  if (raw.endsWith('族')) return raw
  if (/^(汉|回|满|藏|苗|彝|壮|瑶|白|黎|侗|傣|畲|水|羌|土|京|怒|毛南|布依|朝鲜|土家|哈尼|哈萨克|维吾尔|蒙古)$/.test(raw)) {
    return `${raw}族`
  }
  return raw
}

/**
 * 标准化「执行基本工资对应岗位」为官方数据字典格式（如 专技七级、技术工四级、普通工）。
 */
export function normalizePostLevel(value: unknown): string {
  const raw = String(value ?? '').replace(/\s+/g, '').trim()
  if (!raw) return ''
  if (raw.includes('见习') || raw.includes('试用')) return '专技岗见习（试用、初）期'
  if (raw.includes('普通工')) return '普通工'

  const techMatch = /(?:专业技术|专技)(?:岗位|岗)?(十三|十二|十一|十|[一二三四五六七八九]|\d{1,2})级?/.exec(raw)
  if (techMatch) {
    const token = techMatch[1]
    const num = /^\d+$/.test(token) ? Number(token) : CHINESE_NUMERAL_TO_DIGIT[token]
    if (num && DIGIT_TO_CHINESE_NUMERAL[num]) return `专技${DIGIT_TO_CHINESE_NUMERAL[num]}级`
  }

  const workerMatch = /(?:技术工|工勤技能|工勤)(?:岗位|岗)?([一二三四五]|[1-5])级?/.exec(raw)
  if (workerMatch) {
    const token = workerMatch[1]
    const num = /^\d+$/.test(token) ? Number(token) : CHINESE_NUMERAL_TO_DIGIT[token]
    if (num && DIGIT_TO_CHINESE_NUMERAL[num]) return `技术工${DIGIT_TO_CHINESE_NUMERAL[num]}级`
  }

  const manageMatch = /(?:管理)(?:岗位|岗)?(十|[一二三四五六七八九]|\d{1,2})级?/.exec(raw)
  if (manageMatch) {
    const token = manageMatch[1]
    const num = /^\d+$/.test(token) ? Number(token) : CHINESE_NUMERAL_TO_DIGIT[token]
    if (num && DIGIT_TO_CHINESE_NUMERAL[num]) return `管理${DIGIT_TO_CHINESE_NUMERAL[num]}级`
  }

  return raw
}

/** 从「35级」「薪级35」「35」提取纯数字薪级（与 2025 官方报表一致）。 */
export function normalizeGradeNumber(value: unknown): number | '' {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : ''
  }
  const raw = String(value).trim()
  if (!raw) return ''
  const match = /(\d{1,2})/.exec(raw)
  if (!match) return ''
  const num = Number(match[1])
  return num >= 1 && num <= 65 ? num : ''
}

export function lookupPostLevelByAmount(amount: number): string {
  const rounded = Math.round(amount)
  if (rounded <= 0) return ''
  return POST_WAGE_TO_LEVEL.get(rounded) ?? ''
}

export function lookupGradeNumberByAmount(amount: number): number | '' {
  const rounded = Math.round(amount)
  if (rounded <= 0) return ''
  return GRADE_WAGE_TO_NUMBER.get(rounded) ?? ''
}

export function lookupTownshipYearsByAmount(amount: number): number {
  const rounded = Math.round(amount)
  if (rounded <= 0) return 0
  for (const item of TOWNSHIP_AMOUNT_TO_YEARS) {
    if (item.amount === rounded) return item.years
  }
  // 含边远补贴叠加等情况：按不超过该金额的最高档次估算
  let best = 0
  for (const item of TOWNSHIP_AMOUNT_TO_YEARS) {
    if (rounded >= item.amount) best = item.years
  }
  return best
}

/** 非负整数均摊（精确守恒，用于教师课后延时补贴等）。 */
export function distributeNonNegativeAmount(total: number, count: number): number[] {
  if (count <= 0) return []
  const safeTotal = Math.max(0, Math.round(total))
  const base = Math.floor(safeTotal / count)
  const remainder = safeTotal - base * count
  return Array.from({ length: count }, (_, idx) => base + (idx < remainder ? 1 : 0))
}

/**
 * 绩效 + 班主任津贴随机微幅分配（与服务中台口径一致，确保非负且整数精确守恒）。
 * 可传入确定性 `rng` 便于单元测试。
 */
export function distributeAmount(
  total: number,
  count: number,
  rng: () => number = Math.random
): number[] {
  if (count <= 0) return []
  const safeTotal = Math.max(0, Math.round(total))
  if (safeTotal === 0) return Array.from({ length: count }, () => 0)
  if (count === 1) return [safeTotal]

  const avg = Math.floor(safeTotal / count)
  const maxJitter = Math.min(5000, Math.floor(avg * 0.5))
  const values: number[] = []
  let remaining = safeTotal
  for (let i = 0; i < count - 1; i += 1) {
    const jitter = maxJitter > 0
      ? Math.floor(rng() * (maxJitter * 2 + 1)) - maxJitter
      : 0
    const value = Math.max(0, Math.min(remaining, avg + jitter))
    values.push(value)
    remaining -= value
  }
  if (remaining < 0) {
    return distributeNonNegativeAmount(safeTotal, count)
  }
  values.push(remaining)
  return values
}

export type PreviousAnnualReportPerson = {
  name: string
  idCard: string
  gender: string
  ethnicity: string
  birthYm: string
  education: string
  inEstablishment: string
  personnelCategory: string
  discipline: string
  basicResearch: string
  monthsPaid: number | null
  onDutyInDec: string
  workStartYm: string
  townshipYears: number | null
  workingYears: number | null
  nonWorkingSchoolingYears: number | null
  jobTitle: string
  militaryCadre: string
  postLevel: string
  postStartYm: string
  gradeNumber: number | ''
  compulsoryTeacher: string
  raiseTenPercent: string
  fieldWorker: string
  postWage: number
  gradeWage: number
  ruralAllowance: number
  basePerformanceExtra: number
  remark: string
  explanation: string
}

export type ParsedPreviousAnnualReport = {
  format: 'official75' | 'standard42'
  sheetName: string
  detectedYear: number | null
  peopleByIdCard: Map<string, PreviousAnnualReportPerson>
  peopleCount: number
  warnings: string[]
}

export type WorkbookSheetAoa = {
  name: string
  aoa: unknown[][]
}

function findHeaderCol(headerRow: string[], patterns: Array<string | RegExp>): number {
  for (const pat of patterns) {
    const idx = headerRow.findIndex((cell) => {
      if (!cell) return false
      if (typeof pat === 'string') return cell === pat || cell.includes(pat)
      return pat.test(cell)
    })
    if (idx >= 0) return idx
  }
  return -1
}

/**
 * 解析上一年工资年报（自动识别 75 列官方 8-sheet 事业单位表 与 42 列平面标准表）。
 */
export function parsePreviousAnnualReportSheets(
  sheets: WorkbookSheetAoa[],
  fileNameHint = ''
): ParsedPreviousAnnualReport {
  const warnings: string[] = []
  let detectedYear: number | null = null

  // 1) 优先从表头/表名/文件名探测年份
  const fileYearMatch = /(20\d{2})/.exec(fileNameHint)
  if (fileYearMatch) detectedYear = Number(fileYearMatch[1])

  // 2) 查找官方 75 列「事业单位工作人员信息表」
  const officialSheet = sheets.find((s) => s.name.includes('事业单位工作人员信息表'))
  if (officialSheet && officialSheet.aoa.length >= 6) {
    const aoa = officialSheet.aoa
    // 在前 8 行中定位列号行（连续 1, 2, 3, 4, 5）
    let colNumRowIdx = -1
    for (let r = 0; r < Math.min(10, aoa.length); r += 1) {
      const row = aoa[r] ?? []
      const firstFive = [0, 1, 2, 3, 4].map((c) => Number(row[c]))
      if (firstFive[0] === 1 && firstFive[1] === 2 && firstFive[2] === 3 && firstFive[3] === 4 && firstFive[4] === 5) {
        colNumRowIdx = r
        break
      }
    }

    // 检查各表头行中的「2025年度奖励性」提取精确年份
    const headerScanEnd = colNumRowIdx > 0 ? colNumRowIdx : Math.min(6, aoa.length)
    const maxCols = aoa.slice(0, headerScanEnd + 1).reduce((m, row) => Math.max(m, (row ?? []).length), 0)
    const mergedHeaders: string[] = Array.from({ length: maxCols }, (_, col) => {
      const parts: string[] = []
      for (let r = 0; r < headerScanEnd; r += 1) {
        const text = String(aoa[r]?.[col] ?? '').trim()
        if (!text) continue
        const yearMatch = /(20\d{2})年度奖励性/.exec(text.replace(/\s+/g, ''))
        if (yearMatch) detectedYear = Number(yearMatch[1])
        if (!parts.includes(text)) parts.push(text)
      }
      return normalizeHeaderKey(parts.join(''))
    })

    const dataStart = colNumRowIdx >= 0 ? colNumRowIdx + 1 : 6
    const colIdx = {
      name: findHeaderCol(mergedHeaders, ['姓名']),
      idCard: findHeaderCol(mergedHeaders, ['身份证号', '证件号码']),
      gender: findHeaderCol(mergedHeaders, ['性别']),
      ethnicity: findHeaderCol(mergedHeaders, ['民族']),
      birthYm: findHeaderCol(mergedHeaders, ['出生年月']),
      education: findHeaderCol(mergedHeaders, ['学历']),
      inEstablishment: findHeaderCol(mergedHeaders, ['是否在编']),
      personnelCategory: findHeaderCol(mergedHeaders, ['人员类别']),
      discipline: findHeaderCol(mergedHeaders, ['学科门类']),
      basicResearch: findHeaderCol(mergedHeaders, ['是否从事基础研究']),
      monthsPaid: findHeaderCol(mergedHeaders, ['领取工资月数']),
      onDutyInDec: findHeaderCol(mergedHeaders, ['12月份是否在岗']),
      workStartYm: findHeaderCol(mergedHeaders, ['参加工作时间']),
      townshipYears: findHeaderCol(mergedHeaders, ['乡镇工作年限']),
      workingYears: findHeaderCol(mergedHeaders, ['工龄(年)', '工龄']),
      nonWorkingSchoolingYears: findHeaderCol(mergedHeaders, ['不计算工龄的大专以上学龄', '大专以上学龄']),
      jobTitle: findHeaderCol(mergedHeaders, ['职务名称']),
      militaryCadre: findHeaderCol(mergedHeaders, ['是否军转干部']),
      postLevel: findHeaderCol(mergedHeaders, [/^.*执行基本工资对应岗位$/, '执行基本工资对应岗位']),
      postStartYm: findHeaderCol(mergedHeaders, ['聘用起始时间', '岗位聘用起始时间', '岗位聘用时间', '聘用时间']),
      gradeNumber: findHeaderCol(mergedHeaders, ['薪级(含浮动', /^.*薪级$/]),
      compulsoryTeacher: findHeaderCol(mergedHeaders, ['是否属于义务教育教师']),
      raiseTenPercent: findHeaderCol(mergedHeaders, ['是否属于护士或教师']),
      fieldWorker: findHeaderCol(mergedHeaders, ['地质、测绘', '野外工作人员']),
      postWage: findHeaderCol(mergedHeaders, ['岗位工资(试用期工资)', '岗位工资']),
      gradeWage: findHeaderCol(mergedHeaders, ['薪级工资']),
      ruralAllowance: findHeaderCol(mergedHeaders, ['农村学校教师补贴']),
      basePerformanceExtra: findHeaderCol(mergedHeaders, ['基础绩效增核']),
      remark: findHeaderCol(mergedHeaders, ['备注']),
      explanation: findHeaderCol(mergedHeaders, ['说明'])
    }

    // 精确修正 postLevel vs postStartYm、gradeNumber vs gradeWage、workingYears vs nonWorkingSchoolingYears
    if (colIdx.postLevel === colIdx.postStartYm || colIdx.postLevel < 0) {
      colIdx.postLevel = mergedHeaders.findIndex(
        (h) => h.includes('执行基本工资对应岗位') && !h.includes('聘用')
      )
    }
    if (colIdx.workingYears < 0 || mergedHeaders[colIdx.workingYears]?.includes('不计算工龄')) {
      colIdx.workingYears = mergedHeaders.findIndex((h) => h.includes('工龄') && !h.includes('不计算工龄') && !h.includes('教龄'))
    }
    if (colIdx.gradeNumber < 0 || mergedHeaders[colIdx.gradeNumber]?.includes('薪级工资')) {
      colIdx.gradeNumber = mergedHeaders.findIndex((h) => h.includes('薪级') && !h.includes('薪级工资'))
    }

    const peopleByIdCard = extractPeopleFromAoa(aoa, dataStart, colIdx)
    return {
      format: 'official75',
      sheetName: officialSheet.name,
      detectedYear,
      peopleByIdCard,
      peopleCount: peopleByIdCard.size,
      warnings
    }
  }

  // 3) 否则查找 42 列平面年报表
  for (const sheet of sheets) {
    const aoa = sheet.aoa
    for (let r = 0; r < Math.min(8, aoa.length); r += 1) {
      const headers = (aoa[r] ?? []).map(normalizeHeaderKey)
      const nameCol = findHeaderCol(headers, ['姓名'])
      const idCol = findHeaderCol(headers, ['身份证号', '证件号码'])
      if (nameCol < 0 || idCol < 0) continue

      const colIdx = {
        name: nameCol,
        idCard: idCol,
        gender: findHeaderCol(headers, ['性别']),
        ethnicity: findHeaderCol(headers, ['民族']),
        birthYm: findHeaderCol(headers, ['出生年月']),
        education: findHeaderCol(headers, ['学历']),
        inEstablishment: findHeaderCol(headers, ['是否在编']),
        personnelCategory: findHeaderCol(headers, ['人员类别']),
        discipline: findHeaderCol(headers, ['学科门类']),
        basicResearch: findHeaderCol(headers, ['是否从事基础研究']),
        monthsPaid: findHeaderCol(headers, ['领取工资月数']),
        onDutyInDec: findHeaderCol(headers, ['12月份是否在岗']),
        workStartYm: findHeaderCol(headers, ['参加工作时间']),
        townshipYears: findHeaderCol(headers, ['乡镇工作年限']),
        workingYears: headers.findIndex((h) => h.includes('工龄') && !h.includes('不计算工龄') && !h.includes('教龄')),
        nonWorkingSchoolingYears: findHeaderCol(headers, ['不计算工龄的大专以上学龄', '大专以上学龄']),
        jobTitle: findHeaderCol(headers, ['职务名称']),
        militaryCadre: findHeaderCol(headers, ['是否军转干部']),
        postLevel: headers.findIndex((h) => h.includes('执行基本工资对应岗位') && !h.includes('聘用')),
        postStartYm: findHeaderCol(headers, ['聘用起始时间', '岗位聘用时间', '聘用时间']),
        gradeNumber: headers.findIndex((h) => h.includes('薪级') && !h.includes('薪级工资')),
        compulsoryTeacher: findHeaderCol(headers, ['是否属于义务教育教师']),
        raiseTenPercent: findHeaderCol(headers, ['是否属于护士或教师']),
        fieldWorker: findHeaderCol(headers, ['地质、测绘', '野外工作人员']),
        postWage: findHeaderCol(headers, ['岗位工资']),
        gradeWage: findHeaderCol(headers, ['薪级工资']),
        ruralAllowance: findHeaderCol(headers, ['农村学校教师补贴']),
        basePerformanceExtra: findHeaderCol(headers, ['基础绩效增核']),
        remark: findHeaderCol(headers, ['备注']),
        explanation: findHeaderCol(headers, ['说明'])
      }

      const peopleByIdCard = extractPeopleFromAoa(aoa, r + 1, colIdx)
      return {
        format: 'standard42',
        sheetName: sheet.name,
        detectedYear,
        peopleByIdCard,
        peopleCount: peopleByIdCard.size,
        warnings
      }
    }
  }

  throw new Error('无法识别上一年工资年报：未找到含“姓名”“身份证号”的官方 75 列或 42 列工作表')
}

function extractPeopleFromAoa(
  aoa: unknown[][],
  dataStart: number,
  col: Record<string, number>
): Map<string, PreviousAnnualReportPerson> {
  const map = new Map<string, PreviousAnnualReportPerson>()
  const cell = (row: unknown[], key: string): unknown => {
    const idx = col[key]
    return idx !== undefined && idx >= 0 ? row[idx] : ''
  }
  const str = (row: unknown[], key: string): string => String(cell(row, key) ?? '').trim()

  for (let r = dataStart; r < aoa.length; r += 1) {
    const row = aoa[r] ?? []
    const name = normalizePersonName(cell(row, 'name'))
    const idCard = normalizeIdCard(cell(row, 'idCard'))
    if (!name || !idCard || name === '合计' || name === '小计') continue
    if (map.has(idCard)) continue
    map.set(idCard, {
      name,
      idCard,
      gender: str(row, 'gender'),
      ethnicity: normalizeEthnicity(cell(row, 'ethnicity')),
      birthYm: normalizeYearMonth6(cell(row, 'birthYm')),
      education: normalizeEducationOfficial(cell(row, 'education')),
      inEstablishment: str(row, 'inEstablishment'),
      personnelCategory: str(row, 'personnelCategory'),
      discipline: str(row, 'discipline'),
      basicResearch: str(row, 'basicResearch'),
      monthsPaid: toOptionalNonNegInt(cell(row, 'monthsPaid')),
      onDutyInDec: str(row, 'onDutyInDec'),
      workStartYm: normalizeYearMonth6(cell(row, 'workStartYm')),
      townshipYears: toOptionalNonNegInt(cell(row, 'townshipYears')),
      workingYears: toOptionalNonNegInt(cell(row, 'workingYears')),
      nonWorkingSchoolingYears: toOptionalNonNegInt(cell(row, 'nonWorkingSchoolingYears')),
      jobTitle: str(row, 'jobTitle'),
      militaryCadre: str(row, 'militaryCadre'),
      postLevel: normalizePostLevel(cell(row, 'postLevel')),
      postStartYm: normalizeYearMonth6(cell(row, 'postStartYm')),
      gradeNumber: normalizeGradeNumber(cell(row, 'gradeNumber')),
      compulsoryTeacher: str(row, 'compulsoryTeacher'),
      raiseTenPercent: str(row, 'raiseTenPercent'),
      fieldWorker: str(row, 'fieldWorker'),
      postWage: toMoney(cell(row, 'postWage')),
      gradeWage: toMoney(cell(row, 'gradeWage')),
      ruralAllowance: toMoney(cell(row, 'ruralAllowance')),
      basePerformanceExtra: toMoney(cell(row, 'basePerformanceExtra')),
      remark: str(row, 'remark'),
      explanation: str(row, 'explanation')
    })
  }
  return map
}

export type AnnualReportBasePerson = {
  name: string
  idCard: string
  departmentSequence?: number
  postWage: number
  gradeWage: number
  postAllowance: number
  livingAllowance: number
  teachingAllowance: number
  townshipAllowance: number
  housingFund: number
  housingSubsidy: number
  transportAllowance: number
  officialCarAllowance: number
  basePerformanceExtra?: number
  ruralAllowance?: number
}

export type AnnualReportTownshipInfo = {
  idCard: string
  name: string
  workStartYm: string
  workingYears: number | null
  townshipYears: number | null
}

export type AnnualReportBriefPerson = {
  name: string
  rank: string
  workStartYm: string
  appointmentYm: string
  levelGrade: string
  education?: string
  workingYears?: number | null
  schoolingYears?: number | null
  postWage: number
  gradeWage: number
}

export type BuildAnnualReportInput = {
  year: number
  basePeople: AnnualReportBasePerson[]
  totalPerformance: number
  totalHeadTeacher: number
  totalOvertime: number
  defaultCompulsoryEdu: '是' | '否'
  defaultRaiseTen: '是' | '否'
  defaultRuralAllowance: number
  previousReport?: ParsedPreviousAnnualReport
  townshipRecords?: AnnualReportTownshipInfo[]
  briefRecords?: AnnualReportBriefPerson[]
  rng?: () => number
}

export type BuildAnnualReportResult = {
  rows: AnnualReportRow[]
  inheritedCount: number
  newOrUnmatchedCount: number
  rowsWithMissingFields: number
  warnings: string[]
}

export function getAnnualReportRowMissingFields(row: AnnualReportRow): AnnualReportColumnName[] {
  const missing: AnnualReportColumnName[] = []
  for (const col of ANNUAL_REPORT_REQUIRED_HR_COLUMNS) {
    const val = row[col]
    if (val === '' || val === null || val === undefined) {
      missing.push(col)
    }
  }
  return missing
}

/**
 * 构建工资年报 42 列明细：
 * - 上年年报为可选参考；未提供时仍完整生成，并尽可能用本地「乡镇补贴」表、调资简表与 2025 工资反查表补齐；
 * - 仍无法推断的人事静态字段（民族、学历、聘用起始时间等）留空供前端高亮人工补充。
 */
export function buildPayrollAnnualReportRows(input: BuildAnnualReportInput): BuildAnnualReportResult {
  const warnings: string[] = []
  const people = [...input.basePeople].sort((a, b) => {
    const seqA = a.departmentSequence ?? Number.MAX_SAFE_INTEGER
    const seqB = b.departmentSequence ?? Number.MAX_SAFE_INTEGER
    if (seqA !== seqB) return seqA - seqB
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  if (people.length === 0) {
    return {
      rows: [],
      inheritedCount: 0,
      newOrUnmatchedCount: 0,
      rowsWithMissingFields: 0,
      warnings: ['基准月份没有符合条件的在职人员记录']
    }
  }

  // 构建乡镇补贴本地索引（证件号优先，唯一姓名兜底）
  const townshipById = new Map<string, AnnualReportTownshipInfo>()
  const townshipByName = new Map<string, AnnualReportTownshipInfo[]>()
  for (const rec of input.townshipRecords ?? []) {
    const id = normalizeIdCard(rec.idCard)
    if (id) townshipById.set(id, rec)
    const nm = normalizePersonName(rec.name)
    if (nm) {
      const list = townshipByName.get(nm) ?? []
      list.push(rec)
      townshipByName.set(nm, list)
    }
  }

  // 构建调资简表唯一姓名索引
  const briefByName = new Map<string, AnnualReportBriefPerson[]>()
  for (const rec of input.briefRecords ?? []) {
    const nm = normalizePersonName(rec.name)
    if (!nm) continue
    const list = briefByName.get(nm) ?? []
    list.push(rec)
    briefByName.set(nm, list)
  }

  const prevMap = input.previousReport?.peopleByIdCard
  const prevYear = input.previousReport?.detectedYear ?? (input.previousReport ? input.year - 1 : null)
  const yearDiff = prevYear !== null ? Math.max(0, input.year - prevYear) : 1

  if (!input.previousReport) {
    warnings.push('未提供上一年工资年报参考：已按基准月工资表 + 岗位/薪级反查表 + 本地乡镇补贴表生成，民族/学历/聘用起始时间等空缺项请核对后手动补充。')
  } else if (prevYear !== null && yearDiff > 0) {
    warnings.push(`已参考 ${prevYear} 年工资年报（${input.previousReport.peopleCount} 人）：静态人事字段沿用，工龄与非零乡镇工作年限自动 +${yearDiff} 年。`)
  }

  const perfList = distributeAmount(
    toMoney(input.totalPerformance) + toMoney(input.totalHeadTeacher),
    people.length,
    input.rng
  )
  const overtimeList = distributeNonNegativeAmount(toMoney(input.totalOvertime), people.length)

  let inheritedCount = 0
  let newOrUnmatchedCount = 0
  let rowsWithMissingFields = 0

  const rows: AnnualReportRow[] = people.map((person, index) => {
    const idCard = normalizeIdCard(person.idCard)
    const name = normalizePersonName(person.name)
    const prev = prevMap?.get(idCard)
    if (prev) inheritedCount += 1
    else newOrUnmatchedCount += 1

    const townshipRec =
      townshipById.get(idCard) ??
      ((townshipByName.get(name)?.length ?? 0) === 1 ? townshipByName.get(name)![0] : undefined)

    const briefCandidates = briefByName.get(name) ?? []
    const briefRec = briefCandidates.length === 1 ? briefCandidates[0] : undefined

    const gender = prev?.gender || deriveGenderFromIdCard(idCard)
    const birthYm = prev?.birthYm || deriveBirthYmFromIdCard(idCard)
    const ethnicity = prev?.ethnicity || ''
    const education = prev?.education || normalizeEducationOfficial(briefRec?.education) || ''
    const inEstablishment = prev?.inEstablishment || '在编'
    const personnelCategory = prev?.personnelCategory || '专技'
    const discipline = prev?.discipline || ''
    const basicResearch = prev?.basicResearch || '否'
    const monthsPaid = prev?.monthsPaid ?? 12
    const onDutyInDec = prev?.onDutyInDec || '是'

    // 参加工作时间：上年年报 > 调资简表 > 本地乡镇补贴表
    const workStartYm =
      prev?.workStartYm ||
      normalizeYearMonth6(briefRec?.workStartYm) ||
      normalizeYearMonth6(townshipRec?.workStartYm) ||
      ''

    // 乡镇工作年限：本地乡镇补贴表 > 上年年报(>0 自动 +yearDiff，=0 保持 0) > 按乡镇补贴金额反查
    let townshipYears: number
    if (townshipRec?.townshipYears !== null && townshipRec?.townshipYears !== undefined && townshipRec.townshipYears > 0) {
      townshipYears = townshipRec.townshipYears
    } else if (prev && prev.townshipYears !== null) {
      if (prev.townshipYears > 0) townshipYears = prev.townshipYears + yearDiff
      else townshipYears = person.townshipAllowance > 0 ? lookupTownshipYearsByAmount(person.townshipAllowance) : 0
    } else {
      townshipYears = lookupTownshipYearsByAmount(person.townshipAllowance)
    }

    // 工龄：上年年报 (+yearDiff) > 调资简表 > 本地乡镇补贴表 > 按参加工作时间推算
    let workingYears: number | ''
    if (prev && prev.workingYears !== null) {
      workingYears = prev.workingYears + yearDiff
    } else if (briefRec?.workingYears !== null && briefRec?.workingYears !== undefined) {
      workingYears = briefRec.workingYears
    } else if (townshipRec?.workingYears !== null && townshipRec?.workingYears !== undefined) {
      workingYears = townshipRec.workingYears
    } else if (workStartYm.length === 6) {
      const startYear = Number(workStartYm.slice(0, 4))
      workingYears = startYear >= 1950 && startYear <= input.year ? Math.max(1, input.year - startYear + 1) : ''
    } else {
      workingYears = ''
    }

    const nonWorkingSchoolingYears: number | '' =
      prev?.nonWorkingSchoolingYears ??
      (briefRec?.schoolingYears !== null && briefRec?.schoolingYears !== undefined ? briefRec.schoolingYears : 0)

    const jobTitle = prev?.jobTitle || ''
    const militaryCadre = prev?.militaryCadre || '否'

    // 执行基本工资对应岗位：当前实发岗位工资反查 > 调资简表职级 > 上年年报岗位
    const postFromAmount = lookupPostLevelByAmount(person.postWage)
    const postFromBrief = normalizePostLevel(briefRec?.rank)
    const postLevel = postFromAmount || postFromBrief || prev?.postLevel || ''

    // 岗位聘用起始时间：若岗位发生变化且简表有任职时间则取简表，否则沿用上年或取简表
    const postChanged = Boolean(prev?.postLevel && postLevel && prev.postLevel !== postLevel)
    const postStartYm =
      (postChanged ? normalizeYearMonth6(briefRec?.appointmentYm) : '') ||
      prev?.postStartYm ||
      normalizeYearMonth6(briefRec?.appointmentYm) ||
      ''

    // 薪级（纯数字）：当前实发薪级工资反查 > 简表级别档次 > 上年薪级（仅当薪级工资未变时沿用）
    const gradeFromAmount = lookupGradeNumberByAmount(person.gradeWage)
    const gradeFromBrief = normalizeGradeNumber(briefRec?.levelGrade)
    const gradeNumber: number | '' =
      gradeFromAmount !== ''
        ? gradeFromAmount
        : gradeFromBrief !== ''
          ? gradeFromBrief
          : prev && prev.gradeNumber !== '' && Math.round(prev.gradeWage) === Math.round(person.gradeWage)
            ? prev.gradeNumber
            : ''

    const compulsoryTeacher = prev?.compulsoryTeacher || input.defaultCompulsoryEdu
    const raiseTenPercent = prev?.raiseTenPercent || input.defaultRaiseTen
    const fieldWorker = prev?.fieldWorker || '否'

    const teachingAllowanceAmt = toMoney(person.teachingAllowance)
    const ruralAllowance =
      person.ruralAllowance && person.ruralAllowance > 0
        ? toMoney(person.ruralAllowance)
        : prev && prev.ruralAllowance > 0
          ? toMoney(prev.ruralAllowance)
          : toMoney(input.defaultRuralAllowance)

    const basePerformanceExtra =
      person.basePerformanceExtra && person.basePerformanceExtra > 0
        ? toMoney(person.basePerformanceExtra)
        : prev && prev.basePerformanceExtra > 0
          ? toMoney(prev.basePerformanceExtra)
          : 0

    const row: AnnualReportRow = {
      序号: index + 1,
      姓名: name,
      身份证号: idCard,
      性别: gender,
      民族: ethnicity,
      出生年月: birthYm,
      学历: education,
      是否在编: inEstablishment,
      人员类别: personnelCategory,
      '学科门类(选填)': discipline,
      是否从事基础研究: basicResearch,
      领取工资月数: monthsPaid,
      '12月份是否在岗': onDutyInDec,
      参加工作时间: workStartYm,
      '乡镇工作年限（年）': townshipYears,
      '工龄（年）': workingYears,
      '不计算工龄的大专以上学龄（年）': nonWorkingSchoolingYears,
      职务名称: jobTitle,
      是否军转干部: militaryCadre,
      执行基本工资对应岗位: postLevel,
      执行基本工资对应岗位聘用起始时间: postStartYm,
      '薪级（含浮动薪级和浮动改固定薪级）': gradeNumber,
      是否属于义务教育教师: compulsoryTeacher,
      '是否属于护士或教师（基本工资提高10%）': raiseTenPercent,
      '是否属于地质、测绘行业野外工作人员': fieldWorker,
      '岗位工资（试用期工资）': toMoney(person.postWage),
      薪级工资: toMoney(person.gradeWage),
      岗位津贴: toMoney(person.postAllowance),
      生活补贴: toMoney(person.livingAllowance),
      农村学校教师补贴: ruralAllowance,
      基础绩效增核: basePerformanceExtra,
      奖励性绩效工资: perfList[index] ?? 0,
      教龄津贴: teachingAllowanceAmt > 0 ? '教龄津贴' : '',
      教龄津贴金额: teachingAllowanceAmt,
      '乡镇工作补贴（元/月）': toMoney(person.townshipAllowance),
      '教师课后延时补贴（元/年）': overtimeList[index] ?? 0,
      '单位缴存的住房公积金（元/月）': toMoney(person.housingFund),
      '住房补贴（元/月）': toMoney(person.housingSubsidy),
      '上下班交通费补贴（元/月）': toMoney(person.transportAllowance),
      '公务用车改革补贴（元/月）': toMoney(person.officialCarAllowance),
      备注: prev?.remark || '',
      说明: prev?.explanation || ''
    }

    if (getAnnualReportRowMissingFields(row).length > 0) {
      rowsWithMissingFields += 1
    }
    return row
  })

  if (rowsWithMissingFields > 0) {
    warnings.push(`有 ${rowsWithMissingFields} 人存在待补充项（如民族、学历、聘用起始时间或未命中反查表的岗位/薪级），已高亮标注，可在页面直接编辑后保存。`)
  }

  return {
    rows,
    inheritedCount,
    newOrUnmatchedCount,
    rowsWithMissingFields,
    warnings
  }
}

/** 清理并标准化保存的 42 列行数据（保留精确列序、修正序号与数值格式）。 */
export function sanitizeAnnualReportRows(rows: Array<Record<string, unknown>>): AnnualReportRow[] {
  return rows.map((raw, index) => {
    const out = {} as AnnualReportRow
    for (const col of ANNUAL_REPORT_COLUMNS) {
      if (col === '序号') {
        out[col] = index + 1
        continue
      }
      const val = raw[col]
      if (col === '身份证号') {
        out[col] = normalizeIdCard(val)
      } else if (col === '出生年月' || col === '参加工作时间' || col === '执行基本工资对应岗位聘用起始时间') {
        const ym = normalizeYearMonth6(val)
        out[col] = ym || String(val ?? '').trim()
      } else if (col === '学历') {
        out[col] = normalizeEducationOfficial(val)
      } else if (col === '民族') {
        out[col] = normalizeEthnicity(val)
      } else if (col === '执行基本工资对应岗位') {
        out[col] = normalizePostLevel(val)
      } else if (col === '薪级（含浮动薪级和浮动改固定薪级）') {
        out[col] = normalizeGradeNumber(val)
      } else if (col === '工龄（年）' || col === '不计算工龄的大专以上学龄（年）') {
        const parsed = toOptionalNonNegInt(val)
        out[col] = parsed === null ? '' : parsed
      } else if (col === '领取工资月数' || col === '乡镇工作年限（年）') {
        const parsed = toOptionalNonNegInt(val)
        out[col] = parsed === null ? 0 : parsed
      } else if (ANNUAL_REPORT_NUMERIC_COLUMNS.has(col)) {
        out[col] = toMoney(val)
      } else {
        out[col] = String(val ?? '').trim()
      }
    }
    // 联动教龄津贴标记
    const teachingAmt = toMoney(out['教龄津贴金额'])
    out['教龄津贴'] = teachingAmt > 0 ? '教龄津贴' : ''
    return out
  })
}
