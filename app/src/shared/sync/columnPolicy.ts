export interface SyncColumnDescriptor {
  name: string
  type: string
  notnull: number
  dflt_value: unknown
  pk: number
}

export interface SyncColumnTablePolicy {
  tableName: string
  hasFilePathColumns: boolean
}

const INTERNAL_COLUMNS = new Set([
  'sync_uid',
  'md_status',
  'md_status_changed_at',
  'md_status_reason',
  'md_updated_at',
  '人员状态'
])

const LOCAL_ONLY_COLUMNS_BY_TABLE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'monthly_payroll_runs',
    new Set([
      'archive_manifest',
      'exchange_package_id',
      'exchange_package_status',
      'exchange_receipt_id',
      'exchange_receipt_at',
      'quota_match_local_summary'
    ])
  ],
  // 扫码发票捕获：处理状态要过机器。
  // 业务用法是"一台扫码+登记、另一台做后续处理"，状态不同步的话，登记方标成
  // 已登记/已忽略的记录到了另一台会按默认值显示成 pending（待处理）——
  // 列表看着一堆没干的活，实际一件不用干；更糟的是谁手一滑点了登记就会重复建发票。
  // 所以 sync_state / imported_at 纳入同步。
  //
  // local_invoice_id 仍留本机：它是"这条扫码记录对应本机哪张发票"的行号，
  // 两台机器上同一张发票行号不同，而这张表没有声明外键、引擎无法按 sync_uid 映射，
  // 硬搬过去会指向错误的发票。updated_at 同样留本机，只是本地写入的记账时间。
  ['mobile_invoice_captures', new Set(['local_invoice_id', 'updated_at'])],
  // 疑似重复引用保存的是本机 invoice.id。另一台的整数行号没有相同含义；
  // 详情会按收款人、日期、金额实时查重，因此该提示引用只留在生成它的机器。
  ['invoice', new Set(['dup_warning_id'])],
  ['reimbursement_batch', new Set(['import_status', 'updated_at'])]
])

export function isSynchronizedBusinessColumn(
  column: SyncColumnDescriptor,
  registration: SyncColumnTablePolicy
): boolean {
  if (INTERNAL_COLUMNS.has(column.name)) return false
  if (column.name === 'id' && column.pk > 0 && /INT/i.test(column.type)) return false
  if (LOCAL_ONLY_COLUMNS_BY_TABLE.get(registration.tableName)?.has(column.name)) return false
  if (
    registration.hasFilePathColumns &&
    (
      /(^|_)(file_?)?path($|_)/i.test(column.name) ||
      /(^|_)archive_dir$/i.test(column.name)
    )
  ) {
    return false
  }
  return true
}
