// 屏幕预览高 132 mm，打印时 .voucher-page 为避免空白尾页只保留 131 mm。
const PRINT_HEIGHT_TO_WIDTH = 131 / 230

/** 按套打纸张检查实际文字，包含偏移、字体、换行和溢出固定宽度框的内容。 */
export function assertVoucherPrintBounds(
  stack: HTMLElement | null,
  pageCount: number,
  selectedPages?: readonly number[]
): void {
  const pages = stack?.querySelectorAll<HTMLElement>('.voucher-page')
  if (!pages?.length || pages.length !== pageCount) {
    throw new Error('报销凭证预览尚未就绪，已停止打印，请刷新后重试')
  }

  const range = document.createRange()
  for (const number of selectedPages ?? Array.from(pages, (_, i) => i + 1)) {
    const page = pages[number - 1]
    const paper = page?.getBoundingClientRect()
    if (!paper?.width || !paper.height) {
      throw new Error(`报销凭证第 ${number} 页无法测量，已停止打印，请刷新后重试`)
    }
    const bottom = paper.top + paper.width * PRINT_HEIGHT_TO_WIDTH
    for (const item of page.querySelectorAll<HTMLElement>('.voucher-item')) {
      if (!item.textContent?.trim()) continue
      const label = item.dataset.field ?? '打印内容'
      range.selectNodeContents(item)
      const lines = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height)
      if (!lines.length) {
        throw new Error(`报销凭证第 ${number} 页「${label}」无法测量，已停止打印，请刷新后重试`)
      }
      for (const line of lines) {
        const edge = line.right > paper.right ? '右' : line.left < paper.left ? '左'
          : line.bottom > bottom ? '下' : line.top < paper.top ? '上' : ''
        if (!edge) continue
        const axis = edge === '左' || edge === '右' ? '横向偏移（X）' : '纵向偏移（Y）'
        throw new Error(`报销凭证第 ${number} 页「${label}」超出${edge}边界，已停止打印。请调整${axis}或减小字号后重试`)
      }
    }
  }
}
