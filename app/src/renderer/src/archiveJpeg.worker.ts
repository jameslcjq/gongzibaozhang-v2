// One job per worker. No network reads, filesystem access or persistent cache.
type Input = { dataUrl: string; turn: 0 | 1 | 2 | 3; maxBytes: number; angle?: number }

async function encode({dataUrl, turn, maxBytes, angle = 0}: Input) {
  const prefix = /^data:(image\/(?:png|jpeg));base64,/.exec(dataUrl)
  if (!prefix) throw new Error('原件图像格式无效')
  const raw = atob(dataUrl.slice(prefix[0].length))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i)
  const image = await createImageBitmap(new Blob([bytes], {type: prefix[1]}))
  try {
    const swap = turn === 1 || turn === 3
    const baseW = swap ? image.height : image.width
    const baseH = swap ? image.width : image.height
    const target = Math.max(64 * 1024, Math.min(maxBytes - 8192, 500 * 1024))
    const canvas = new OffscreenCanvas(1, 1)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('图像画布不可用')
    for (const scale of [1, 0.85, 0.72, 0.6, 0.48]) {
      const width = canvas.width = Math.max(400, Math.round(baseW * scale))
      const height = canvas.height = Math.max(400, Math.round(baseH * scale))
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      ctx.translate(width / 2, height / 2)
      ctx.rotate(turn * Math.PI / 2 - angle * Math.PI / 180)
      const w = swap ? height : width
      const h = swap ? width : height
      ctx.drawImage(image, -w / 2, -h / 2, w, h)
      for (const quality of [0.84, 0.74, 0.64, 0.54, 0.44]) {
        const blob = await canvas.convertToBlob({type: 'image/jpeg', quality})
        if (blob.type !== 'image/jpeg' || !blob.size) throw new Error('JPEG 编码失败')
        if (Math.ceil(blob.size / 3) * 3 > target && (scale !== 0.48 || quality !== 0.44)) continue
        const data = new Uint8Array(await blob.arrayBuffer())
        let encoded = ''
        for (let i = 0; i < data.length; i += 8192) encoded += String.fromCharCode(...data.subarray(i, i + 8192))
        return { jpegBase64: btoa(encoded), width, height }
      }
    }
    throw new Error('JPEG 压缩失败')
  } finally { image.close() }
}

self.onmessage = ({data}: MessageEvent<Input>) => {
  void encode(data).then(result => self.postMessage(result), () => self.postMessage(null))
}
export {}
