// app_settings 按 key 的同步策略（决策 11 / 阶段 A 交付物：key 白名单）。
//
// 原则：**白名单内的业务配置才同步，其余一律本地。** 默认本地是安全侧——漏判一个业务
// key 只会导致该配置不传播（可见、可补），而错传一个机器绑定 key 会用本机设置覆盖对端。
//
// 纯逻辑，可独立单测。

/** 精确匹配即同步的 key（业务配置）。 */
export const SYNC_EXACT_KEYS: ReadonlySet<string> = new Set([
  'unit', // 单位资料（JSON）
  'unit_code',
  'unit_name',
  'unit_short',
  'auto-voucher-generate-rules', // 自动凭证生成规则（业务规则）
  'voucher-check-rules', // 凭证核对规则（业务规则）
  'monthly-payroll', // 月结业务配置（含 dataSourceMode 等，决策 6）
  'external-site-urls' // 外部政务站点网址（人社/公积金），共享业务配置；账号密码另存本地不同步
])

/** 前缀匹配即同步的 key 族（业务配置）。 */
export const SYNC_PREFIXES: readonly string[] = [
  'monthly-payroll.salary-import-scope.', // 本期已识别的工资回传范围，跨机重试必须保留
  'invoice_config.' // 发票归类业务配置族
]

/**
 * 明确本地、不同步的 key / 前缀。仅用于自检与文档表达；判定上"非白名单即本地"已足够，
 * 这里额外列出是为了让 mobile.sync.desktopToken 等**机器绑定密钥/令牌**有据可查（决策 11）。
 */
export const LOCAL_KNOWN: readonly string[] = [
  'local.recycle-origin', // 回收站原实例凭据，绝不随批次传到另一端
  'auto_db_backup_enabled', // 备份，按机器
  'auto_db_backup_last_date',
  'monthlyPayrollPrintSettings', // 打印机，按机器
  'mobile.sync.', // 手机扫码同步服务配置族，含 desktopToken 令牌，机器绑定
  'exchange_outer_media_id', // 摆渡盘偏好，且随旧交换包下线
  'exchange_outer_last_outbox',
  'external-site-cred.' // 外部站点账号密码族，密码经 safeStorage 机器绑定加密，绝不同步（决策 11）
]

/** 判断某个 app_settings 的 key 是否应参与同步。 */
export function isSyncableSettingKey(key: string): boolean {
  if (SYNC_EXACT_KEYS.has(key)) return true
  return SYNC_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/** 从一组 app_settings 条目中筛出应同步的（供变更捕获层过滤）。 */
export function filterSyncableSettings<T extends { key: string }>(rows: readonly T[]): T[] {
  return rows.filter((row) => isSyncableSettingKey(row.key))
}
