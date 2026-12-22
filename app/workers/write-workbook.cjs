const { parentPort, workerData } = require('node:worker_threads')
const { createRequire } = require('node:module')
const XLSX = createRequire(workerData.requireFrom)('xlsx')
function encode({ id, sheets }) {
  try {
    const workbook = XLSX.utils.book_new()
    for (const spec of sheets) {
      const sheet = XLSX.utils.aoa_to_sheet(spec.rows)
      if (spec.merges !== undefined) sheet['!merges'] = spec.merges.map(range => XLSX.utils.decode_range(range))
      if (spec.columnWidths?.some(width => Number(width) > 0)) {
        sheet['!cols'] = spec.columnWidths.map(width => ({ wch: width || 12 }))
      }
      XLSX.utils.book_append_sheet(workbook, sheet, spec.name)
    }
    const bytes = Uint8Array.from(XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }))
    parentPort.postMessage({ id, ok: true, bytes }, [bytes.buffer])
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
if (workerData.sheets) encode(workerData)
else parentPort.on('message', encode)
