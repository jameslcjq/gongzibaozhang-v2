// 同步表分类登记（方案阶段 A / 决策 9）。
//
// 每张数据表必须显式归入以下三类之一，程序启动时校验不存在未分类的表；
// 日后新增任何表必须先在这里登记分类，否则启动校验会报出未登记表。
//
//   - 'sync'    原始业务数据：人工录入 / 文件导入产生的业务事实，参与离线增量同步。
//   - 'local'   本机数据：导入台账、缓存、机器绑定内容、诊断日志等，不出本机。
//   - 'derived' 派生数据：可由本机原始数据重算得出（如人员状态索引），不同步、各机自算。
//
// 说明：
//   - 工作表业务表（在职工资、预算在职…）由元数据动态建表，统一按 'sync' 处理，
//     个别存疑项以 needsReview 标注。它们的派生"列"（md_status / 人员状态等）在变更
//     捕获层按列过滤，不影响本表的表级分类。
//   - 同步机制自身的基础表（sync_*）是本机台账，永不进入同步范围，单列在
//     SYNC_INFRA_TABLES，不计入业务分类。
//   - needsReview 标注的是"业务判断尚待确认"的表：默认分类可用，但最终归类应经业务确认。

export type SyncClass = 'sync' | 'local' | 'derived'

export interface SyncTableRule {
  /** SQLite 中的表名（工作表业务表为中文表名）。 */
  table: string
  /** 同步分类。 */
  syncClass: SyncClass
  /** 归类理由。 */
  note: string
  /** 业务判断待确认：默认分类可用，最终归类需业务确认。 */
  needsReview?: boolean
  /** 含机器相关的绝对路径列，需按第 6 节做附件库相对引用迁移。 */
  hasFilePathColumns?: boolean
  /** 旧交换包链路，随方案第 2.1 节下线；保留仅为历史，不进入新同步。 */
  deprecated?: boolean
  /** app_settings 专用：表级登记为 sync，实际按 key 白名单过滤（决策 11）。 */
  keyWhitelistSplit?: boolean
}

// 同步机制自身的基础表：本机台账，永不同步，也不纳入业务分类校验。
export const SYNC_INFRA_TABLES: readonly string[] = [
  'sync_nodes',
  'sync_table_registry',
  'sync_change_log',
  'sync_peer_cursors',
  'sync_received_changes',
  'sync_conflicts',
  'sync_runtime_flags',
  'sync_local_state',
  'sync_record_revisions',
  'sync_baseline_progress',
  'sync_runs'
]

// 迁移追踪表（报账侧），属基础设施，不参与业务同步。
const INFRA_TABLES: readonly string[] = ['reimbursement_migrations']

// 工作表业务表中，表级分类不按默认 'sync' 处理、或需业务确认的个别项。
const WORKSHEET_TABLE_OVERRIDES: Record<string, Pick<SyncTableRule, 'syncClass' | 'note' | 'needsReview'>> = {
  人员明细导出: {
    syncClass: 'sync',
    note: '已停用（2.6.43）：调整房补改为直接读下载的电子表格，不再入库；表只保留旧数据，照常同步以免两端结构不一致。'
  }
}

// 非工作表的静态表（系统表 / 服务表 / 报账表）分类登记。
const STATIC_TABLE_RULES: SyncTableRule[] = [
  // ── 系统表（db/connection.ts）──────────────────────────────────────
  {
    table: 'app_settings',
    syncClass: 'sync',
    keyWhitelistSplit: true,
    note: '业务配置与本机配置混存；表级登记为 sync，按 key 白名单过滤，dataSourceMode 等业务项同步、导入目录/盘符等本机项不同步（决策 11）。'
  },
  { table: 'import_batches', syncClass: 'local', note: '导入批次台账，按节点各自记录导入动作；产生的业务行另行同步。' },
  { table: 'import_batch_rows', syncClass: 'local', note: '导入批次明细，随 import_batches 本地留存。' },
  {
    table: 'monthly_payroll_runs',
    syncClass: 'sync',
    hasFilePathColumns: true,
    note: '月结业务记录；source_*_path/archive_dir 等路径列按第 6 节迁移为附件库相对引用；exchange_* 列随旧交换包下线（第 2.1 节）。'
  },
  {
    table: 'monthly_payroll_backpay_push_ledger',
    syncClass: 'sync',
    note: '补发累加导入的永久防重复账本；独立于可删除的报账记录，两端都必须保留成功或结果不明的业务键。'
  },
  {
    table: 'monthly_payroll_source_versions',
    syncClass: 'sync',
    hasFilePathColumns: true,
    note: '月结来源文件版本业务记录；file_path/archive_path 按第 6 节迁移。'
  },
  { table: 'monthly_payroll_identity_aliases', syncClass: 'sync', note: '人员身份别名业务决策，需同步以保证两端一致。' },
  { table: 'exchange_packages', syncClass: 'local', deprecated: true, note: '旧交换包记录，随第 2.1 节下线，仅作历史，不进入新同步。' },
  { table: 'import_logs', syncClass: 'local', note: '导入日志，按节点本地留存。' },
  {
    table: 'workflow_runs',
    syncClass: 'sync',
    note: '工作流执行日志，作为可追溯业务执行历史同步（业务确认：操作日志需同步，含只在内网运行的客户端）。'
  },
  {
    table: 'field_mappings',
    syncClass: 'derived',
    note: '工作表字段到本机列的映射，由元数据推导（主进程无写入路径、无人工编辑），各机自算，不同步。'
  },
  { table: 'lookup_failures', syncClass: 'local', note: '对照查找失败诊断记录，本机诊断用途。' },
  { table: 'personnel_status_index', syncClass: 'derived', note: '人员状态索引，每次启动按三张工资表全量重算（connection.ts）。' },
  { table: 'pivot_configs', syncClass: 'sync', deprecated: true, note: '历史透视配置；统计分析模块已移除，旧数据继续保留。' },
  { table: 'mail_accounts', syncClass: 'local', deprecated: true, note: '历史邮件附件功能账户；功能已删除，旧数据仅留存，不再读取。' },
  { table: 'mail_download_rules', syncClass: 'local', deprecated: true, note: '历史邮件附件下载规则；功能已删除，旧数据仅留存。' },
  { table: 'mail_download_records', syncClass: 'local', deprecated: true, note: '历史邮件附件去重记录；功能已删除，旧数据仅留存。' },
  { table: 'mail_download_logs', syncClass: 'local', deprecated: true, note: '历史邮件附件日志；功能已删除，旧数据仅留存。' },
  {
    table: 'operation_batches',
    syncClass: 'sync',
    note: '手动操作批次审计，作为业务操作历史同步（业务确认：操作日志需同步）。子表 record_change_logs / file_operation_logs 必须随之同步以保持外键完整。'
  },
  { table: 'record_change_logs', syncClass: 'sync', note: '记录变更审计明细（外键挂 operation_batches），随主表同步。' },
  { table: 'file_operation_logs', syncClass: 'sync', note: '文件操作审计（外键挂 operation_batches），随主表同步；file_path 为历史审计值，非活引用，不需附件库解析。' },

  // ── 服务表 ─────────────────────────────────────────────────────────
  { table: 'history_salary_periods', syncClass: 'sync', note: '历史工资期间业务记录。' },
  { table: 'history_salary_records', syncClass: 'sync', note: '历史工资明细业务记录。' },
  {
    table: 'payroll_annual_reports',
    syncClass: 'sync',
    note: '工资年报按年度保存的生成参数与 42 列明细快照（不含本机文件路径），随业务双机同步。'
  },

  // 工资档案仅在归档机使用。普通基线及增量均不传档案，不按前缀放行新表。
  { table: 'archive_units', syncClass: 'local', note: '归档单位与中台学校标识映射。' },
  { table: 'archive_people', syncClass: 'local', note: '单位内档案号与中台人员标识映射。' },
  { table: 'archive_positions', syncClass: 'local', note: '历史任期及人员编号。' },
  { table: 'archive_files', syncClass: 'local', note: '原件哈希及大小，不含图片。' },
  { table: 'archive_pages', syncClass: 'local', note: '档案批次页序和原件引用。' },
  { table: 'archive_runs', syncClass: 'local', note: '本机识别版本与版式。' },
  { table: 'archive_rows', syncClass: 'local', note: '识别原文及续行标识。' },
  { table: 'archive_revisions', syncClass: 'local', note: '人工复核版本及经办记录。' },
  { table: 'archive_bindings', syncClass: 'local', note: '档案人员关联及撤销记录。' },
  { table: 'archive_identities', syncClass: 'local', note: '人员身份哈希映射与撤销记录。' },
  { table: 'archive_events', syncClass: 'local', note: '资格、聘任、审批与待遇变动事件（含中台事件预留列）。' },
  { table: 'archive_jobs', syncClass: 'local', note: '本机识别、导入、离线备份与协同任务状态。' },
  { table: 'archive_file_locations', syncClass: 'local', note: '本机原件设备可用性与核验状态，不含绝对路径。' },
  { table: 'archive_activity', syncClass: 'local', note: '档案本机操作不可变审计日志。' },
  { table: 'archive_match_index', syncClass: 'derived', note: '档案与历史工资对照派生索引，可随时重建。' },

  // ── 临时人员工资社保 ────────────────────────────────────────────────
  // 与三张工资表零耦合：自己的期间、自己的归档，不参与月结前滚。业务数据整表同步，
  // 机器本地路径单列一张 local 表，不做列级过滤。
  {
    table: 'temporary_payroll_periods',
    syncClass: 'sync',
    note: '临时人员月度台账与归档状态；导入或人工更正保留版本，金额来源、资金配置及解析内容指纹随业务同步。'
  },
  { table: 'temporary_payroll_records', syncClass: 'sync', note: '临时人员逐人月度工资与五险一金明细。' },
  {
    table: 'temporary_payroll_declaration_rows',
    syncClass: 'sync',
    note: '社保申报文件逐行留存（人数、缴费类型、费款所属期），人数关卡与跨期过滤的依据。'
  },
  { table: 'temporary_payroll_reconciliations', syncClass: 'sync', note: '临时人员月度核对结果快照。' },
  {
    table: 'temporary_payroll_outputs',
    syncClass: 'sync',
    note: '临时人员凭证参数与报表快照；入库是为了另一台机器据快照重出报表（在职侧凭证只出文件，这里刻意多一层）。'
  },
  {
    table: 'temporary_payroll_local_files',
    syncClass: 'local',
    hasFilePathColumns: true,
    note: '临时人员原始文件与输出文件的本机绝对路径；路径在另一台机器上无意义，原始文件本体也不随数据包传输。'
  },
  {
    table: 'funding_report',
    syncClass: 'sync',
    hasFilePathColumns: true,
    deprecated: true,
    note: '历史经费年报记录；功能已移除，旧数据继续保留且本机输出路径不跨机同步。'
  },
  { table: 'funding_report_data', syncClass: 'sync', deprecated: true, note: '历史经费年报明细；功能已移除，旧数据继续保留。' },

  // ── 报账表（2026-12-15 已删除功能，表与旧数据保留，全部标记 deprecated: true）──
  // 报账业务已迁往网页版，桌面端不再建表、不再写入、不再参与双机同步；
  // 必须保留静态登记，确保老生产库升级后通过启动严格校验。
  { table: 'payment_voucher', syncClass: 'sync', deprecated: true, note: '历史付款凭证表；报账模块已移除，旧数据继续保留。' },
  { table: 'voucher_detail', syncClass: 'sync', deprecated: true, note: '历史凭证明细表；报账模块已移除，旧数据继续保留。' },
  { table: 'comparison', syncClass: 'sync', deprecated: true, note: '历史比对汇总表；报账模块已移除，旧数据继续保留。' },
  { table: 'account_subject', syncClass: 'sync', deprecated: true, note: '历史会计科目对照表；报账模块已移除，旧数据继续保留。' },
  { table: 'invoice', syncClass: 'sync', hasFilePathColumns: true, deprecated: true, note: '历史发票登记表；报账模块已移除，旧数据继续保留。' },
  { table: 'balance', syncClass: 'sync', deprecated: true, note: '历史余额表；报账模块已移除，旧数据继续保留。' },
  { table: 'integration', syncClass: 'sync', deprecated: true, note: '历史报账一体化对照表；报账模块已移除，旧数据继续保留。' },
  { table: 'bank_account', syncClass: 'sync', deprecated: true, note: '历史银行账户表；报账模块已移除，旧数据继续保留。' },
  { table: 'school_ref', syncClass: 'sync', deprecated: true, note: '历史学校对照表（报账侧）；报账模块已移除，旧数据继续保留。' },
  { table: 'reimbursement_batch', syncClass: 'sync', hasFilePathColumns: true, deprecated: true, note: '历史报账批次表；报账模块已移除，旧数据继续保留。' },
  { table: 'integrated_direct_payment_entry', syncClass: 'local', deprecated: true, note: '历史一体化直接支付条目表；报账模块已移除，旧数据继续保留。' },
  { table: 'integrated_direct_payment_notice', syncClass: 'local', deprecated: true, note: '历史一体化直接支付通知表；报账模块已移除，旧数据继续保留。' },
  { table: 'mobile_invoice_captures', syncClass: 'sync', hasFilePathColumns: true, deprecated: true, note: '历史扫码发票捕获表；报账模块已移除，旧数据继续保留。' },
  { table: 'ocr_result_cache', syncClass: 'local', deprecated: true, note: '历史发票 OCR 结果缓存；报账模块已移除，旧数据继续保留。' },
  { table: 'ocr_quota_log', syncClass: 'local', deprecated: true, note: '历史发票 OCR 配额记录；报账模块已移除，旧数据继续保留。' },
  { table: 'pending_files', syncClass: 'local', deprecated: true, note: '历史待处理发票文件暂存表；报账模块已移除，旧数据继续保留。' },
  { table: 'reimbursement_source_item', syncClass: 'sync', deprecated: true, note: '历史非发票来源报账明细表；报账模块已移除，旧数据继续保留。' },
  { table: 'travel_application_cache', syncClass: 'local', deprecated: true, note: '历史差旅网页传输缓存；报账模块已移除，旧数据继续保留。' },
  { table: 'travel_application_edit', syncClass: 'sync', deprecated: true, note: '历史差旅登记本地主本；报账模块已移除，旧数据继续保留。' },
  { table: 'reimbursement_push_inbox', syncClass: 'local', deprecated: true, note: '旧报账推送收件箱，随下线（第 2.1 节）。' },
  { table: 'reimbursement_migrations', syncClass: 'local', deprecated: true, note: '历史报账迁移追踪表；报账模块已移除，旧数据继续保留。' },

  // ── 预算模块（**2026-09-19 已删除**，表保留）─────────────────────────
  //
  // 预算三张表报给财政局，一年一次、口径每年变，维护成本远高于使用频率；实际工作
  // 已改由 D 盘「预算」下的 VBS 脚本完成（一体化原样下载的预算人员表 + 工资条 +
  // 人员明细，就地更新后回传），那条链路根本不经过本程序。模块整体删除，做法与
  // 2026-08-08 的经费年报一致：**删功能、留表**。
  //
  // 这几行登记必须留着，而且必须是静态登记：这些表已经从
  // docs/data/worksheets-retained.json 里移除，不再是「工作表业务表」，
  // classifySyncTable 认不出它们；老库里表还在，启动时的严格校验会直接把程序拦停。
  // 新装的库里根本没有这些表，多登记几行无害。
  //
  // 退休养老金同批删除：它在代码里只剩一致性审计提过一次，生产库 0 行。
  { table: '预算在职', syncClass: 'sync', deprecated: true, note: '历史预算三表之一；预算模块已移除，旧数据继续保留。' },
  { table: '预算退休', syncClass: 'sync', deprecated: true, note: '历史预算三表之一；预算模块已移除，旧数据继续保留。' },
  { table: '预算其他', syncClass: 'sync', deprecated: true, note: '历史预算三表之一；预算模块已移除，旧数据继续保留。' },
  { table: '预算行政在职', syncClass: 'sync', deprecated: true, note: '历史行政预算表；生产库从未写入过，预算模块已移除。' },
  { table: '预算行政离退休', syncClass: 'sync', deprecated: true, note: '历史行政预算表；生产库从未写入过，预算模块已移除。' },
  { table: '退休养老金', syncClass: 'sync', deprecated: true, note: '历史表；生产库 0 行，随预算模块一并停用。' },
  // 工资年报同理（2026-09-22 删除模块、保留数据）：已从 worksheets-retained.json 移除，
  // 必须静态登记，否则老库里这张表会让启动校验拦停程序。
  { table: '工资年报', syncClass: 'sync', deprecated: true, note: '历史工资年报数据；年报模块已移除，旧数据继续保留。' },
  // 人事管理七表及两张工资等级对照表（2026-11-27 剥离移除，表与旧数据保留）：
  // 已从 worksheets-retained.json 移除，必须静态登记，否则升级老库在启动严格校验下无法进入。
  { table: '人事信息', syncClass: 'sync', deprecated: true, note: '历史人事信息主表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '在编教职工基本信息', syncClass: 'sync', deprecated: true, note: '历史在编教职工登记表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '教职工学历', syncClass: 'sync', deprecated: true, note: '历史教职工学历子表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '教职工教师资格', syncClass: 'sync', deprecated: true, note: '历史教职工教师资格子表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '教职工任教信息', syncClass: 'sync', deprecated: true, note: '历史教职工任教信息子表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '教职工工作履历', syncClass: 'sync', deprecated: true, note: '历史教职工工作履历子表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '职级简历', syncClass: 'sync', deprecated: true, note: '历史职级简历表；人事管理模块已剥离，旧数据继续保留。' },
  { table: '岗位工资对照', syncClass: 'sync', deprecated: true, note: '历史岗位工资对照表；随人事管理模块剥离一并停用，旧数据继续保留。' },
  { table: '薪级工资对照', syncClass: 'sync', deprecated: true, note: '历史薪级工资对照表；随人事管理模块剥离一并停用，旧数据继续保留。' },

  // ── 历史遗留表（本版本已不再创建，只存在于升级上来的旧库）──────────────
  //
  // 独立报账版时期的本机手机同步服务端 + 旧同步方案 + 旧科目表命名，代码里已无任何
  // CREATE / INSERT 路径。全部登记为 local：不同步、不清理（一键清空里仍会清），
  // 留着只是让启动校验能通过。全新安装的库里没有这些表，登记多余也无害。
  //
  // 不要因为"看着没用"就从这里删掉——删掉等于让所有老库在严格校验下开不了机。
  { table: 'invoice_captures', syncClass: 'local', deprecated: true, note: '历史遗留：旧手机扫码服务记录，已由 mobile_invoice_captures 取代。' },
  { table: 'invoice_attachments', syncClass: 'local', deprecated: true, note: '历史遗留：旧手机扫码附件表，附件已并入 mobile_invoice_captures.attachments_json。' },
  { table: 'sync_events', syncClass: 'local', deprecated: true, note: '历史遗留：旧手机同步事件表，与现统一同步无关。' },
  { table: 'mobile_accounts', syncClass: 'local', deprecated: true, note: '历史遗留：旧本机手机服务端账号表。' },
  { table: 'mobile_account_units', syncClass: 'local', deprecated: true, note: '历史遗留：旧本机手机服务端账号—单位关联表。' },
  { table: 'desktop_clients', syncClass: 'local', deprecated: true, note: '历史遗留：旧本机手机服务端的桌面客户端登记表，机器绑定。' },
  { table: 'users', syncClass: 'local', deprecated: true, note: '历史遗留：旧本机手机服务端用户表，与现登录账户无关。' },
  { table: 'units', syncClass: 'local', deprecated: true, note: '历史遗留：旧本机手机服务端单位表。' },
  { table: 'unit_members', syncClass: 'local', deprecated: true, note: '历史遗留：旧本机手机服务端单位成员表。' },
  { table: 'account_subjects', syncClass: 'local', deprecated: true, note: '历史遗留：旧科目表复数命名，现用 account_subject。' }
]

const STATIC_RULE_BY_TABLE = new Map(STATIC_TABLE_RULES.map((rule) => [rule.table, rule]))

/** 是否为 SQLite 内部表 / 同步基础表 / 迁移追踪等基础设施表（不参与业务分类校验）。 */
export function isInfraOrInternalTable(table: string): boolean {
  if (table.startsWith('sqlite_')) return true
  if (SYNC_INFRA_TABLES.includes(table)) return true
  if (INFRA_TABLES.includes(table)) return true
  return false
}

/**
 * 解析某张表的分类规则。
 * @param table 表名
 * @param worksheetTables 当前元数据中的工作表业务表名集合
 * @returns 命中规则；未登记返回 undefined
 */
export function classifySyncTable(
  table: string,
  worksheetTables: ReadonlySet<string>
): SyncTableRule | undefined {
  const staticRule = STATIC_RULE_BY_TABLE.get(table)
  if (staticRule) return staticRule
  if (worksheetTables.has(table)) {
    const override = WORKSHEET_TABLE_OVERRIDES[table]
    if (override) return { table, ...override }
    return { table, syncClass: 'sync', note: '工作表业务表，作为原始业务数据同步。' }
  }
  return undefined
}

/**
 * 找出未登记分类的表（基础设施表不计）。
 * @param liveTables 数据库中实际存在的表名
 * @param worksheetTables 当前元数据中的工作表业务表名集合
 */
export function findUnclassifiedTables(
  liveTables: readonly string[],
  worksheetTables: ReadonlySet<string>
): string[] {
  const unclassified: string[] = []
  for (const table of liveTables) {
    if (isInfraOrInternalTable(table)) continue
    if (!classifySyncTable(table, worksheetTables)) unclassified.push(table)
  }
  return unclassified
}

/** 全部静态登记规则（供播种与测试）。 */
export function listStaticSyncTableRules(): readonly SyncTableRule[] {
  return STATIC_TABLE_RULES
}
