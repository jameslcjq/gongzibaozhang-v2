import { exifOrientation } from './archiveService'
export type GrayscaleImageData = {
  /** 原始图像（未旋正）宽度 */
  width: number
  /** 原始图像（未旋正）高度 */
  height: number
  /** 长度为 width * height 的 0-255 灰度值数组 */
  gray: Uint8Array
}

export type StrikethroughDetectionLayout = {
  turn: 0 | 1 | 2 | 3
  angle?: number
  /** 旋正后的参考宽度 */
  width: number
  /** 旋正后的参考高度 */
  height: number
  xs: number[]
  bands: Array<[number, number]>
  warnings?: string[]
}

export type StrikethroughRowDetection = {
  rowIndex: number
  suspectedVoid: boolean
  longestRunRatio: number
  reason: string
}

/**
 * 将旋正后坐标 (rx, ry)（基于 turn * 90° 顺时针旋正，范围 [0..rotW) x [0..rotH)）
 * 映射回原始图像坐标 (ox, oy)。
 */
function mapRotatedToOriginal(
  rx: number,
  ry: number,
  turn: 0 | 1 | 2 | 3,
  origW: number,
  origH: number
): [number, number] {
  if (turn === 1) {
    // 顺时针 90°: rotW = origH, rotH = origW; (ox, oy) -> (origH - 1 - oy, ox)
    return [ry, origH - 1 - rx]
  }
  if (turn === 2) {
    return [origW - 1 - rx, origH - 1 - ry]
  }
  if (turn === 3) {
    // 顺时针 270°: rotW = origH, rotH = origW; (ox, oy) -> (oy, origW - 1 - ox)
    return [origW - 1 - ry, rx]
  }
  return [rx, ry]
}

/**
 * 纯函数手写横线划掉检测：
 * 在每一行中部（28%–72% 行高）沿表格内容宽度扫描连续深色水平笔画，
 * 容忍 3px 笔迹断点与 ±1px 轻微斜率；若最长贯穿线段覆盖 >= 42% 行宽，标记为疑似手写划掉。
 */
export function detectHorizontalStrikethroughFromGray(
  image: GrayscaleImageData,
  layout: StrikethroughDetectionLayout
): StrikethroughRowDetection[] {
  const { gray, width: origW, height: origH } = image
  const { turn, width: layoutW, height: layoutH, xs, bands, warnings = [] } = layout
  if (!bands.length || origW <= 0 || origH <= 0 || layoutW <= 0 || layoutH <= 0) {
    return []
  }

  const rotW = turn === 1 || turn === 3 ? origH : origW
  const rotH = turn === 1 || turn === 3 ? origW : origH
  const scaleX = rotW / layoutW
  const scaleY = rotH / layoutH

  const tableLeft = xs.length >= 2 ? xs[0] : Math.round(layoutW * 0.04)
  const tableRight = xs.length >= 2 ? xs[xs.length - 1] : Math.round(layoutW * 0.96)
  const xStart = Math.max(0, Math.min(rotW - 1, Math.round(tableLeft * scaleX)))
  const xEnd = Math.max(xStart + 1, Math.min(rotW - 1, Math.round(tableRight * scaleX)))
  const spanWidth = xEnd - xStart

  const pixelGrayAt = (rx: number, ry: number): number => {
    const [ox, oy] = mapRotatedToOriginal(rx, ry, turn, origW, origH)
    if (ox < 0 || ox >= origW || oy < 0 || oy >= origH) return 255
    return gray[oy * origW + ox]
  }

  // 采样步长：大尺寸扫描件按 2px 采样兼顾速度与精度
  const xStep = spanWidth > 1200 ? 2 : 1
  const maxGapSteps = xStep === 2 ? 2 : 3
  const minRatio = 0.42

  return bands.map(([bandY0, bandY1], rowIndex) => {
    const warning = warnings[rowIndex] ?? ''
    if (/划掉|作废|删除线/.test(warning)) {
      return {
        rowIndex,
        suspectedVoid: true,
        longestRunRatio: 1,
        reason: '识别告警提示疑似划掉/作废'
      }
    }

    const ry0 = Math.max(0, Math.min(rotH - 1, Math.round(bandY0 * scaleY)))
    const ry1 = Math.max(ry0 + 1, Math.min(rotH - 1, Math.round(bandY1 * scaleY)))
    const rowH = ry1 - ry0
    if (rowH < 6 || spanWidth < 40) {
      return { rowIndex, suspectedVoid: false, longestRunRatio: 0, reason: '' }
    }

    // 避开上下表格横线：仅检查行高 28%–72% 的中部区域
    const midTop = ry0 + Math.max(2, Math.floor(rowH * 0.28))
    const midBottom = ry0 + Math.min(rowH - 2, Math.ceil(rowH * 0.72))
    if (midBottom <= midTop) {
      return { rowIndex, suspectedVoid: false, longestRunRatio: 0, reason: '' }
    }

    // 估算行内背景亮度（取采样点第 80 百分位作为纸底参考）
    const samples: number[] = []
    const sampleYStep = Math.max(1, Math.floor((midBottom - midTop) / 4))
    const sampleXStep = Math.max(4, Math.floor(spanWidth / 40))
    for (let y = midTop; y <= midBottom; y += sampleYStep) {
      for (let x = xStart; x <= xEnd; x += sampleXStep) {
        samples.push(pixelGrayAt(x, y))
      }
    }
    samples.sort((a, b) => a - b)
    const paperBg = samples.length ? samples[Math.floor(samples.length * 0.8)] : 240
    const darkThreshold = Math.min(165, Math.max(85, Math.round(paperBg - 52)))

    let bestRun = 0
    const totalSteps = Math.max(1, Math.floor((xEnd - xStart) / xStep) + 1)

    for (let y = midTop; y <= midBottom; y += 1) {
      let currentRun = 0
      let gap = 0
      const yMin = Math.max(midTop, y - 1)
      const yMax = Math.min(midBottom, y + 1)

      for (let x = xStart; x <= xEnd; x += xStep) {
        // 允许 ±1px 垂直抖动（适应轻微倾斜手写横线）
        let isDark = false
        for (let yy = yMin; yy <= yMax; yy += 1) {
          if (pixelGrayAt(x, yy) <= darkThreshold) {
            isDark = true
            break
          }
        }
        if (isDark) {
          currentRun += 1 + gap
          gap = 0
          if (currentRun > bestRun) bestRun = currentRun
        } else if (currentRun > 0) {
          gap += 1
          if (gap > maxGapSteps) {
            currentRun = 0
            gap = 0
          }
        }
      }
    }

    const longestRunRatio = Math.min(1, bestRun / totalSteps)
    const suspectedVoid = longestRunRatio >= minRatio
    return {
      rowIndex,
      suspectedVoid,
      longestRunRatio: Math.round(longestRunRatio * 1000) / 1000,
      reason: suspectedVoid ? `检测到贯穿行中部的疑似手写划掉横线（覆盖约 ${Math.round(longestRunRatio * 100)}%）` : ''
    }
  })
}

/** 仅在 Electron 主进程运行时通过内置 nativeImage 解码 JPEG/PNG 为灰度图；纯 Node 环境自动安全降级返回 null。 */
export function decodeImageBufferToGrayscale(bytes: Buffer): GrayscaleImageData | null {
  if (!process.versions?.electron) return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron')
    if (!electron?.nativeImage?.createFromBuffer) return null
    const img = electron.nativeImage.createFromBuffer(bytes)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    if (width <= 0 || height <= 0) return null
    const bitmap = img.toBitmap()
    const pixelCount = width * height
    if (bitmap.length < pixelCount * 4) return null
    const gray = new Uint8Array(pixelCount)
    // Electron nativeImage.toBitmap() 在 Windows 下返回 BGRA 像素排列
    for (let i = 0; i < pixelCount; i += 1) {
      const off = i * 4
      const b = bitmap[off]
      const g = bitmap[off + 1]
      const r = bitmap[off + 2]
      gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b)
    }
    return { width, height, gray }
  } catch {
    return null
  }
}

export function detectSuspectedVoidRowIndices(
  bytes: Buffer,
  layout: StrikethroughDetectionLayout,
  decodeGray: (buf: Buffer) => GrayscaleImageData | null = decodeImageBufferToGrayscale
): number[] {
  const warningHits = new Set<number>()
  for (let i = 0; i < layout.bands.length; i += 1) {
    if (/划掉|作废|删除线/.test(layout.warnings?.[i] ?? '')) {
      warningHits.add(i)
    }
  }
  const grayImage = decodeGray(bytes)
  if (!grayImage) return [...warningHits].sort((a, b) => a - b)
  const exif=exifOrientation(bytes)
  // Older worker runtimes do not report detections. Normalize the same EXIF
  // rotation and affine deskew as OCR, before applying its 90-degree turn.
  const normalized=normalizeArchiveGray(grayImage,exif,layout.angle??0)
  const detections = detectHorizontalStrikethroughFromGray(normalized, layout)
  for (const item of detections) {
    if (item.suspectedVoid) warningHits.add(item.rowIndex)
  }
  return [...warningHits].sort((a, b) => a - b)
}


export function normalizeArchiveGray(image:GrayscaleImageData,exif:number,angle:number):GrayscaleImageData{
  const {width:w,height:h,gray}=image
  const swap=exif>=5&&exif<=8
  const width=swap?h:w,height=swap?w:h
  const oriented=new Uint8Array(width*height)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let ox=x,oy=y
    switch(exif){
      case 2:ox=w-1-x;break;case 3:ox=w-1-x;oy=h-1-y;break;case 4:oy=h-1-y;break
      case 5:ox=y;oy=x;break;case 6:ox=y;oy=h-1-x;break;case 7:ox=w-1-y;oy=h-1-x;break;case 8:ox=w-1-y;oy=x;break
    }
    oriented[y*width+x]=gray[oy*w+ox]??255
  }
  if(!Number.isFinite(angle)||Math.abs(angle)<=.025||Math.abs(angle)>3)return {width,height,gray:oriented}
  const output=new Uint8Array(width*height);output.fill(255)
  const theta=angle*Math.PI/180,cos=Math.cos(theta),sin=Math.sin(theta),cx=width/2,cy=height/2
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const rx=cos*(x-cx)-sin*(y-cy)+cx,ry=sin*(x-cx)+cos*(y-cy)+cy
    const sx=Math.round(rx),sy=Math.round(ry)
    if(sx>=0&&sx<width&&sy>=0&&sy<height)output[y*width+x]=oriented[sy*width+sx]
  }
  return {width,height,gray:output}
}
