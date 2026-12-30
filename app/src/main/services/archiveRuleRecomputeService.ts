import type { Database } from 'better-sqlite3'
import type {
  ArchiveDocumentMetadata,
  ArchivePageOcrLayoutMeta,
  ArchiveRecomputeRulesInput,
  ArchiveRecomputeRulesResult
} from '../../shared/archiveTypes'
import { checkArchiveArithmetic } from '../../shared/archiveArithmetic'
import { calibrateArchiveSalaryRow } from '../../shared/officialSalaryStandards'
import { autoMatchArchivePageRows, loadPageRowDecisions } from './archiveAutoMatchService'
import {
  classifyOcrRows,
  reuseAdjacentVerifiedHeadings,
  reuseBatchVerifiedHeadings,
  type ArchiveOcrWorkerPayload
} from './archiveOcrService'
import {
  confirmArchiveBinding,
  getArchivePageDetail,
  getArchiveUnitStandardName,
  recordArchiveOcrRun,
  revokeArchiveBinding,
  saveArchiveReviewRevision
} from './archiveService'

const AUTO_REVIEWER_RE = /^OCR(?:标准双向|双重算式)核验/
const UNKNOWN_COL_RE = /^列\d+$/
const EDU_RE =
  /^(?:(?:大学)?本科(?:学士|学位)?|(?:大学)?专科|大专|中专|中师|高中|职高|技校|硕士(?:研究生|学位)?|博士(?:研究生|学位)?|学士学位|研究生|初中|小学)$/
const NON_NAME_RE =
  /姓名|性别|序号|人员|编号|工号|工作|学历|本科|大专|中专|高中|硕士|博士|专技|管理|工勤|合计|小计|总计|工资|薪级|岗位|津贴|补贴|合格|优秀/
const DATE_YM_RE = /^(?:19|20)\d{2}[.\-/年]\d{1,2}月?$/
const SALARY_LEAF_SET = new Set([
  '小计',
  '岗位等级',
  '岗位工资',
  '薪级',
  '薪级工资',
  '见习工资',
  '义教津贴',
  '义教津贴1',
  '义教津贴2',
  '义教补贴',
  '岗位津贴',
  '生活补贴'
])
const REPEATED_SALARY_ROLES = ['岗位工资', '薪级工资', '薪级', '岗位等级', '小计'] as const
const AMOUNT_ROLES = new Set([
  '岗位工资',
  '薪级工资',
  '见习工资',
  '试用工资',
  '义教津贴',
  '义教津贴1',
  '义教津贴2',
  '义教补贴',
  '岗位津贴',
  '生活补贴'
])

function normCell(t: unknown): string {
  return String(t ?? '')
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
}

function isBlankOrDash(v: string): boolean {
  return !v || v === '-' || v === '--' || v === '—'
}

function numVal(s: unknown): number | null {
  const cleaned = normCell(s).replace(/,/g, '')
  if (cleaned === '-' || cleaned === '--' || cleaned === '—') return 0
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

function normYm(s: unknown): string {
  const m = /^((?:19|20)\d{2})[.\-/年](\d{1,2})月?$/.exec(normCell(s))
  if (!m) return ''
  const mm = Number(m[2])
  return mm >= 1 && mm <= 12 ? `${m[1]}-${String(mm).padStart(2, '0')}` : ''
}

function isNonDataRow(row: readonly string[], idx = 0, totalRows = 0): boolean {
  const cells = row.map(normCell)
  if (cells.length === 0) return true
  const isBlankOrNoise = (v: string) => !v || /^[-—–_－=~·•.,!！|]+$/.test(v)
  if (cells.every(isBlankOrNoise)) return true
  if (/^\d{1,4}$/.test(cells[0])) {
    const restSubstantive = cells
      .slice(1)
      .filter((v) => !(isBlankOrNoise(v) || (v.length === 1 && !/[\u4e00-\u9fff0-9]/.test(v))))
    if (
      restSubstantive.length === 0 ||
      (restSubstantive.length === 1 && restSubstantive[0].length === 1 && !/[\u4e00-\u9fff]/.test(restSubstantive[0]))
    ) {
      return true
    }
  }
  if (
    cells.length >= 8 &&
    cells.filter((v, j) => v === String(j + 1)).length >= Math.max(6, Math.floor(cells.length / 2))
  ) {
    return true
  }
  const head4 = cells.slice(0, 4).join('')
  if (/(?:本页|页)?(?:小计|合计|总计|累计)/.test(head4)) return true
  if (cells.slice(0, 4).includes('姓名') && cells.some((c) => /岗位工资|薪级工资|人员编号/.test(c))) return true
  const hasIdMarker = cells.some(
    (v) =>
      /^[男女]$/.test(v) ||
      DATE_YM_RE.test(v) ||
      /专技|专业技术|管理|工勤|技术工|普通工|见习|试用|本科|大专|硕士|博士|中专|高中|\d{1,2}级/.test(v)
  )
  if (!hasIdMarker && cells.slice(0, 3).some((v) => v === '计')) return true
  if (totalRows >= 3 && idx >= totalRows - 2 && !hasIdMarker && !/^\d{1,4}$/.test(cells[0])) {
    const largeNums = cells.slice(4).filter((v) => /^\d{4,7}(?:\.\d{1,2})?$/.test(v.replace(/,/g, ''))).length
    if (largeNums >= 2) return true
  }
  return false
}

/**
 * 若旧 OCR 结果因表头分隔受上年考核、不对称义教津贴或单边缺失小计干扰而未加「变动前/变动后」前缀，
 * 仅在存在唯一确定性切分且左右薪资块严格无冲突时执行切分。
 */
export function splitUnprefixedSalaryHeadings(headings: readonly string[]): string[] {
  if (headings.some((h) => h.startsWith('变动前') || h.startsWith('变动后'))) {
    return [...headings]
  }
  const parsed = headings.map((h) => (UNKNOWN_COL_RE.test(h) ? '' : normCell(h)))
  const salaryIds = parsed.map((v, i) => (SALARY_LEAF_SET.has(v) ? i : -1)).filter((i) => i >= 0)
  if (salaryIds.length < 4) return [...headings]

  let start = salaryIds[0]
  while (
    start < parsed.length &&
    (!SALARY_LEAF_SET.has(parsed[start]) ||
      ((parsed[start] === '岗位等级' || parsed[start] === '薪级') &&
        parsed.filter((v) => v === parsed[start]).length === 1))
  ) {
    start += 1
  }
  const end = salaryIds[salaryIds.length - 1] + 1
  const subtotalIds = parsed
    .map((v, i) => (i >= start && i < end && v === '小计' ? i : -1))
    .filter((i) => i >= 0)

  const repPairs = REPEATED_SALARY_ROLES.map((role) =>
    parsed.map((v, i) => (v === role ? i : -1)).filter((i) => i >= 0)
  )
  if (repPairs.some((ids) => ids.length > 2)) return [...headings]

  let cut = -1
  if (subtotalIds.length === 2 && subtotalIds[0] === start) {
    cut = subtotalIds[1]
  } else if (subtotalIds.length === 1) {
    const strides = new Set(repPairs.filter((ids) => ids.length === 2).map((ids) => ids[1] - ids[0]))
    const uniqueStride = strides.size === 1 ? [...strides][0] : 0
    if (uniqueStride >= 3) {
      const s = subtotalIds[0]
      const firsts = repPairs.filter((ids) => ids.length === 2).map((ids) => ids[0])
      const seconds = repPairs.filter((ids) => ids.length === 2).map((ids) => ids[1])
      const minFirst = firsts.length ? Math.min(...firsts) : end
      const maxFirst = firsts.length ? Math.max(...firsts) : -1
      const minSecond = seconds.length ? Math.min(...seconds) : end
      if (s < minFirst && s + uniqueStride <= minSecond && s + uniqueStride < parsed.length && parsed[s + uniqueStride] === '') {
        cut = s + uniqueStride
      } else if (maxFirst < s && s <= minSecond && s - uniqueStride >= 0 && parsed[s - uniqueStride] === '') {
        cut = s
      }
    }
  }
  if (cut <= start || cut >= end) return [...headings]

  for (const ids of repPairs) {
    if (ids.length === 2 && !(ids[0] < cut && cut <= ids[1])) return [...headings]
  }

  const adjParsed = [...parsed]
  const leftYj = adjParsed
    .map((v, i) => (i >= start && i < cut && v === '义教津贴' ? i : -1))
    .filter((i) => i >= 0)
  const rightYj = adjParsed
    .map((v, i) => (i >= cut && i < end && v === '义教津贴' ? i : -1))
    .filter((i) => i >= 0)
  if (leftYj.length === 2 && leftYj[1] === leftYj[0] + 1) {
    if (rightYj.length === 2 && rightYj[1] === rightYj[0] + 1) {
      adjParsed[leftYj[0]] = '义教津贴1'
      adjParsed[leftYj[1]] = '义教津贴2'
      adjParsed[rightYj[0]] = '义教津贴1'
      adjParsed[rightYj[1]] = '义教津贴2'
    } else if (rightYj.length === 1) {
      const off = rightYj[0] - cut
      if (off === leftYj[0] - start) {
        adjParsed[leftYj[0]] = '义教津贴1'
        adjParsed[leftYj[1]] = '义教津贴2'
        adjParsed[rightYj[0]] = '义教津贴1'
      } else if (off === leftYj[1] - start) {
        adjParsed[leftYj[0]] = '义教津贴1'
        adjParsed[leftYj[1]] = '义教津贴2'
        adjParsed[rightYj[0]] = '义教津贴2'
      }
    } else if (rightYj.length === 0) {
      adjParsed[leftYj[0]] = '义教津贴1'
      adjParsed[leftYj[1]] = '义教津贴2'
    }
  } else if (rightYj.length === 2 && rightYj[1] === rightYj[0] + 1) {
    if (leftYj.length === 1) {
      const off = leftYj[0] - start
      if (off === rightYj[0] - cut) {
        adjParsed[rightYj[0]] = '义教津贴1'
        adjParsed[rightYj[1]] = '义教津贴2'
        adjParsed[leftYj[0]] = '义教津贴1'
      } else if (off === rightYj[1] - cut) {
        adjParsed[rightYj[0]] = '义教津贴1'
        adjParsed[rightYj[1]] = '义教津贴2'
        adjParsed[leftYj[0]] = '义教津贴2'
      }
    } else if (leftYj.length === 0) {
      adjParsed[rightYj[0]] = '义教津贴1'
      adjParsed[rightYj[1]] = '义教津贴2'
    }
  }

  const left = adjParsed.slice(start, cut).filter((v) => SALARY_LEAF_SET.has(v))
  const right = adjParsed.slice(cut, end).filter((v) => SALARY_LEAF_SET.has(v))
  const hasCore = (side: string[]) => side.some((v) => v === '岗位工资' || v === '薪级工资' || v === '见习工资')
  if (!hasCore(left) || !hasCore(right)) return [...headings]
  if (new Set(left).size !== left.length || new Set(right).size !== right.length) return [...headings]

  return adjParsed.map((v, i) =>
    i >= start && i < end && SALARY_LEAF_SET.has(v) ? `${i < cut ? '变动前' : '变动后'}${v}` : headings[i]
  )
}

/**
 * 纯规则表头空位补全（与 scripts/archive-ocr/document_meta.py 的 fill_header_gaps 同口径），
 * 不重跑 OCR，仅依据已落库的网格列值与行内算术恒等式回填缺失列名。
 */
export function fillStoredHeaderGaps(
  headings: readonly string[],
  rawRows: readonly (readonly string[])[],
  changeType = '',
  backpayEndYm = ''
): { headings: string[]; allFilled: boolean } {
  const fields = splitUnprefixedSalaryHeadings(headings)
  const dataRows = rawRows.filter((r, idx) => r.length === fields.length && !isNonDataRow(r, idx, rawRows.length))
  if (dataRows.length === 0) {
    return { headings: fields, allFilled: fields.every((f) => !UNKNOWN_COL_RE.test(f)) }
  }
  const hasSalaryPrefix = fields.some((f) => f.startsWith('变动前') || f.startsWith('变动后'))
  if (!hasSalaryPrefix) {
    return { headings: fields, allFilled: false }
  }

  const initialKnown = fields.filter((f) => !UNKNOWN_COL_RE.test(f)).length
  const singleRowOk =
    dataRows.length === 1 &&
    initialKnown >= Math.max(8, Math.floor(fields.length * 0.65)) &&
    fields.includes('变动前小计') &&
    fields.includes('变动后小计')
  const minReq = singleRowOk ? 1 : 2

  for (let pass = 0; pass < fields.length; pass += 1) {
    let changed = false

    for (let i = 0; i < fields.length; i += 1) {
      if (!UNKNOWN_COL_RE.test(fields[i])) continue
      const values = dataRows.map((r) => normCell(r[i])).filter((v) => !isBlankOrDash(v))
      const prev = i > 0 ? fields[i - 1] : ''
      const nxt = i + 1 < fields.length ? fields[i + 1] : ''
      const nxt2 = i + 2 < fields.length ? fields[i + 2] : ''
      if (prev === '工作年限' && nxt === '最高学历' && !fields.includes('应计学龄') && dataRows.length >= minReq) {
        if (values.length === 0 || values.filter((v) => /^\d{1,2}年?$|^年$/.test(v)).length / values.length >= 0.75) {
          fields[i] = '应计学龄'
          changed = true
          continue
        }
      }
      if (values.length < minReq) continue
      const mostly = (re: RegExp) => values.filter((v) => re.test(v)).length / values.length >= 0.85

      let assigned = ''
      if (i === 0 && (nxt === '人员编号' || (UNKNOWN_COL_RE.test(nxt) && nxt2 === '姓名')) && mostly(/^\d{1,4}$/)) {
        const nums = values.filter((v) => /^\d+$/.test(v)).map((v) => Number(v))
        if (
          (nums.length >= 2 && nums.every((n, idx) => idx === 0 || (n - nums[idx - 1] > 0 && n - nums[idx - 1] <= 2))) ||
          (minReq === 1 && nums.length === 1 && nums[0] >= 1 && nums[0] <= 999)
        ) {
          assigned = '序号'
        }
      } else if (i <= 1 && nxt === '姓名' && !fields.includes('人员编号') && mostly(/^[A-Za-z]?\d{3,10}$/)) {
        assigned = '人员编号'
      } else if (
        i <= 3 &&
        !fields.includes('姓名') &&
        ((prev === '人员编号' &&
          (nxt === '性别' ||
            nxt === '工作时间' ||
            (UNKNOWN_COL_RE.test(nxt) && (nxt2 === '工作时间' || nxt2 === '工作年限' || nxt2 === '列5')))) ||
          (UNKNOWN_COL_RE.test(prev) && (nxt === '性别' || nxt === '工作时间'))) &&
        mostly(/^[\u3400-\u9fff·]{2,4}$/) &&
        !values.some((v) => NON_NAME_RE.test(v))
      ) {
        assigned = '姓名'
      } else if (prev === '姓名' && !fields.includes('性别') && mostly(/^[男女]$/)) {
        assigned = '性别'
      } else if ((prev === '姓名' || prev === '性别') && !fields.includes('工作时间') && mostly(DATE_YM_RE)) {
        assigned = '工作时间'
      } else if (
        !fields.includes('最高学历') &&
        (['工作年限', '应计学龄', '工作时间', '性别'].includes(prev) ||
          ['岗位', '岗位等级', '教护龄', '提高10%', '工作年限', '应计学龄'].includes(nxt) ||
          nxt.startsWith('变动前')) &&
        mostly(EDU_RE)
      ) {
        assigned = '最高学历'
      } else if (
        (prev === '工作时间' || prev === '最高学历') &&
        !fields.includes('工作年限') &&
        (nxt === '应计学龄' ||
          nxt === '最高学历' ||
          (UNKNOWN_COL_RE.test(nxt) && ['最高学历', '岗位', '岗位等级', '工作间断'].includes(nxt2))) &&
        mostly(/^\d{1,2}年?$/)
      ) {
        assigned = changeType === 'probation_regular' && nxt === '最高学历' && !fields.includes('应计学龄') ? '应计学龄' : '工作年限'
      } else if (
        prev === '工作年限' &&
        !fields.includes('应计学龄') &&
        (['最高学历', '岗位', '岗位等级', '教护龄', '工作间断'].includes(nxt) || nxt.startsWith('变动前')) &&
        mostly(/^\d{1,2}年?$/)
      ) {
        assigned = '应计学龄'
      }

      if (assigned) {
        fields[i] = assigned
        changed = true
      }
    }

    // 修复父表头「岗位工资」落到等级列且右侧「金额」漏识为 列N 的错位对
    for (const sidePrefix of ['变动前', '变动后'] as const) {
      const pw = sidePrefix + '岗位工资'
      const pr = sidePrefix + '岗位等级'
      const pi = fields.indexOf(pw)
      if (pi >= 0 && !fields.includes(pr) && pi + 1 < fields.length && UNKNOWN_COL_RE.test(fields[pi + 1])) {
        const rvals = dataRows.map((r) => normCell(r[pi])).filter((v) => !isBlankOrDash(v))
        const avals = dataRows.map((r) => normCell(r[pi + 1])).filter((v) => !isBlankOrDash(v))
        if (rvals.length >= minReq && avals.length >= minReq) {
          const rankOk =
            rvals.filter((v) => /专技|专业技术|管理|工勤|技术工|普通工|职员|见习|试用/.test(v)).length / rvals.length >= 0.85
          const amtOk =
            avals.filter((v) => /^\d{3,5}(?:\.\d{1,2})?$/.test(v.replace(/,/g, ''))).length / avals.length >= 0.85
          if (rankOk && amtOk) {
            fields[pi] = pr
            fields[pi + 1] = pw
            changed = true
          }
        }
      }
    }

    // 单边缺失小计回填（需同时满足重复列固定步长 + 行内分项求和恒等式）
    let preSub = fields.indexOf('变动前小计')
    let postSub = fields.indexOf('变动后小计')
    if ((preSub >= 0) !== (postSub >= 0)) {
      const pairStrides: number[] = []
      for (const role of ['岗位等级', '岗位工资', '薪级', '薪级工资', '见习工资', '义教津贴', '义教津贴1', '义教津贴2', '义教补贴']) {
        const iPre = fields.indexOf('变动前' + role)
        const iPost = fields.indexOf('变动后' + role)
        if (iPre >= 0 && iPost > iPre) pairStrides.push(iPost - iPre)
      }
      if (pairStrides.length >= 2 && new Set(pairStrides).size === 1 && pairStrides[0] >= 3) {
        const stride = pairStrides[0]
        const targetSide = preSub >= 0 ? '变动后' : '变动前'
        const otherSide = preSub >= 0 ? '变动前' : '变动后'
        const mirrorDelta = preSub >= 0 ? -stride : stride
        const cand = preSub >= 0 ? preSub + stride : postSub - stride
        if (cand >= 0 && cand < fields.length && UNKNOWN_COL_RE.test(fields[cand])) {
          const sideEnd = Math.min(fields.length, cand + stride)
          const sideAmtCols: number[] = []
          for (let j = cand + 1; j < sideEnd; j += 1) {
            const f = fields[j]
            if (f.startsWith(targetSide) && AMOUNT_ROLES.has(f.slice(3))) {
              sideAmtCols.push(j)
            } else if (UNKNOWN_COL_RE.test(f)) {
              const mj = j + mirrorDelta
              const mf = mj >= 0 && mj < fields.length ? fields[mj] : ''
              if (mf.startsWith(otherSide) && AMOUNT_ROLES.has(mf.slice(3))) {
                sideAmtCols.push(j)
              }
            }
          }
          if (sideAmtCols.length >= 2) {
            const di = fields.indexOf('月增资额')
            let okCnt = 0
            let totCnt = 0
            let doubleEqCnt = 0
            for (const r of dataRows) {
              const sub = numVal(r[cand])
              const valsC = sideAmtCols.map((j) => numVal(r[j]))
              if (sub === null || valsC.some((v) => v === null)) continue
              totCnt += 1
              const sumC = (valsC as number[]).reduce((a, b) => a + b, 0)
              if (Math.round((sumC - sub) * 100) === 0) {
                okCnt += 1
                if (di >= 0) {
                  const otherS = numVal(r[targetSide === '变动后' ? preSub : postSub])
                  const dv = numVal(r[di])
                  if (otherS !== null && dv !== null) {
                    const diff = targetSide === '变动后' ? sub - otherS : otherS - sub
                    if (Math.round((diff - dv) * 100) === 0) doubleEqCnt += 1
                  }
                }
              }
            }
            if ((totCnt >= 2 && okCnt / totCnt >= 0.85) || (dataRows.length <= 2 && totCnt === 1 && okCnt === 1 && doubleEqCnt === 1)) {
              fields[cand] = targetSide + '小计'
              changed = true
              preSub = fields.indexOf('变动前小计')
              postSub = fields.indexOf('变动后小计')
            }
          }
        }
      }
    }

    // 双向对称薪资块补全（变动前 <-> 变动后）
    if (preSub >= 0 && postSub > preSub) {
      const blockLen = postSub - preSub

      const sides: Array<['变动后' | '变动前', '变动前' | '变动后', number, number]> = [
        ['变动后', '变动前', postSub, -blockLen],
        ['变动前', '变动后', preSub, blockLen]
      ]
      for (const [sidePrefix, otherPrefix, baseIdx, mirrorDelta] of sides) {
        const sideEnd = Math.min(fields.length, baseIdx + blockLen)
        for (let ui = baseIdx + 1; ui < sideEnd; ui += 1) {
          if (!UNKNOWN_COL_RE.test(fields[ui])) continue
          const mi = ui + mirrorDelta
          const mf = mi >= 0 && mi < fields.length ? fields[mi] : ''
          const role = mf.startsWith(otherPrefix) ? mf.slice(3) : ''
          if ((role !== '薪级' && role !== '岗位等级') || fields.includes(sidePrefix + role)) continue
          const uvals = dataRows.map((r) => normCell(r[ui])).filter((v) => !isBlankOrDash(v))
          if (uvals.length < 2) continue
          const pat = role === '薪级' ? /^\d{1,2}级$/ : /.*(?:专技|专业技术|管理|工勤|技术工|普通工|职员|见习|试用).*/
          if (uvals.filter((v) => pat.test(v)).length / uvals.length >= 0.85) {
            fields[ui] = sidePrefix + role
            changed = true
          }
        }
      }

      // 锚点 + 小计求和补全（打破双侧同时缺失 薪级工资/岗位工资/义教补贴 死锁）
      for (const [sidePrefix, baseIdx, mirrorDelta] of [
        ['变动后', postSub, -blockLen] as const,
        ['变动前', preSub, blockLen] as const
      ]) {
        const sideEnd = Math.min(fields.length, baseIdx + blockLen)
        const sideUnk: number[] = []
        for (let i = baseIdx + 1; i < sideEnd; i += 1) {
          if (UNKNOWN_COL_RE.test(fields[i])) sideUnk.push(i)
        }
        if (sideUnk.length === 1) {
          const ui = sideUnk[0]
          const leftF = ui > baseIdx ? fields[ui - 1] : ''
          const candRole =
            leftF === sidePrefix + '薪级'
              ? '薪级工资'
              : leftF === sidePrefix + '岗位等级'
                ? '岗位工资'
                : leftF === sidePrefix + '义教津贴' && ui === sideEnd - 1
                  ? '义教补贴'
                  : ''
          if (candRole && !fields.includes(sidePrefix + candRole)) {
            const knownCols: number[] = []
            for (let j = baseIdx + 1; j < sideEnd; j += 1) {
              if (fields[j].startsWith(sidePrefix) && AMOUNT_ROLES.has(fields[j].slice(3))) knownCols.push(j)
            }
            let okCnt = 0
            let totCnt = 0
            let nonzeroCnt = 0
            for (const r of dataRows) {
              const sub = numVal(r[baseIdx])
              const ks = knownCols.map((j) => numVal(r[j]))
              const u = numVal(r[ui])
              if (sub === null || ks.some((v) => v === null) || u === null) continue
              totCnt += 1
              const sumK = (ks as number[]).reduce((a, b) => a + b, 0)
              if (Math.round((sumK + u - sub) * 100) === 0) {
                if (candRole === '义教补贴') {
                  const mi = ui + mirrorDelta
                  const mv = mi >= 0 && mi < r.length ? numVal(r[mi]) : null
                  if (mv !== null && Math.round((mv - u) * 100) === 0) {
                    okCnt += 1
                    if (u > 0) nonzeroCnt += 1
                  }
                } else {
                  okCnt += 1
                  if (u > 0) nonzeroCnt += 1
                }
              }
            }
            if (totCnt >= minReq && nonzeroCnt >= 1 && okCnt / totCnt >= 0.85) {
              fields[ui] = sidePrefix + candRole
              changed = true
            }
          }
        }
      }

      // 双向对称金额列补全（变动后 <- 变动前 与 变动前 <- 变动后，含见习/试用空薪级工资）
      for (const [sidePrefix, otherPrefix, baseIdx, mirrorDelta] of sides) {
        const sideEnd = Math.min(fields.length, baseIdx + blockLen)
        const sideUnk: number[] = []
        for (let i = baseIdx + 1; i < sideEnd; i += 1) {
          if (UNKNOWN_COL_RE.test(fields[i])) sideUnk.push(i)
        }
        if (sideUnk.length < 1 || sideUnk.length > 2) continue
        const mirrorRoles = sideUnk.map((ui) => {
          const mi = ui + mirrorDelta
          const mf = mi >= 0 && mi < fields.length ? fields[mi] : ''
          const role = mf.startsWith(otherPrefix) ? mf.slice(3) : ''
          return AMOUNT_ROLES.has(role) && !fields.includes(sidePrefix + role) ? role : ''
        })
        if (!mirrorRoles.every(Boolean)) continue
        const knownCols: number[] = []
        for (let i = baseIdx + 1; i < sideEnd; i += 1) {
          if (fields[i].startsWith(sidePrefix) && AMOUNT_ROLES.has(fields[i].slice(3))) {
            knownCols.push(i)
          }
        }
        const postRankIdx = fields.indexOf(sidePrefix + '岗位等级')
        const gradeIdx = fields.indexOf(sidePrefix + '薪级')
        let okCnt = 0
        let totCnt = 0
        for (const r of dataRows) {
          if (r.length < sideEnd) continue
          const sub = numVal(r[baseIdx])
          const ks = knownCols.map((j) => numVal(r[j]))
          if (sub === null || ks.some((v) => v === null)) continue
          const us: number[] = []
          let rowBad = false
          for (let k = 0; k < sideUnk.length; k += 1) {
            const ui = sideUnk[k]
            const role = mirrorRoles[k]
            let u = numVal(r[ui])
            if (u === null && role === '薪级工资') {
              const rawU = normCell(r[ui])
              const isProb =
                (postRankIdx >= 0 && /见习|试用/.test(normCell(r[postRankIdx]))) ||
                (gradeIdx >= 0 && isBlankOrDash(normCell(r[gradeIdx])))
              if (isProb && (!rawU || /^[^\w\u4e00-\u9fff]$/.test(rawU))) {
                u = 0
              }
            }
            if (u === null) {
              rowBad = true
              break
            }
            us.push(u)
          }
          if (rowBad) continue
          totCnt += 1
          const sumK = (ks as number[]).reduce((a, b) => a + b, 0)
          const sumU = us.reduce((a, b) => a + b, 0)
          if (Math.round((sumK + sumU - sub) * 100) === 0) {
            if (sideUnk.length === 2) {
              const pv0 = numVal(r[sideUnk[0] + mirrorDelta])
              const pv1 = numVal(r[sideUnk[1] + mirrorDelta])
              const anchoredFirst =
                (mirrorRoles[0] === '薪级工资' && fields[sideUnk[0] - 1] === sidePrefix + '薪级') ||
                (mirrorRoles[0] === '岗位工资' && fields[sideUnk[0] - 1] === sidePrefix + '岗位等级')
              const constMatch =
                (pv1 !== null && Math.round((pv1 - us[1]) * 100) === 0) ||
                (pv0 !== null && Math.round((pv0 - us[0]) * 100) === 0)
              const notSwapped = !(
                pv0 !== null &&
                pv1 !== null &&
                pv0 !== pv1 &&
                Math.round((pv0 - us[1]) * 100) === 0 &&
                Math.round((pv1 - us[0]) * 100) === 0
              )
              if (constMatch || (anchoredFirst && notSwapped)) {
                okCnt += 1
              }
            } else {
              okCnt += 1
            }
          }
        }
        if (totCnt >= minReq && okCnt / totCnt >= 0.85) {
          sideUnk.forEach((ui, idx) => {
            fields[ui] = sidePrefix + mirrorRoles[idx]
          })
          changed = true
        }
      }
    }

    // 尾部算术与日期列补全：月增资额、起薪年月、补发月数、补发金额
    let salHi = -1
    for (let i = 0; i < fields.length; i += 1) {
      if (fields[i].startsWith('变动后')) salHi = i
    }
    if (salHi >= 0 && salHi + 1 < fields.length) {
      if (
        salHi + 2 < fields.length &&
        UNKNOWN_COL_RE.test(fields[salHi + 1]) &&
        fields[salHi + 2] === '月增资额' &&
        !fields.includes('起薪年月') &&
        preSub >= 0 &&
        postSub >= 0
      ) {
        const dateVals = dataRows.map((r) => normCell(r[salHi + 2])).filter((v) => !isBlankOrDash(v))
        if (dateVals.length >= minReq && dateVals.filter((v) => DATE_YM_RE.test(v)).length / dateVals.length >= 0.85) {
          let okCnt = 0
          let totCnt = 0
          for (const r of dataRows) {
            const a = numVal(r[preSub])
            const b = numVal(r[postSub])
            const d = numVal(r[salHi + 1])
            if (a === null || b === null || d === null) continue
            totCnt += 1
            if (Math.round((b - a - d) * 100) === 0) okCnt += 1
          }
          if (totCnt >= minReq && okCnt / totCnt >= 0.85) {
            fields[salHi + 1] = '月增资额'
            fields[salHi + 2] = '起薪年月'
            changed = true
          }
        }
      }
      for (let i = salHi + 1; i < fields.length; i += 1) {
        if (!UNKNOWN_COL_RE.test(fields[i])) continue
        const prev = i > 0 ? fields[i - 1] : ''
        const nxt = i + 1 < fields.length ? fields[i + 1] : ''
        const vals = dataRows.map((r) => normCell(r[i])).filter((v) => !isBlankOrDash(v))
        let assigned = ''

        if (i === salHi + 1 && !fields.includes('月增资额') && preSub >= 0 && postSub >= 0) {
          let okCnt = 0
          let totCnt = 0
          let prefixOk = 0
          for (const r of dataRows) {
            if (r.length <= Math.max(preSub, postSub, i)) continue
            const a = numVal(r[preSub])
            const b = numVal(r[postSub])
            const d = numVal(r[i])
            if (a === null || b === null || d === null) continue
            totCnt += 1
            if (Math.round((b - a - d) * 100) === 0) okCnt += 1
            else if (nxt === '起薪年月') {
              const trueS = String(Math.round(b - a))
              const rawD = normCell(r[i])
              if (rawD.length >= 2 && trueS.startsWith(rawD)) prefixOk += 1
            }
          }
          if (totCnt >= minReq && (okCnt / totCnt >= 0.85 || (nxt === '起薪年月' && okCnt >= 1 && (okCnt + prefixOk) / totCnt >= 0.85))) {
            assigned = '月增资额'
          }
        } else if (
          prev === '月增资额' &&
          !fields.includes('起薪年月') &&
          vals.length >= minReq &&
          vals.filter((v) => DATE_YM_RE.test(v)).length / vals.length >= 0.85
        ) {
          assigned = '起薪年月'
        } else if (
          (prev === '月增资额' || prev === '起薪年月') &&
          i + 1 < fields.length &&
          UNKNOWN_COL_RE.test(fields[i + 1]) &&
          !fields.includes('补发月数') &&
          !fields.includes('补发金额') &&
          fields.includes('月增资额')
        ) {
          const di = fields.indexOf('月增资额')
          const bi = i + 1
          let okCnt = 0
          let totCnt = 0
          let nonzeroCnt = 0
          for (const r of dataRows) {
            if (r.length <= Math.max(di, i, bi)) continue
            const d = numVal(r[di])
            const m = numVal(r[i])
            const b = numVal(r[bi])
            if (d === null || m === null || b === null || !Number.isInteger(m) || m < 0 || m > 120) continue
            totCnt += 1
            if (Math.round((d * m - b) * 100) === 0) {
              okCnt += 1
              if (d !== 0 && m > 0) nonzeroCnt += 1
            }
          }
          if (totCnt >= minReq && nonzeroCnt >= 1 && okCnt / totCnt >= 0.85) {
            fields[i] = '补发月数'
            fields[i + 1] = '补发金额'
            changed = true
            continue
          }
          if (prev === '起薪年月' && i === fields.length - 2 && backpayEndYm && dataRows.length >= 2) {
            const ymGe = dataRows.filter((r) => {
              const ym = normYm(r[i - 1])
              return Boolean(ym) && ym >= backpayEndYm
            }).length
            const hasRemark = dataRows.some((r) => /[\u4e00-\u9fff]{2,}/.test(normCell(r[i])) || /[\u4e00-\u9fff]{2,}/.test(normCell(r[bi])))
            const hasBigNum = dataRows.some((r) => {
              const m = numVal(r[i])
              const b = numVal(r[bi])
              return (m !== null && Math.abs(m) >= 2) || (b !== null && Math.abs(b) >= 2)
            })
            if (ymGe / dataRows.length >= 0.85 && !hasRemark && !hasBigNum) {
              fields[i] = '补发月数'
              fields[i + 1] = '补发金额'
              changed = true
              continue
            }
          }
        } else if (
          (prev === '月增资额' || prev === '起薪年月') &&
          nxt === '补发金额' &&
          !fields.includes('补发月数') &&
          fields.includes('月增资额')
        ) {
          const di = fields.indexOf('月增资额')
          const bi = i + 1
          let okCnt = 0
          let totCnt = 0
          for (const r of dataRows) {
            if (r.length <= Math.max(di, i, bi)) continue
            const d = numVal(r[di])
            const m = numVal(r[i])
            const b = numVal(r[bi])
            if (d === null || m === null || b === null || !Number.isInteger(m) || m < 0 || m > 120) continue
            totCnt += 1
            if (Math.round((d * m - b) * 100) === 0) okCnt += 1
          }
          if (totCnt >= minReq && okCnt / totCnt >= 0.85) assigned = '补发月数'
          else if (prev === '起薪年月' && backpayEndYm && dataRows.length >= 2) {
            const ymGe = dataRows.filter((r) => {
              const ym = normYm(r[i - 1])
              return Boolean(ym) && ym >= backpayEndYm
            }).length
            const hasRemark = dataRows.some((r) => /[\u4e00-\u9fff]{2,}/.test(normCell(r[i])) || /[\u4e00-\u9fff]{2,}/.test(normCell(r[bi])))
            const hasBigNum = dataRows.some((r) => {
              const m = numVal(r[i])
              const b = numVal(r[bi])
              return (m !== null && Math.abs(m) >= 2) || (b !== null && Math.abs(b) >= 2)
            })
            if (ymGe / dataRows.length >= 0.85 && !hasRemark && !hasBigNum) assigned = '补发月数'
          }
        } else if (prev === '补发月数' && !fields.includes('补发金额') && fields.includes('月增资额')) {
          const di = fields.indexOf('月增资额')
          const mi = i - 1
          let okCnt = 0
          let totCnt = 0
          let zeroMCnt = 0
          for (const r of dataRows) {
            if (r.length <= Math.max(di, mi, i)) continue
            const d = numVal(r[di])
            const m = numVal(r[mi])
            if (m === 0) zeroMCnt += 1
            const rawB = normCell(r[i])
            const b = m === 0 && (!rawB || /^[^\w\u4e00-\u9fff]$/.test(rawB)) ? 0 : numVal(r[i])
            if (d === null || m === null || b === null || !Number.isInteger(m) || m < 0 || m > 120) continue
            totCnt += 1
            if (Math.round((d * m - b) * 100) === 0) okCnt += 1
          }
          if (totCnt >= minReq && okCnt / totCnt >= 0.85) assigned = '补发金额'
          else if (
            i === fields.length - 1 &&
            dataRows.length >= 2 &&
            (zeroMCnt / dataRows.length >= 0.85 ||
              (backpayEndYm &&
                fields.includes('起薪年月') &&
                dataRows.filter((r) => {
                  const ym = normYm(r[fields.indexOf('起薪年月')])
                  return Boolean(ym) && ym >= backpayEndYm
                }).length /
                  dataRows.length >=
                  0.85))
          ) {
            const hasRemark = dataRows.some((r) => /[\u4e00-\u9fff]{2,}/.test(normCell(r[i])))
            const hasBigNum = dataRows.some((r) => {
              const b = numVal(r[i])
              return b !== null && Math.abs(b) >= 2
            })
            if (!hasRemark && !hasBigNum) assigned = '补发金额'
          }
        }

        if (assigned) {
          fields[i] = assigned
          changed = true
        }
      }
    }

    if (!changed) break
  }

  return { headings: fields, allFilled: fields.every((f) => !UNKNOWN_COL_RE.test(f)) }
}

function verifyStoredHeadings(
  headings: readonly string[],
  rawRows: readonly (readonly string[])[],
  doc?: ArchiveDocumentMetadata
): boolean {
  if (!doc?.changeType) return false
  if (headings.some((f) => UNKNOWN_COL_RE.test(f))) return false
  const nameIdx = headings.indexOf('姓名')
  if (nameIdx < 0) return false
  const amountIndices = headings
    .map((f, i) => (/岗位工资|薪级工资|见习工资|小计|月增资/.test(f) ? i : -1))
    .filter((i) => i >= 0)
  if (amountIndices.length < 2) return false

  const dataRows = rawRows.filter((r, idx) => r.length === headings.length && !isNonDataRow(r, idx, rawRows.length))
  const evalRows = dataRows.length > 0 ? dataRows : rawRows
  let good = 0
  for (const row of evalRows) {
    if (row.length !== headings.length) continue
    const name = normCell(row[nameIdx])
    if (!/^[\u3400-\u9fff·]{2,12}$/.test(name) || /姓名|合计|小计|总计/.test(name)) continue
    const amounts = amountIndices.filter((idx) => /^\d{2,6}(?:\.\d{1,2})?$/.test(normCell(row[idx]))).length
    if (amounts >= 2) good += 1
  }
  return good >= Math.min(2, evalRows.length) && good * 2 >= Math.max(1, evalRows.length - 1)
}

function buildWorkerPayloadFromMeta(
  meta: ArchivePageOcrLayoutMeta,
  rawRows: string[][],
  jobId: string,
  sha256: string
): ArchiveOcrWorkerPayload {
  const warnings = rawRows.map((_, idx) => String(meta.warnings[idx] ?? ''))
  return {
    v: 1,
    job: jobId,
    sha: sha256,
    engine: 'rule-recompute',
    turn: meta.turn,
    angle: meta.angle,
    width: meta.width,
    height: meta.height,
    xs: [...meta.xs],
    bands: meta.bands.map((b) => [b[0], b[1]] as [number, number]),
    headings: [...meta.headings],
    rows: rawRows.map((r) => [...r]),
    warnings,
    document: meta.document,
    templateVerified: meta.templateVerified,
    suspectedVoidIndices: meta.suspectedVoidIndices,
    mergedNameLinks: meta.mergedNameLinks
  }
}

type SucceededOcrJobRow = {
  job_id: string
  payload_json: string
}

function loadLatestSucceededOcrJob(db: Database, unitId: string, pageId: string): SucceededOcrJobRow | null {
  const row = db
    .prepare<[string, string], SucceededOcrJobRow>(
      `SELECT job_id, payload_json FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'ocr' AND target_ref = ? AND status = 'succeeded'
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, pageId)
  return row ?? null
}

function updateSucceededOcrJobMeta(
  db: Database,
  unitId: string,
  jobId: string,
  patch: Partial<{
    runId: string
    template: string
    headings: string[]
    templateVerified: boolean
    warnings: string[]
    document: ArchiveDocumentMetadata
    mergedNameLinks: Array<{ rowIndex: number; nameRowIndex: number }>
  }>
): void {
  const current = db
    .prepare<[string, string], { payload_json: string }>(
      `SELECT payload_json FROM archive_jobs WHERE unit_id = ? AND job_id = ?`
    )
    .get(unitId, jobId)
  if (!current?.payload_json) return
  const parsed = JSON.parse(current.payload_json) as Record<string, unknown>
  const updated = { ...parsed, ...patch }
  db.prepare(
    `UPDATE archive_jobs SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE unit_id = ? AND job_id = ?`
  ).run(JSON.stringify(updated), unitId, jobId)
}

function rowHasManualCellEdit(row: ReturnType<typeof getArchivePageDetail>['rows'][number]): boolean {
  if (row.voided) return true
  return row.revisions.some(
    (rev) =>
      rev.runId === row.runId &&
      !AUTO_REVIEWER_RE.test(rev.reviewer) &&
      JSON.stringify(rev.reviewedCells) !== JSON.stringify(row.rawCells)
  )
}

/**
 * 纯规则重算（零 RapidOCR 调用）：
 * 基于已入库的 OCR 原始单元格与表头，毫秒级重跑：
 * 1) 表头空位补全 + 双向对称列/尾部算式列识别
 * 2) 同批次已验证页表头安全复用
 * 3) 标准库双向核验 & 算术核验（自动更新或撤销过时自动纠偏，严格保留所有人工修改与确认决定）
 * 4) 人员自动匹配
 */
export function recomputeArchivePagesRules(
  db: Database,
  unitId: string,
  unitKey: string,
  actor: string,
  input: ArchiveRecomputeRulesInput = {}
): ArchiveRecomputeRulesResult {
  const cleanActor = String(actor ?? '').trim()
  if (!cleanActor) throw new Error('缺少经办人身份，无法执行规则重算')

  const requestedIds = Array.isArray(input.pageIds)
    ? [...new Set(input.pageIds.map((id) => String(id ?? '').trim()).filter(Boolean))]
    : []

  const pageEntries = (
    requestedIds.length > 0
      ? requestedIds
          .map((pageId) =>
            db
              .prepare<[string, string], { page_id: string; batch_id: string; page_no: number; sha256: string }>(
                `SELECT p.page_id, p.batch_id, p.page_no, f.sha256
                 FROM archive_pages p
                 JOIN archive_files f USING(unit_id, file_id)
                 WHERE p.unit_id = ? AND p.page_id = ?`
              )
              .get(unitId, pageId)
          )
          .filter((r): r is { page_id: string; batch_id: string; page_no: number; sha256: string } => Boolean(r))
      : db
          .prepare<[string], { page_id: string; batch_id: string; page_no: number; sha256: string }>(
            `SELECT p.page_id, p.batch_id, p.page_no, f.sha256
             FROM archive_pages p
             JOIN archive_files f USING(unit_id, file_id)
             WHERE p.unit_id = ?
               AND EXISTS (
                 SELECT 1 FROM archive_jobs j
                 WHERE j.unit_id = p.unit_id AND j.job_kind = 'ocr' AND j.target_ref = p.page_id AND j.status = 'succeeded'
               )
             ORDER BY p.batch_id ASC, p.page_no ASC`
          )
          .all(unitId)
  ).sort((a, b) => a.batch_id.localeCompare(b.batch_id) || a.page_no - b.page_no)

  let recomputedPages = 0
  let newlyVerifiedPages = 0
  let updatedRevisionRows = 0
  let restoredRevisionRows = 0
  let skippedManualRows = 0
  let matchedReadyRows = 0
  const failedPages: Array<{ pageId: string; message: string }> = []

  type PageWorkItem = {
    pageId: string
    batchId: string
    pageNo: number
    sha256: string
    jobId: string
    rawRows: string[][]
  }

  const workItems: PageWorkItem[] = []

  // Pass 1: 单页表头切分与空位补全
  for (const entry of pageEntries) {
    try {
      const job = loadLatestSucceededOcrJob(db, unitId, entry.page_id)
      if (!job) continue
      const detail = getArchivePageDetail(db, unitId, entry.page_id)
      const meta = detail.layoutMeta
      const latestRun = detail.runs.at(-1)
      if (!meta || !latestRun || meta.runId !== latestRun.runId) continue
      const latestRows = detail.rows.filter((r) => r.runId === latestRun.runId)
      if (latestRows.length === 0) continue

      const rawRows = latestRows.map((r) => r.rawCells)
      workItems.push({
        pageId: entry.page_id,
        batchId: entry.batch_id,
        pageNo: entry.page_no,
        sha256: entry.sha256,
        jobId: job.job_id,
        rawRows
      })

      if (meta.templateVerified !== true && meta.headings.length >= 8) {
        const beforeKnown = meta.headings.filter((h) => !UNKNOWN_COL_RE.test(h)).length
        const { headings: filled, allFilled } = fillStoredHeaderGaps(
          meta.headings,
          rawRows,
          meta.document?.changeType ?? '',
          meta.document?.backpayEndYm ?? ''
        )
        const afterKnown = filled.filter((h) => !UNKNOWN_COL_RE.test(h)).length
        const headingsChanged = JSON.stringify(filled) !== JSON.stringify(meta.headings)
        const nowVerified = allFilled && verifyStoredHeadings(filled, rawRows, meta.document)

        if (nowVerified || (headingsChanged && afterKnown >= beforeKnown)) {
          const nextWarnings = nowVerified
            ? meta.warnings.map((w) =>
                w.includes('未知版式') && !w.includes('规则重算') ? `${w}（已通过规则重算补全并复核表头）` : w
              )
            : meta.warnings
          updateSucceededOcrJobMeta(db, unitId, job.job_id, {
            headings: filled,
            ...(nowVerified
              ? {
                  templateVerified: true,
                  template: `grid-${filled.length}col`,
                  warnings: nextWarnings
                }
              : {})
          })
          if (nowVerified) newlyVerifiedPages += 1
        }
      }
    } catch (err) {
      failedPages.push({ pageId: entry.page_id, message: err instanceof Error ? err.message : String(err) })
    }
  }

  // Pass 2: 同批次已验证 peer 表头安全复用
  const touchedBatches = [...new Set(workItems.map((w) => w.batchId))]
  const verifiedPoolByBatch = new Map<string, Array<{ pageId: string; pageNo: number; meta: ArchivePageOcrLayoutMeta }>>()
  for (const batchId of touchedBatches) {
    const batchPages = db
      .prepare<[string, string], { page_id: string; page_no: number }>(
        'SELECT page_id, page_no FROM archive_pages WHERE unit_id = ? AND batch_id = ? ORDER BY page_no ASC'
      )
      .all(unitId, batchId)
    const pool: Array<{ pageId: string; pageNo: number; meta: ArchivePageOcrLayoutMeta }> = []
    for (const bp of batchPages) {
      const m = getArchivePageDetail(db, unitId, bp.page_id).layoutMeta
      if (m?.templateVerified === true && !(m.perspectiveCorrected === true && m.perspectiveReviewStatus !== 'confirmed') && m.document?.changeType && m.xs.length > 1) {
        pool.push({ pageId: bp.page_id, pageNo: bp.page_no, meta: m })
      }
    }
    verifiedPoolByBatch.set(batchId, pool)
  }

  for (const item of workItems) {
    try {
      const detail = getArchivePageDetail(db, unitId, item.pageId)
      const meta = detail.layoutMeta
      if (!meta || meta.templateVerified === true) continue
      const pool = verifiedPoolByBatch.get(item.batchId) ?? []
      if (pool.length === 0) continue

      const peers = pool
        .filter((p) => p.pageId !== item.pageId)
        .sort((a, b) => Math.abs(a.pageNo - item.pageNo) - Math.abs(b.pageNo - item.pageNo))
      if (peers.length === 0) continue

      let candidate = buildWorkerPayloadFromMeta(meta, item.rawRows, item.jobId, item.sha256)
      for (const peer of peers.filter((p) => Math.abs(p.pageNo - item.pageNo) === 1)) {
        candidate = reuseAdjacentVerifiedHeadings(candidate, peer.meta)
        if (candidate.templateVerified === true) break
      }
      if (candidate.templateVerified !== true) {
        for (const peer of peers) {
          candidate = reuseBatchVerifiedHeadings(candidate, peer.meta)
          if (candidate.templateVerified === true) break
        }
      }

      if (candidate.templateVerified === true) {
        updateSucceededOcrJobMeta(db, unitId, item.jobId, {
          headings: candidate.headings,
          templateVerified: true,
          template: `grid-${candidate.headings.length}col`,
          warnings: candidate.warnings,
          ...(candidate.document ? { document: candidate.document } : {}),
          mergedNameLinks: []
        })
        newlyVerifiedPages += 1
        const updatedMeta = getArchivePageDetail(db, unitId, item.pageId).layoutMeta
        if (updatedMeta) {
          pool.push({ pageId: item.pageId, pageNo: item.pageNo, meta: updatedMeta })
        }
      }
    } catch (err) {
      failedPages.push({ pageId: item.pageId, message: err instanceof Error ? err.message : String(err) })
    }
  }

  // Pass 3 & 4: 标准双向核验重算 + 人员自动匹配
  for (const item of workItems) {
    try {
      let detail = getArchivePageDetail(db, unitId, item.pageId)
      const meta = detail.layoutMeta
      const latestRun = detail.runs.at(-1)
      if (!meta || !latestRun || meta.runId !== latestRun.runId) continue

      const decisions = loadPageRowDecisions(db, unitId, item.pageId)
      let latestRows = detail.rows.filter((r) => r.runId === latestRun.runId)

      // 若页面刚升级为已验证版式但所有/部分旧行仍为 unknown，且整页无任何人工编辑/决策/绑定，则以原 cells 生成新 run 激活主行
      const hasUnknownRows = latestRows.some((r) => r.kind === 'unknown')
      const pageHasManualOrBinding =
        latestRows.some((r) => rowHasManualCellEdit(r) || Boolean(r.activeBinding)) ||
        Object.values(decisions).some((d) => Boolean(d.manualTeacherKey || d.localOnly || d.dismissedSuspectedVoid))

      if (meta.templateVerified === true && hasUnknownRows && !pageHasManualOrBinding) {
        const payload = buildWorkerPayloadFromMeta(meta, item.rawRows, item.jobId, item.sha256)
        const classified = classifyOcrRows(payload)
        db.transaction(() => {
          const recorded = recordArchiveOcrRun(db, {
            unitId,
            pageId: item.pageId,
            engine: 'rule-recompute',
            template: classified.template,
            rotation: meta.turn,
            rows: classified.rows,
            actor: cleanActor
          })
          updateSucceededOcrJobMeta(db, unitId, item.jobId, {
            runId: recorded.runId,
            template: classified.template
          })
        })()
        detail = getArchivePageDetail(db, unitId, item.pageId)
        const refreshedRun = detail.runs.at(-1)
        latestRows = refreshedRun ? detail.rows.filter((r) => r.runId === refreshedRun.runId) : []
      }

      if (meta.templateVerified === true) {
        const headings = meta.headings
        const strictUnitName = getArchiveUnitStandardName(db, unitId, meta.document?.unitName)
        const suspectedSet = new Set(meta.suspectedVoidIndices ?? [])

        for (const row of latestRows) {
          if (row.kind === 'unknown' || row.voided || suspectedSet.has(row.rowIndex) || decisions[row.rowId]?.localOnly) {
            continue
          }
          if (/合计|小计|总计|姓名/.test(row.rawCells.slice(0, 3).join(''))) continue

          if (rowHasManualCellEdit(row)) {
            skippedManualRows += 1
            continue
          }

          const strict = calibrateArchiveSalaryRow(row.rawCells, headings, {
            templateVerified: true,
            changeType: meta.document?.changeType,
            title: meta.document?.title,
            approvalDate: meta.document?.approvalDate,
            unitName: strictUnitName
          })

          let desiredCells: string[] | null = null
          let desiredReviewer = ''
          const corrections = strict.corrections ?? []
          if (corrections.length > 0) {
            const corrected = [...row.rawCells]
            for (const c of corrections) corrected[c.index] = c.value
            const validated = calibrateArchiveSalaryRow(corrected, headings, {
              templateVerified: true,
              changeType: meta.document?.changeType,
              title: meta.document?.title,
              approvalDate: meta.document?.approvalDate,
              unitName: strictUnitName
            })
            if (validated.issues.length < strict.issues.length && !checkArchiveArithmetic(corrected, headings).conflict) {
              desiredCells = corrected
              desiredReviewer = 'OCR标准双向核验：' + corrections.map((c) => c.basis).join('；')
            }
          } else if (!strict.issues.some((i) => i.kind === 'standard_mismatch' || i.kind === 'required_missing')) {
            const arith = checkArchiveArithmetic(row.rawCells, headings)
            if (arith.correction) {
              const corrected = [...row.rawCells]
              corrected[arith.correction.index] = arith.correction.value
              if (
                calibrateArchiveSalaryRow(corrected, headings, {
                  templateVerified: true,
                  changeType: meta.document?.changeType,
                  title: meta.document?.title,
                  approvalDate: meta.document?.approvalDate,
                  unitName: strictUnitName
                }).issues.length <= strict.issues.length
              ) {
                desiredCells = corrected
                desiredReviewer = 'OCR双重算式核验'
              }
            }
          }

          const currentCells = row.latestRevision?.reviewedCells ?? row.rawCells
          const hasStaleAutoRevision =
            desiredCells === null &&
            Boolean(row.latestRevision) &&
            AUTO_REVIEWER_RE.test(row.latestRevision!.reviewer) &&
            JSON.stringify(row.latestRevision!.reviewedCells) !== JSON.stringify(row.rawCells)

          const needsNewAutoRevision =
            desiredCells !== null && JSON.stringify(desiredCells) !== JSON.stringify(currentCells)

          if (needsNewAutoRevision || hasStaleAutoRevision) {
            const targetCells = needsNewAutoRevision ? desiredCells! : [...row.rawCells]
            const targetReviewer = needsNewAutoRevision ? desiredReviewer : 'OCR标准双向核验：重算恢复原值'

            db.transaction(() => {
              const prevBinding = row.activeBinding
              if (prevBinding) {
                revokeArchiveBinding(
                  db,
                  unitId,
                  { bindingId: prevBinding.bindingId, reason: '规则重算更新自动核验结果' },
                  cleanActor
                )
              }
              const saved = saveArchiveReviewRevision(
                db,
                unitId,
                {
                  pageId: item.pageId,
                  rowId: row.rowId,
                  runId: row.runId,
                  reviewedCells: targetCells
                },
                targetReviewer
              )
              if (prevBinding) {
                confirmArchiveBinding(
                  db,
                  unitId,
                  {
                    pageId: item.pageId,
                    rowId: row.rowId,
                    revision: saved.revision,
                    personId: prevBinding.personId
                  },
                  cleanActor
                )
              }
            })()

            if (needsNewAutoRevision) updatedRevisionRows += 1
            else restoredRevisionRows += 1
          }
        }
      }

      const matchSummary = autoMatchArchivePageRows(db, unitId, item.pageId, unitKey, cleanActor)
      matchedReadyRows += matchSummary.readyCount
      recomputedPages += 1
    } catch (err) {
      failedPages.push({ pageId: item.pageId, message: err instanceof Error ? err.message : String(err) })
    }
  }

  return {
    totalPages: pageEntries.length,
    recomputedPages,
    newlyVerifiedPages,
    updatedRevisionRows,
    restoredRevisionRows,
    skippedManualRows,
    matchedReadyRows,
    failedPages
  }
}
