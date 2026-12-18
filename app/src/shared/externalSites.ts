// 工资流程会用到的外部政务站点：人社 / 公积金。
// 导航按钮打开独立 persist 分区的 webview 页签；站点内手动导出的 Excel 由主进程 will-download
// 拦截，先落「数据导入\下载待识别」，再按内容识别（识别规则待样本补齐）。
// 网址可在系统设置「外部站点」页自定义；账号密码单独加密存本地、不参与同步。
// 人社单位登录（账号密码）需三项：编码（统一社会信用代码/单位编号/机构编号）+ 账号 + 密码；
// 公积金只需账号 + 密码（短信验证码留给用户）。

export type ExternalSiteKey = 'renshe' | 'gongjijin'

export interface ExternalSiteDef {
  key: ExternalSiteKey
  /** 完整名称，用于设置页与提示。 */
  name: string
  /** 工具条按钮短标签。 */
  shortName: string
  defaultUrl: string
  /** 是否有“编码”字段（人社单位登录需要，公积金不需要）。 */
  hasCode?: boolean
}

export const EXTERNAL_SITE_DEFS: ExternalSiteDef[] = [
  {
    key: 'renshe',
    name: '江苏人社',
    shortName: '人社',
    defaultUrl: 'https://rs.jshrss.jiangsu.gov.cn/index/',
    hasCode: true
  },
  {
    key: 'gongjijin',
    name: '公积金',
    shortName: '公积金',
    defaultUrl: 'https://wt.sqzfgjj.cn/ish/'
  }
]

export type ExternalSiteUrls = Record<ExternalSiteKey, string>

/** 设置页可见的凭据信息：编码 + 用户名 + 是否已存密码（明文密码绝不出主进程；编码非密文，直接回显）。 */
export type ExternalSiteCredentialMeta = { code: string; username: string; hasPassword: boolean }
export type ExternalSiteCredentialsMeta = Record<ExternalSiteKey, ExternalSiteCredentialMeta>

/** 保存凭据入参：password 留空＝保持已存密码不变，非空＝替换；code/username 直接覆盖。 */
export type ExternalSiteCredentialInput = {
  key: ExternalSiteKey
  code?: string
  username?: string
  password?: string
}

export const EXTERNAL_SITE_KEYS: ExternalSiteKey[] = EXTERNAL_SITE_DEFS.map((d) => d.key)

/** 每站独立 persist 分区：cookie / token 各自持久保存，互不串，重启不丢。 */
export function externalSitePartition(key: ExternalSiteKey): string {
  return `persist:external-${key}`
}

export function isExternalSitePartition(partition: string | undefined): boolean {
  return !!partition && /^persist:external-(renshe|gongjijin)$/.test(partition)
}

export function defaultExternalSiteUrls(): ExternalSiteUrls {
  return EXTERNAL_SITE_DEFS.reduce((acc, def) => {
    acc[def.key] = def.defaultUrl
    return acc
  }, {} as ExternalSiteUrls)
}

/** 把持久化读到的原始值规整成完整三站；缺项/非法项回退默认网址。 */
export function normalizeExternalSiteUrls(raw: unknown): ExternalSiteUrls {
  const result = defaultExternalSiteUrls()
  if (!raw || typeof raw !== 'object') return result
  const obj = raw as Record<string, unknown>
  for (const def of EXTERNAL_SITE_DEFS) {
    const value = obj[def.key]
    if (typeof value === 'string' && value.trim()) result[def.key] = value.trim()
  }
  return result
}
