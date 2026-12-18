import type { SystemPrintFont } from '../../../shared/types'
import { normalizePrintFontFamily, PRINT_FONT_SAMPLE, reportFontCss } from '../../../shared/reportPrintSettings'

let cached: SystemPrintFont[] | undefined
let inFlight: Promise<SystemPrintFont[]> | undefined

export function loadSystemPrintFonts(forceRefresh = false): Promise<SystemPrintFont[]> {
  if (inFlight) return inFlight
  if (!forceRefresh && cached) return Promise.resolve(cached.map((font) => ({ ...font })))
  const task = window.salaryApi.listSystemPrintFonts(forceRefresh).then((fonts) => {
    cached = fonts
    return fonts.map((font) => ({ ...font }))
  })
  inFlight = task
  void task.then(() => { if (inFlight === task) inFlight = undefined }, () => { if (inFlight === task) inFlight = undefined })
  return task
}

export async function ensurePrintFontAvailable(fontFamily: string): Promise<void> {
  const family = normalizePrintFontFamily(fontFamily)
  if (family) {
    const fonts = await loadSystemPrintFonts(true)
    if (!fonts.some((font) => font.family.toLocaleLowerCase('en-US') === family.toLocaleLowerCase('en-US'))) {
      throw new Error(`本机未安装或不支持常用中文的字体：${family}。请重新选择字体后打印`)
    }
    await document.fonts.load(`16px ${reportFontCss(family)}`, PRINT_FONT_SAMPLE)
  }
  await document.fonts.ready
}
