import type { MonthlyPayrollIdentityReview } from '../../../shared/types'
import { normalizeIdCard, text } from './monthlyPayrollUtils'

export type ConfirmedIdentityAliasMap = Map<string, string>

export type ConfirmedIdentityAliasIndex = {
  sourceToTarget: Map<string, string>
  targetToSources: Map<string, string[]>
}

export function buildIdentityAliasIndex(
  aliases: ConfirmedIdentityAliasMap | undefined
): ConfirmedIdentityAliasIndex {
  const sourceToTarget = new Map<string, string>()
  const targetToSources = new Map<string, string[]>()
  if (!aliases) return { sourceToTarget, targetToSources }
  for (const [rawSource, rawTarget] of aliases.entries()) {
    const source = normalizeIdCard(rawSource)
    const target = normalizeIdCard(rawTarget)
    if (!source || !target || source === target) continue
    sourceToTarget.set(source, target)
    const list = targetToSources.get(target) ?? []
    if (!list.includes(source)) list.push(source)
    targetToSources.set(target, list)
  }
  return { sourceToTarget, targetToSources }
}

/**
 * 仅使用已人工确认的身份证别名，将 idCard 映射到目标集合 targetIds 中存在的证件号。
 * 绝不按姓名自动猜测；若出现多条冲突映射则直接抛错转人工确认。
 */
export function resolveConfirmedAliasToTargetSet(
  idCard: string,
  targetIds: ReadonlySet<string>,
  aliasIndex: ConfirmedIdentityAliasIndex,
  contextLabel = '身份核对'
): string {
  const normalized = normalizeIdCard(idCard)
  if (!normalized) return ''
  if (targetIds.has(normalized)) return normalized

  const forwardTarget = aliasIndex.sourceToTarget.get(normalized)
  if (forwardTarget && targetIds.has(forwardTarget)) return forwardTarget

  const reverseMatches = (aliasIndex.targetToSources.get(normalized) ?? [])
    .filter((source) => targetIds.has(source))
  if (reverseMatches.length === 1) return reverseMatches[0]
  if (reverseMatches.length > 1) {
    throw new Error(`${contextLabel}发现证件号码 ${normalized} 存在多条已确认身份别名冲突（${reverseMatches.join('、')}），请人工核对后再继续`)
  }
  return normalized
}

export async function readConfirmedIdentityAliasMap(
  worksheetName: string
): Promise<ConfirmedIdentityAliasMap> {
  const { all, getDatabase } = await import('../../db/connection')
  const database = await getDatabase()
  let rows: Array<{ source_id_card: string; target_id_card: string }>
  try {
    rows = await all<{ source_id_card: string; target_id_card: string }>(
      database,
      `SELECT source_id_card, target_id_card
         FROM monthly_payroll_identity_aliases
        WHERE worksheet_name = ?`,
      [worksheetName]
    )
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return new Map()
    throw error
  }
  const result: ConfirmedIdentityAliasMap = new Map()
  for (const row of rows) {
    const sourceIdCard = normalizeIdCard(row.source_id_card)
    const targetIdCard = normalizeIdCard(row.target_id_card)
    if (!sourceIdCard || !targetIdCard || sourceIdCard === targetIdCard) continue
    const existing = result.get(sourceIdCard)
    if (existing && existing !== targetIdCard) {
      throw new Error(
        `身份核对发现证件号码 ${sourceIdCard} 存在多条已确认身份别名冲突（${existing}、${targetIdCard}），请先在设置或数据中核实后再继续`
      )
    }
    result.set(sourceIdCard, targetIdCard)
  }
  return result
}

export async function saveConfirmedIdentityAliases(
  reviews: MonthlyPayrollIdentityReview[]
): Promise<number> {
  const confirmable = reviews.filter((review) =>
    review.confirmable &&
      normalizeIdCard(review.sourceIdCard) &&
      normalizeIdCard(review.targetIdCard) &&
      normalizeIdCard(review.sourceIdCard) !== normalizeIdCard(review.targetIdCard)
  )
  if (confirmable.length === 0) return 0

  const { getDatabase, run } = await import('../../db/connection')
  const database = await getDatabase()
  let saved = 0
  for (const review of confirmable) {
    await run(
      database,
      `INSERT INTO monthly_payroll_identity_aliases (
         worksheet_name, source_name, source_id_card, target_name, target_id_card, confirmed_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(worksheet_name, source_id_card, target_id_card)
       DO UPDATE SET
         source_name = excluded.source_name,
         target_name = excluded.target_name,
         updated_at = CURRENT_TIMESTAMP`,
      [
        review.worksheetName,
        text(review.sourceName),
        normalizeIdCard(review.sourceIdCard),
        text(review.targetName),
        normalizeIdCard(review.targetIdCard)
      ]
    )
    saved += 1
  }
  return saved
}
