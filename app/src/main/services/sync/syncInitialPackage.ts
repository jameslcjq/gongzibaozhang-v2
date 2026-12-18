import JSZip from 'jszip'
import type { SyncInitialOffer } from '../../../shared/sync/runtime'
import { visitSafeZip, type SafeZipLimits } from '../../security/safeZip'

const INITIAL_OFFER_NAME = 'initial.json'
const BASELINE_PACKAGE_NAME = 'baseline.pkg'
const INITIAL_SYNC_ZIP_LIMITS: SafeZipLimits = {
  maxArchiveBytes: 1024 * 1024 * 1024,
  maxEntries: 8,
  maxEntryBytes: 1024 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
}

export async function isSyncInitialPackage(bytes: Buffer): Promise<boolean> {
  try {
    await visitSafeZip(bytes, '首次同步数据包', INITIAL_SYNC_ZIP_LIMITS)
    const zip = await JSZip.loadAsync(bytes)
    return Boolean(zip.file(INITIAL_OFFER_NAME) && zip.file(BASELINE_PACKAGE_NAME))
  } catch {
    return false
  }
}

export async function assembleSyncInitialPackage(
  offer: SyncInitialOffer,
  baselinePackage: Buffer
): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(INITIAL_OFFER_NAME, JSON.stringify(offer, null, 2))
  zip.file(BASELINE_PACKAGE_NAME, baselinePackage)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

export async function readSyncInitialPackage(
  bytes: Buffer
): Promise<{ offer: SyncInitialOffer; baselinePackage: Buffer }> {
  let zip: JSZip
  try {
    await visitSafeZip(bytes, '首次同步数据包', INITIAL_SYNC_ZIP_LIMITS)
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('首次同步数据包无法解析，可能已损坏')
  }
  const offerEntry = zip.file(INITIAL_OFFER_NAME)
  const baselineEntry = zip.file(BASELINE_PACKAGE_NAME)
  if (!offerEntry || !baselineEntry) {
    throw new Error('所选 ZIP 不是首次同步数据包')
  }
  let offer: SyncInitialOffer
  try {
    offer = JSON.parse(await offerEntry.async('string')) as SyncInitialOffer
  } catch {
    throw new Error('首次同步数据包说明文件损坏')
  }
  return {
    offer,
    baselinePackage: await baselineEntry.async('nodebuffer')
  }
}
