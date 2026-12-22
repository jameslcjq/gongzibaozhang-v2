const { parentPort, workerData } = require('node:worker_threads')
const { createRequire } = require('node:module')
try {
  const XLSX = createRequire(workerData.requireFrom)('xlsx')
  const workbook = XLSX.utils.book_new()
  for (const spec of workerData.sheets) {
    const sheet = XLSX.utils.aoa_to_sheet(spec.rows)
    if (spec.merges !== undefined) sheet['!merges'] = spec.merges.map(range => XLSX.utils.decode_range(range))
    if (spec.columnWidths?.some(width => Number(width) > 0)) {
      sheet['!cols'] = spec.columnWidths.map(width => ({ wch: width || 12 }))
    }
    XLSX.utils.book_append_sheet(workbook, sheet, spec.name)
  }
  const bytes = Uint8Array.from(XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }))
  parentPort.postMessage({ ok: true, bytes }, [bytes.buffer])
} catch (error) {
  parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) })
}
