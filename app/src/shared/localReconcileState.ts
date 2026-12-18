/**
 * 三张工资表某月内容的**指纹**（纯函数）。
 *
 * 用途只剩一个：月结自动结转历史时，如果该月的本地快照已经封存过，就用指纹比一比
 * "三张表后来有没有又被改动过"——改过就拒绝直接月结，而不是拿新数据悄悄盖掉旧档案。
 * 见 main/services/localSalarySnapshot.ts 的 saveAutomaticMonthCloseHistory。
 *
 * 指纹用 FNV-1a 64 位，不是密码学哈希：这里防的是"改了没发现"，不是防篡改。
 * 放在 shared 里、不引 node:crypto，是为了渲染层和测试都能直接用。
 *
 * 这个文件原先还带着「月结验收比对」的留痕与封存门禁
 * （ReconcileBatchMeta / evaluateSealReconcileGate / salaryReconcile.ts 整份比对算法）。
 * 普通工资月结**不要求验收比对**是已确认的业务规则（见 AGENTS.md「Monthly Close」），
 * 那套门禁从来没有接到任何调用路径上，2026-09-19 随死代码清理一并删除。
 * 真要重新引入一体化↔本地的逐字段验收，那是新功能，按功能冻结规则先确认。
 */

export type ReconcileRow = {
  idCard: string
  name: string
  values: Record<string, unknown>
}

/**
 * 数值化归一，吸收 1234.5 / "1234.50" 这类同值不同写法，避免误判成"改过"。
 *
 * 长度超过 15 位的不做数值化：证件号码是 18 位，转成 number 会丢精度，
 * 保留原文本更稳妥（这里要的是稳定，不是紧凑）。
 */
function normalizeValue(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (raw.length <= 15) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) return parsed.toFixed(4)
  }
  return raw
}

/** FNV-1a 64 位，用 BigInt 保证跨平台结果一致。 */
function fnv1a64(text: string): string {
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  let hash = 0xcbf29ce484222325n
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * 三张表某月内容的指纹。
 *
 * 先按证件号码排序、再按字段名排序，保证与查询顺序无关——否则换一次
 * SELECT 顺序就会假报"数据变了"。
 */
export function computeLocalReconcileFingerprint(rows: readonly ReconcileRow[]): string {
  const lines = rows
    .map((row) => {
      const fields = Object.keys(row.values)
        .sort()
        .map((field) => `${field}=${normalizeValue(row.values[field])}`)
        .join('')
      return `${String(row.idCard ?? '').trim().toUpperCase()}${fields}`
    })
    .sort()
  return `${rows.length}:${fnv1a64(lines.join(''))}`
}
