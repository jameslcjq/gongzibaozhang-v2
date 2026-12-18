// 同步导入时的「业务唯一约束撞车」：两台机器各自把同一件业务事实记了一遍，
// 对方的行导进来时撞上本机已有行的唯一索引（不是 sync_uid 撞车 —— 那是同一行，走更新）。
//
// 这种情况整包回滚是对的：两条都放进来就是重复记账（同一条差旅报两次、同号批次两份）。
// 问题出在报错本身 —— SQLite 抛的是 `UNIQUE constraint failed: index 'idx_xxx'`，
// 操作员既看不出撞的是哪条记录，也不知道该做什么；而这个包不会被删掉，
// 每次同步都重试、每次同样失败，包里捎带的其他变更全被扣在后面。
// 这里把它翻成一句能照着做的话。

export type UniqueCollisionTarget =
  | { kind: 'columns'; columns: string[] }
  | { kind: 'index'; indexName: string }

/** SQLite 的唯一约束报错有两种写法：点名列，或者只给索引名。 */
export function parseUniqueConstraintError(message: string): UniqueCollisionTarget | null {
  const text = String(message || '')
  if (!/UNIQUE constraint failed/i.test(text)) return null

  const indexMatch = /UNIQUE constraint failed:\s*index\s*'([^']+)'/i.exec(text)
  if (indexMatch) return { kind: 'index', indexName: indexMatch[1] }

  const columnMatch = /UNIQUE constraint failed:\s*(.+)$/i.exec(text)
  if (!columnMatch) return null
  const columns = columnMatch[1]
    .split(',')
    .map((one) => one.trim().split('.').pop() || '')
    .filter(Boolean)
  return columns.length ? { kind: 'columns', columns } : null
}

// 三张表各有各的处理方式，说清楚去哪儿点哪个按钮，比让人自己猜有用得多。
// 这三处正是当前真实存在的撞车点：差旅明细的 (source_type, source_id)、
// 批次号主键、银行账号的 payee_account。
const COLLISION_HINTS: Record<string, string> = {
  reimbursement_source_item:
    '两台机器各自把同一条差旅登记报了账。请在「已报销发票」页选中其中一个批次，点「撤销该批」，再重新同步。',
  reimbursement_batch:
    '两台机器在同一天各自生成了同号批次。请撤销其中一个批次并重新生成报账表，再重新同步。',
  bank_account:
    '两台机器各自录了同一个收款账号。请在「银行账号」页删掉重复的那一条，再重新同步。'
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '空'
  return String(value)
}

/**
 * 拼出给操作员看的说明。key 是撞车的业务键（列名 + 对方那一行的值）。
 * key 为空时（拿不到索引信息）也要给出可用的话，不能退回一句英文。
 */
export function describeUniqueCollision(
  tableName: string,
  key: Array<{ column: string; value: unknown }> = []
): string {
  const business = key.filter((one) => one.column !== 'sync_uid')
  const keyText = business.length
    ? `${business.map((one) => `${one.column}=${formatValue(one.value)}`).join('，')}`
    : '业务唯一键'
  const hint = COLLISION_HINTS[tableName] || '请先在本机撤销或删除其中一条，再重新同步。'
  return [
    `同步导入中止：对方的 ${tableName} 记录与本机已有记录撞了同一个业务键（${keyText}）。`,
    '两台机器各自记了同一件业务事实，两条都收下就是重复记账，所以这个包整体回滚、一条都不导入。',
    hint,
    '处理完再执行一次「同步数据」，这个包会自动重试。'
  ].join('')
}
