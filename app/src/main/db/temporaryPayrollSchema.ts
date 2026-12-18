import { all, run, type DatabaseConnection } from './connection'

/**
 * 临时人员工资社保建表。
 *
 * 方案见 `docs/已实施-临时人员工资社保.md`。几条不能动的约束：
 *
 *   - 独立明细与版本表保持不变；2026-10-17 经用户确认纳入统一月结，
 *     以独立“临时工资”类别写入现有历史 JSON，随正式工资期间前滚；
 *   - **整月替换并保留版本**（与三张表「非空只增不改」相反，理由见方案第四节），
 *     所以期间表按 `import_version` 多版本共存，只有一条 `is_current`；
 *   - 金额按险种、按缴费方展开成独立列而不是 JSON：核对要逐险种 SUM，
 *     而且单位部分要分落五个部门经济科目，塞进 JSON 会让每次核对都要全表反序列化；
 *   - **机器本地的路径单独放一张表**（`temporary_payroll_local_files`，登记为 local），
 *     不靠列级过滤——业务表整表进同步，路径整表不出本机，边界一眼可见。
 */
export async function ensureTemporaryPayrollSchema(database: DatabaseConnection): Promise<void> {
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS temporary_payroll_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_key TEXT NOT NULL,
      unit_code TEXT NOT NULL DEFAULT '',
      unit_name TEXT NOT NULL DEFAULT '',
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      import_version INTEGER NOT NULL DEFAULT 1,
      is_current INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft',
      source_file_name TEXT NOT NULL DEFAULT '',
      source_content_hash TEXT NOT NULL DEFAULT '',
      version_source TEXT NOT NULL DEFAULT 'import',
      has_manual_edits INTEGER NOT NULL DEFAULT 0,
      funding_json TEXT NOT NULL DEFAULT '{}',
      row_count INTEGER NOT NULL DEFAULT 0,
      people_count INTEGER NOT NULL DEFAULT 0,
      gross_pay REAL NOT NULL DEFAULT 0,
      deduction_total REAL NOT NULL DEFAULT 0,
      net_pay REAL NOT NULL DEFAULT 0,
      employer_total REAL NOT NULL DEFAULT 0,
      personal_tax REAL NOT NULL DEFAULT 0,
      salary_payment_status TEXT NOT NULL DEFAULT 'unpaid',
      insurance_payment_status TEXT NOT NULL DEFAULT 'unpaid',
      housing_payment_status TEXT NOT NULL DEFAULT 'unpaid',
      remark TEXT NOT NULL DEFAULT '',
      has_coverage_flags INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(unit_key, year, month, import_version)
    )`
  )
  await run(
    database,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_temporary_payroll_periods_current
     ON temporary_payroll_periods(unit_key, year, month) WHERE is_current = 1`
  )

  await run(
    database,
    `CREATE TABLE IF NOT EXISTS temporary_payroll_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES temporary_payroll_periods(id) ON DELETE CASCADE,
      row_index INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      id_card TEXT NOT NULL DEFAULT '',
      department TEXT NOT NULL DEFAULT '',
      job_title TEXT NOT NULL DEFAULT '',
      business_type TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL DEFAULT '',
      bank_account TEXT NOT NULL DEFAULT '',
      tax_income_category TEXT NOT NULL DEFAULT '',
      basic_salary REAL NOT NULL DEFAULT 0,
      allowance REAL NOT NULL DEFAULT 0,
      performance REAL NOT NULL DEFAULT 0,
      overtime REAL NOT NULL DEFAULT 0,
      other_salary REAL NOT NULL DEFAULT 0,
      back_pay REAL NOT NULL DEFAULT 0,
      gross_pay REAL NOT NULL DEFAULT 0,
      pension_personal REAL NOT NULL DEFAULT 0,
      medical_basic_personal REAL NOT NULL DEFAULT 0,
      medical_large_personal REAL NOT NULL DEFAULT 0,
      unemployment_personal REAL NOT NULL DEFAULT 0,
      housing_personal REAL NOT NULL DEFAULT 0,
      personal_tax REAL NOT NULL DEFAULT 0,
      attendance_deduction REAL NOT NULL DEFAULT 0,
      back_deduction REAL NOT NULL DEFAULT 0,
      other_deduction REAL NOT NULL DEFAULT 0,
      deduction_total REAL NOT NULL DEFAULT 0,
      net_pay REAL NOT NULL DEFAULT 0,
      pension_employer REAL NOT NULL DEFAULT 0,
      medical_basic_employer REAL NOT NULL DEFAULT 0,
      medical_large_employer REAL NOT NULL DEFAULT 0,
      unemployment_employer REAL NOT NULL DEFAULT 0,
      injury_employer REAL NOT NULL DEFAULT 0,
      maternity_employer REAL NOT NULL DEFAULT 0,
      housing_employer REAL NOT NULL DEFAULT 0,
      employer_total REAL NOT NULL DEFAULT 0,
      coverage_pension INTEGER NOT NULL DEFAULT 0,
      coverage_medical INTEGER NOT NULL DEFAULT 0,
      coverage_unemployment INTEGER NOT NULL DEFAULT 0,
      coverage_injury INTEGER NOT NULL DEFAULT 0,
      coverage_maternity INTEGER NOT NULL DEFAULT 0,
      coverage_housing INTEGER NOT NULL DEFAULT 0,
      coverage_known_mask INTEGER NOT NULL DEFAULT 0,
      base_pension REAL NOT NULL DEFAULT 0,
      base_medical REAL NOT NULL DEFAULT 0,
      base_unemployment REAL NOT NULL DEFAULT 0,
      base_injury REAL NOT NULL DEFAULT 0,
      base_maternity REAL NOT NULL DEFAULT 0,
      base_housing REAL NOT NULL DEFAULT 0,
      insurance_only INTEGER NOT NULL DEFAULT 0,
      amount_sources_json TEXT NOT NULL DEFAULT '{}',
      remark TEXT NOT NULL DEFAULT ''
    )`
  )
  await run(
    database,
    'CREATE INDEX IF NOT EXISTS idx_temporary_payroll_records_period ON temporary_payroll_records(period_id)'
  )
  await run(
    database,
    'CREATE INDEX IF NOT EXISTS idx_temporary_payroll_records_id_card ON temporary_payroll_records(id_card)'
  )

  // 申报文件的逐行留存。现有 socialSecuritySummary 把整份文件压成「品目 → 金额」，
  // 人数、缴费类型、单位编号都没留下，人数关卡和跨期过滤做不了，所以另存一份原始行。
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS temporary_payroll_declaration_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES temporary_payroll_periods(id) ON DELETE CASCADE,
      row_index INTEGER NOT NULL,
      source_sheet TEXT NOT NULL DEFAULT '',
      unit_code TEXT NOT NULL DEFAULT '',
      period_start TEXT NOT NULL DEFAULT '',
      period_end TEXT NOT NULL DEFAULT '',
      headcount INTEGER NOT NULL DEFAULT 0,
      charge_type TEXT NOT NULL DEFAULT '',
      project_name TEXT NOT NULL DEFAULT '',
      item_name TEXT NOT NULL DEFAULT '',
      contribution_wage REAL NOT NULL DEFAULT 0,
      contribution_base REAL NOT NULL DEFAULT 0,
      rate REAL NOT NULL DEFAULT 0,
      payable_amount REAL NOT NULL DEFAULT 0,
      reduction_amount REAL NOT NULL DEFAULT 0,
      supplement_amount REAL NOT NULL DEFAULT 0,
      offset_amount REAL NOT NULL DEFAULT 0,
      actual_amount REAL NOT NULL DEFAULT 0,
      classified_item TEXT NOT NULL DEFAULT '',
      classified_side TEXT NOT NULL DEFAULT '',
      classify_failure TEXT NOT NULL DEFAULT '',
      partition TEXT NOT NULL DEFAULT ''
    )`
  )
  await run(
    database,
    'CREATE INDEX IF NOT EXISTS idx_temporary_payroll_declaration_period ON temporary_payroll_declaration_rows(period_id)'
  )

  // 核对结果快照：另一台机器据此复现结论，不必重跑解析。
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS temporary_payroll_reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES temporary_payroll_periods(id) ON DELETE CASCADE,
      checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      passed INTEGER NOT NULL DEFAULT 0,
      blocked_reason TEXT NOT NULL DEFAULT '',
      result_json TEXT NOT NULL DEFAULT '{}'
    )`
  )
  await run(
    database,
    'CREATE INDEX IF NOT EXISTS idx_temporary_payroll_reconciliations_period ON temporary_payroll_reconciliations(period_id)'
  )

  // 凭证参数与报表快照。**这一层比在职侧多**：在职凭证目前只出 xlsx 文件、不入库
  // （payment_voucher / voucher_detail 都是 0 行），临时侧必须入库才能满足
  // 「另一台电脑据同步快照重出报表」。不要照抄在职的只出文件。
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS temporary_payroll_outputs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES temporary_payroll_periods(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      outdated INTEGER NOT NULL DEFAULT 0,
      voucher_json TEXT NOT NULL DEFAULT '{}',
      report_json TEXT NOT NULL DEFAULT '{}',
      output_file_name TEXT NOT NULL DEFAULT ''
    )`
  )
  await run(
    database,
    'CREATE INDEX IF NOT EXISTS idx_temporary_payroll_outputs_period ON temporary_payroll_outputs(period_id)'
  )

  // 机器本地：原始文件与输出文件的绝对路径。整表不出本机。
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS temporary_payroll_local_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      absolute_path TEXT NOT NULL DEFAULT '',
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`
  )
  await run(
    database,
    'CREATE INDEX IF NOT EXISTS idx_temporary_payroll_local_files_period ON temporary_payroll_local_files(period_id)'
  )

  await ensureColumn(database, 'temporary_payroll_records', 'pre_tax_net_pay', 'REAL')
  await ensureColumn(database, 'temporary_payroll_records', 'net_housing_included', 'INTEGER')
  await ensureColumn(database, 'temporary_payroll_records', 'insurance_only', 'INTEGER NOT NULL DEFAULT 0')
  await ensureColumn(database, 'temporary_payroll_periods', 'has_coverage_flags', 'INTEGER NOT NULL DEFAULT 0')
  await ensureColumn(database, 'temporary_payroll_periods', 'version_source', "TEXT NOT NULL DEFAULT 'import'")
  await ensureColumn(database, 'temporary_payroll_periods', 'has_manual_edits', 'INTEGER NOT NULL DEFAULT 0')
  await ensureColumn(database, 'temporary_payroll_periods', 'funding_json', "TEXT NOT NULL DEFAULT '{}'")
  // 旧记录只保存金额数值，已无法恢复哪些 0 原是空白；空 JSON 留给读取层标记 legacy。
  await ensureColumn(database, 'temporary_payroll_records', 'amount_sources_json', "TEXT NOT NULL DEFAULT '{}'")
  const addedCoverageKnownMask = await ensureColumn(
    database,
    'temporary_payroll_records',
    'coverage_known_mask',
    'INTEGER NOT NULL DEFAULT 0'
  )
  if (addedCoverageKnownMask) {
    // 旧版本只保存 0/1，已经无法还原哪些 0 原本是空白。为保持升级前结果不变，
    // 只要该期模板带参保列，就把六项都视为“已填写”；新导入才逐格保存三态。
    await run(
      database,
      `UPDATE temporary_payroll_records
          SET coverage_known_mask = 63
        WHERE period_id IN (
          SELECT id FROM temporary_payroll_periods WHERE has_coverage_flags = 1
        )`
    )
  }
}

async function ensureColumn(
  database: DatabaseConnection,
  table: string,
  column: string,
  definition: string
): Promise<boolean> {
  const columns = await all<{ name: string }>(database, `PRAGMA table_info("${table}")`)
  if (columns.some((item) => item.name === column)) return false
  await run(database, `ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`)
  return true
}
