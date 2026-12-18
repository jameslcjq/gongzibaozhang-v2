import { getDatabase, get, run } from '../db/connection'
import {
  defaultExternalSiteUrls,
  normalizeExternalSiteUrls,
  type ExternalSiteUrls
} from '../../shared/externalSites'

const STORAGE_KEY = 'external-site-urls'

export async function readExternalSiteUrls(): Promise<ExternalSiteUrls> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [STORAGE_KEY]
  )
  if (!row?.value) return defaultExternalSiteUrls()
  try {
    return normalizeExternalSiteUrls(JSON.parse(row.value))
  } catch {
    return defaultExternalSiteUrls()
  }
}

export async function writeExternalSiteUrls(input: unknown): Promise<ExternalSiteUrls> {
  const database = await getDatabase()
  const normalized = normalizeExternalSiteUrls(input)
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [STORAGE_KEY, JSON.stringify(normalized)]
  )
  return normalized
}
