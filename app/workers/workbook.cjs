const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const req = require('node:module').createRequire(workerData.requireFrom)
const XLSX = req('xlsx')

function readZip64UncompressedSize(buffer, extraStart, extraEnd) {
  let pos = extraStart
  while (pos + 4 <= extraEnd) {
    const headerId = buffer.readUInt16LE(pos)
    const dataSize = buffer.readUInt16LE(pos + 2)
    pos += 4
    if (pos + dataSize > extraEnd) break
    if (headerId === 0x0001 && dataSize >= 8) {
      return Number(buffer.readBigUInt64LE(pos))
    }
    pos += dataSize
  }
  return Infinity
}

function inspectZipArchiveLimits(buffer, limits) {
  const minEocd = Math.max(0, buffer.length - 65557)
  let eocdOffset = -1
  for (let i = buffer.length - 22; i >= minEocd; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw new Error('Excel 文件压缩结构无效')

  let totalEntries = buffer.readUInt16LE(eocdOffset + 10)
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16)
  if ((totalEntries === 0xffff || cdOffset === 0xffffffff) && eocdOffset >= 20 && buffer.readUInt32LE(eocdOffset - 20) === 0x07064b50) {
    const zip64Offset = Number(buffer.readBigUInt64LE(eocdOffset - 12))
    if (zip64Offset >= 0 && zip64Offset + 56 <= buffer.length && buffer.readUInt32LE(zip64Offset) === 0x06064b50) {
      totalEntries = Number(buffer.readBigUInt64LE(zip64Offset + 32))
      cdOffset = Number(buffer.readBigUInt64LE(zip64Offset + 48))
    }
  }
  if (totalEntries > limits.maxArchiveEntries) throw new Error('Excel 文件包含的压缩条目过多')

  let offset = cdOffset
  let entryCount = 0
  let total = 0
  while (offset + 46 <= buffer.length && buffer.readUInt32LE(offset) === 0x02014b50) {
    entryCount += 1
    if (entryCount > limits.maxArchiveEntries) throw new Error('Excel 文件包含的压缩条目过多')
    const flags = buffer.readUInt16LE(offset + 8)
    if (flags & 1) throw new Error('不支持加密的 Excel 文件')
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const nextOffset = offset + 46 + nameLen + extraLen + commentLen
    if (nextOffset > buffer.length) throw new Error('Excel 文件压缩目录损坏')
    let size = buffer.readUInt32LE(offset + 24)
    if (size === 0xffffffff) {
      size = readZip64UncompressedSize(buffer, offset + 46 + nameLen, offset + 46 + nameLen + extraLen)
    }
    if (!Number.isFinite(size) || size < 0 || size > limits.maxArchiveEntryBytes) throw new Error('Excel 文件解压后过大')
    total += size
    if (total > limits.maxArchiveTotalBytes) throw new Error('Excel 文件解压后过大')
    offset = nextOffset
  }
}

;(async () => {
  const data = workerData
  const limits = data.limits
  let buffer
  if (data.filePath) {
    const fd = fs.openSync(data.filePath, 'r')
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size > limits.maxFileBytes) throw new Error('Excel 文件过大或不是普通文件')
      buffer = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < buffer.length) {
        const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset)
        if (!count) throw new Error('Excel 文件在读取期间发生变化')
        offset += count
      }
      if (fs.fstatSync(fd).size !== stat.size) throw new Error('Excel 文件在读取期间发生变化')
    } finally { fs.closeSync(fd) }
  } else buffer = Buffer.from(data.buffer)
  if (buffer.length > limits.maxFileBytes) throw new Error('Excel 文件过大')
  if (buffer.length >= 4 && buffer.readUInt16LE(0) === 0x4b50) {
    inspectZipArchiveLimits(buffer, limits)
  }
  if (data.exceljs) {
    const ExcelJS = req('exceljs'); const book = new ExcelJS.Workbook()
    await book.xlsx.load(buffer); parentPort.postMessage({ok:true, value:book.model})
  } else {
    const options = {...data.options, type:'buffer'}
    if (data.filePath && /\.csv$/i.test(data.filePath) && options.codepage == null) {
      const hasUtf8Bom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
      try {
        new TextDecoder('utf-8', {fatal:true}).decode(buffer)
        if (!hasUtf8Bom) options.codepage = 65001
      } catch {
        options.codepage = 936
      }
    }
    parentPort.postMessage({ok:true, value:XLSX.read(buffer, options)})
  }
})().catch(error => parentPort.postMessage({ok:false, error:error.message}))
