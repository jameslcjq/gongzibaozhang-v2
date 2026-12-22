// Cache pages are allocated on demand. Avoid mmap on Windows: mapped files
// cannot be truncated reliably, and mapped I/O faults can crash the process.
const MiB = 1024 * 1024

export function selectSqliteCacheKiB(databaseBytes: number, totalMemoryBytes: number): number {
  // The 60 MiB synthetic workload benefits from 64 MiB of cache after the
  // first read. Small databases and machines below 8 GiB retain the old cap.
  return Number.isFinite(databaseBytes) && Number.isFinite(totalMemoryBytes) &&
    databaseBytes >= 48 * MiB && totalMemoryBytes >= 8192 * MiB ? 64 * 1024 : 8000
}
