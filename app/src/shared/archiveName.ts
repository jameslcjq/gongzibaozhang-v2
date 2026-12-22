// 只处理明确的 OCR 分隔噪声，保留姓名中的合法间隔号、数字、字母供复核。
export function cleanArchiveName(value: string): string {
  const stripped = value.replace(/[\s|｜,，、/\\【】\[\]。；;：:.．]+/gu, '')
  return /^[\p{Script=Han}]{2,8}(?:·[\p{Script=Han}]+)*$/u.test(stripped) ? stripped : value.trim()
}

export function cleanArchiveNumber(value: string): string {
  const stripped = value.replace(/^[|｜\s]+|[|｜,，\s]+$/gu, '')
  return /^[A-Za-z]?\d+$/.test(stripped) ? stripped : value
}
