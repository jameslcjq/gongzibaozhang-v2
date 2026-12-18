import { describe, expect, it } from 'vitest'
import {
  SYNC_INFRA_TABLES,
  classifySyncTable,
  findUnclassifiedTables,
  isInfraOrInternalTable,
  listStaticSyncTableRules
} from '../../src/shared/syncTableRegistry'
import {
  isSynchronizedBusinessColumn,
  type SyncColumnDescriptor
} from '../../src/shared/sync/columnPolicy'

// 当前系统中实际存在的工作表业务表（docs/data/worksheets-retained.json 的表名）。
// 与 docs/data/worksheets-retained.json 保持一致。预算六张表已于 2026-09-19 从元数据移除，
// 因此**不在这里**——它们只能靠 STATIC_TABLE_RULES 的静态登记被认出来，见下面那条用例。
const WORKSHEET_TABLES = new Set<string>([
  '在职工资', '退休工资', '其他工资',
  '绩效工资', '乡镇补贴', '新房补',
  '乡镇工作年限对照', '学校对照表',
  '人员明细导出',
  '社保明细', '个税明细', '公积金明细'
])

// 系统表（db/connection.ts）+ 服务表 + 报账表（reimbursement/db/migrations）。
const NON_WORKSHEET_TABLES = [
  // 系统表
  'app_settings', 'import_batches', 'import_batch_rows', 'monthly_payroll_runs', 'monthly_payroll_backpay_push_ledger',
  'monthly_payroll_source_versions', 'monthly_payroll_identity_aliases', 'exchange_packages',
  'import_logs', 'workflow_runs', 'field_mappings', 'lookup_failures', 'personnel_status_index',
  'pivot_configs', 'mail_accounts', 'mail_download_rules', 'mail_download_records',
  'mail_download_logs', 'operation_batches', 'record_change_logs', 'file_operation_logs',
  // 服务表
  'history_salary_periods', 'history_salary_records', 'funding_report', 'funding_report_data',
  // 报账表
  'payment_voucher', 'voucher_detail', 'comparison', 'account_subject', 'invoice', 'balance',
  'integration', 'bank_account', 'school_ref', 'reimbursement_batch', 'reimbursement_source_item',
  'integrated_direct_payment_entry', 'integrated_direct_payment_notice', 'mobile_invoice_captures',
  'ocr_result_cache', 'ocr_quota_log', 'pending_files', 'reimbursement_push_inbox',
  'reimbursement_migrations', 'travel_application_cache', 'travel_application_edit'
]

// 升级上来的旧库里真实存在、但本版本已不再创建的表（两台实例机的库都有这 10 张）。
// 启动校验是严格模式：这些表一旦从登记表里掉出去，所有老库都开不了机。
const LEGACY_TABLES_IN_LIVE_DATABASES = [
  'invoice_captures', 'invoice_attachments', 'sync_events',
  'mobile_accounts', 'mobile_account_units', 'desktop_clients',
  'users', 'units', 'unit_members', 'account_subjects'
]

describe('同步表分类登记', () => {
  it('全部已知表都已登记分类，无遗漏', () => {
    const live = [...WORKSHEET_TABLES, ...NON_WORKSHEET_TABLES]
    expect(findUnclassifiedTables(live, WORKSHEET_TABLES)).toEqual([])
  })

  // ★启动校验已改为严格模式（未登记表直接阻断启动）。老库里这 10 张历史遗留表
  // 代码已不再创建，看着"没用"，但删掉登记等于让所有升级用户开不了机。
  it('老库里的历史遗留表必须保持已登记，且归为本机不同步', () => {
    expect(findUnclassifiedTables(LEGACY_TABLES_IN_LIVE_DATABASES, WORKSHEET_TABLES)).toEqual([])
    for (const table of LEGACY_TABLES_IN_LIVE_DATABASES) {
      const rule = classifySyncTable(table, WORKSHEET_TABLES)
      expect(rule?.syncClass, `${table} 不应参与同步`).toBe('local')
      expect(rule?.deprecated, `${table} 应标记为历史遗留`).toBe(true)
    }
  })

  // ★预算模块 2026-09-19 整体删除，六张表已从 worksheets-retained.json 移除，
  // 因此它们**不再是工作表业务表**，只能靠 STATIC_TABLE_RULES 里的静态登记被认出来。
  // 删掉这几行登记 = 所有升级上来的老库（表还在）在严格校验下开不了机。
  it('已删除的预算相关表必须保持静态登记，且不再参与同步', () => {
    const removed = ['预算在职', '预算退休', '预算其他', '预算行政在职', '预算行政离退休', '退休养老金']
    // 关键：这里故意用**不含**这些表的工作表集合，模拟删除后的元数据
    expect(findUnclassifiedTables(removed, WORKSHEET_TABLES)).toEqual([])
    for (const table of removed) {
      const rule = classifySyncTable(table, WORKSHEET_TABLES)
      expect(rule, `${table} 必须仍有静态登记`).toBeTruthy()
      expect(rule?.deprecated, `${table} 应标记为已停用`).toBe(true)
    }
  })

  it('已剥离的人事管理七表与岗位/薪级对照表必须保持静态登记，且标记为已停用', () => {
    const removed = [
      '人事信息',
      '在编教职工基本信息',
      '教职工学历',
      '教职工教师资格',
      '教职工任教信息',
      '教职工工作履历',
      '职级简历',
      '岗位工资对照',
      '薪级工资对照'
    ]
    expect(findUnclassifiedTables(removed, WORKSHEET_TABLES)).toEqual([])
    for (const table of removed) {
      const rule = classifySyncTable(table, WORKSHEET_TABLES)
      expect(rule, `${table} 必须仍有静态登记`).toBeTruthy()
      expect(rule?.deprecated, `${table} 应标记为已停用`).toBe(true)
    }
  })

  it('已移除的报账模块 21 张旧表必须保持静态登记并全部标记 deprecated，确保老库升级通过校验且不再参与同步', () => {
    const removedReimbursement = [
      'payment_voucher', 'voucher_detail', 'comparison', 'account_subject', 'invoice', 'balance',
      'integration', 'bank_account', 'school_ref', 'reimbursement_batch', 'reimbursement_source_item',
      'integrated_direct_payment_entry', 'integrated_direct_payment_notice', 'mobile_invoice_captures',
      'ocr_result_cache', 'ocr_quota_log', 'pending_files', 'reimbursement_push_inbox',
      'reimbursement_migrations', 'travel_application_cache', 'travel_application_edit'
    ]
    expect(findUnclassifiedTables(removedReimbursement, WORKSHEET_TABLES)).toEqual([])
    for (const table of removedReimbursement) {
      const rule = classifySyncTable(table, WORKSHEET_TABLES)
      expect(rule, `${table} 必须仍有静态登记`).toBeTruthy()
      expect(rule?.deprecated, `${table} 应标记为已停用`).toBe(true)
    }
  })

  it('未登记的新表会被检出', () => {
    const live = ['在职工资', 'some_new_unregistered_table']
    expect(findUnclassifiedTables(live, WORKSHEET_TABLES)).toEqual(['some_new_unregistered_table'])
  })

  it('工资三表归为同步', () => {
    for (const table of ['在职工资', '退休工资', '其他工资']) {
      expect(classifySyncTable(table, WORKSHEET_TABLES)?.syncClass).toBe('sync')
    }
  })

  it('机器绑定 / 缓存 / 导入台账归为本机', () => {
    for (const table of ['mail_accounts', 'ocr_result_cache', 'import_batches', 'lookup_failures']) {
      expect(classifySyncTable(table, WORKSHEET_TABLES)?.syncClass).toBe('local')
    }
  })

  it('临时人员业务表全部参加同步，只有本机路径表留在本机', () => {
    // 与三张工资表零耦合，但按统一同步规则，新增业务表默认必须进同步。
    for (const table of [
      'temporary_payroll_periods',
      'temporary_payroll_records',
      'temporary_payroll_declaration_rows',
      'temporary_payroll_reconciliations',
      'temporary_payroll_outputs'
    ]) {
      expect(classifySyncTable(table, WORKSHEET_TABLES)?.syncClass).toBe('sync')
    }
    // 原始文件与输出文件的绝对路径在另一台机器上无意义，整表不出本机。
    const localFiles = classifySyncTable('temporary_payroll_local_files', WORKSHEET_TABLES)
    expect(localFiles?.syncClass).toBe('local')
    expect(localFiles?.hasFilePathColumns).toBe(true)
  })

  it('可重算数据归为派生', () => {
    expect(classifySyncTable('personnel_status_index', WORKSHEET_TABLES)?.syncClass).toBe('derived')
  })

  it('业务确认需同步的表：操作日志三件套、扫码发票、人员明细导出、比对结果', () => {
    for (const table of [
      'workflow_runs',
      'operation_batches',
      'record_change_logs',
      'file_operation_logs',
      'mobile_invoice_captures',
      '人员明细导出',
      'comparison'
    ]) {
      expect(classifySyncTable(table, WORKSHEET_TABLES)?.syncClass).toBe('sync')
    }
  })

  it('已下线统计分析模块的 pivot_configs 保持静态登记并标记 deprecated', () => {
    const rule = classifySyncTable('pivot_configs', WORKSHEET_TABLES)
    expect(rule?.syncClass).toBe('sync')
    expect(rule?.deprecated).toBe(true)
  })

  it('一体化直接支付两张表暂缓，不进同步（归 local）', () => {
    expect(classifySyncTable('integrated_direct_payment_entry', WORKSHEET_TABLES)?.syncClass).toBe('local')
    expect(classifySyncTable('integrated_direct_payment_notice', WORKSHEET_TABLES)?.syncClass).toBe('local')
  })

  it('dataSourceMode 载体 app_settings 登记为 sync 且标记 key 白名单拆分', () => {
    const rule = classifySyncTable('app_settings', WORKSHEET_TABLES)
    expect(rule?.syncClass).toBe('sync')
    expect(rule?.keyWhitelistSplit).toBe(true)
  })

  it('旧交换包链路标记为 deprecated', () => {
    expect(classifySyncTable('exchange_packages', WORKSHEET_TABLES)?.deprecated).toBe(true)
    expect(classifySyncTable('reimbursement_push_inbox', WORKSHEET_TABLES)?.deprecated).toBe(true)
  })

  it('含绝对路径列的表被标记，供附件库迁移', () => {
    for (const table of [
      'monthly_payroll_runs',
      'monthly_payroll_source_versions',
      'funding_report',
      'invoice',
      'reimbursement_batch'
    ]) {
      expect(classifySyncTable(table, WORKSHEET_TABLES)?.hasFilePathColumns).toBe(true)
    }
  })

  it('发票疑似重复引用是本机行号，不得跨机器同步', () => {
    const registration = { tableName: 'invoice', hasFilePathColumns: true }
    const column: SyncColumnDescriptor = {
      name: 'dup_warning_id',
      type: 'INTEGER',
      notnull: 0,
      dflt_value: null,
      pk: 0
    }

    expect(isSynchronizedBusinessColumn(column, registration)).toBe(false)
  })

  it('同步基础表与 SQLite 内部表被排除，不计入业务分类', () => {
    for (const table of SYNC_INFRA_TABLES) {
      expect(isInfraOrInternalTable(table)).toBe(true)
    }
    expect(isInfraOrInternalTable('sqlite_sequence')).toBe(true)
    expect(isInfraOrInternalTable('reimbursement_migrations')).toBe(true)
    // 基础设施表即使出现在 live 列表也不算未登记
    expect(findUnclassifiedTables(['sync_change_log', 'sqlite_sequence'], WORKSHEET_TABLES)).toEqual([])
  })

  it('每条静态规则的 note 非空，便于界面展示与审阅', () => {
    for (const rule of listStaticSyncTableRules()) {
      expect(rule.note.length).toBeGreaterThan(0)
    }
  })
})

describe('扫码发票捕获的列同步策略', () => {
  const policy = { tableName: 'mobile_invoice_captures', hasFilePathColumns: true }
  const column = (name: string): SyncColumnDescriptor => ({
    name,
    type: 'TEXT',
    notnull: 0,
    dflt_value: null,
    pk: 0
  })
  const syncs = (name: string): boolean => isSynchronizedBusinessColumn(column(name), policy)

  // 业务用法：一台扫码+登记、另一台做后续处理。状态不过机器的话，另一台会把
  // 已登记/已忽略的记录按默认值显示成待处理，既误导人，误点还会重复建发票。
  it('处理状态与登记时间要同步', () => {
    expect(syncs('sync_state')).toBe(true)
    expect(syncs('imported_at')).toBe(true)
  })

  // local_invoice_id 是"对应本机哪张发票"的行号，两台机器同一张发票行号不同；
  // 这张表没有声明外键，同步引擎无法按 sync_uid 映射，搬过去会指向错误的发票。
  it('指向本机发票的行号不能同步', () => {
    expect(syncs('local_invoice_id')).toBe(false)
  })

  it('发票业务字段照常同步', () => {
    for (const name of ['invoice_no', 'total_amount', 'seller_name', 'qr_raw', 'attachments_json']) {
      expect(syncs(name)).toBe(true)
    }
  })
})

describe('报账执行状态的同步边界', () => {
  const policy = { tableName: 'reimbursement_batch', hasFilePathColumns: true }
  const column = (name: string): SyncColumnDescriptor => ({
    name,
    type: 'TEXT',
    notnull: 0,
    dflt_value: null,
    pk: 0
  })
  const syncs = (name: string): boolean => isSynchronizedBusinessColumn(column(name), policy)

  it('本机文件准备状态、路径和原始日志不跨机器', () => {
    expect(syncs('import_status')).toBe(false)
    expect(syncs('import_path')).toBe(false)
    expect(syncs('push_log_path')).toBe(false)
  })

  it('业务执行结果和完成时间跨机器', () => {
    for (const name of ['push_status', 'push_started_at', 'push_finished_at', 'push_message', 'push_result_json', 'last_error']) {
      expect(syncs(name)).toBe(true)
    }
  })
})

describe('工资报账记录的退休回传列同步策略', () => {
  const policy = { tableName: 'monthly_payroll_runs', hasFilePathColumns: true }
  const column = (name: string): SyncColumnDescriptor => ({
    name,
    type: 'TEXT',
    notnull: 0,
    dflt_value: null,
    pk: 0
  })
  const syncs = (name: string): boolean => isSynchronizedBusinessColumn(column(name), policy)

  it('两个退休回传文件的本机路径不跨机器（另一台从快照重出）', () => {
    expect(syncs('retired_salary_import_path')).toBe(false)
    expect(syncs('retired_backpay_path')).toBe(false)
  })

  // 补发是累加导入：推送固定在一台，但两台都要看得到本期哪些补发已经上传过。
  it('逐文件推送结果要跨机器', () => {
    expect(syncs('push_file_results')).toBe(true)
  })
})

describe('差旅登记本地副本与本地修改', () => {
  // 服务器副本两台各自拉取、各自覆盖，做成同步表只会不停冲突；它随时能从服务器重建。
  it('服务器副本缓存只留本机', () => {
    expect(classifySyncTable('travel_application_cache', WORKSHEET_TABLES)?.syncClass).toBe('local')
  })
  // 本地修改是打印和报账的依据，两台必须一致。
  it('本地修改参与两台同步', () => {
    expect(classifySyncTable('travel_application_edit', WORKSHEET_TABLES)?.syncClass).toBe('sync')
  })
})
