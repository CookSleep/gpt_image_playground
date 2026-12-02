import { describe, expect, it } from 'vitest'
import { blobToDataUrl, bytesToDataUrl, dataUrlToBytes } from './dataUrl'

describe('dataUrl helpers', () => {
  it('converts image data URLs to bytes with extension', async () => {
    const result = await dataUrlToBytes('data:image/png;base64,AQID')

    expect(result.ext).toBe('png')
    expect(Array.from(result.bytes)).toEqual([1, 2, 3])
  })

  it('按 UTF-8 读取 URL 编码的 SVG', async () => {
    const svg = '<svg><text>图</text></svg>'
    const result = await dataUrlToBytes(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    expect(result.ext).toBe('svg')
    expect(new TextDecoder().decode(result.bytes)).toBe(svg)
  })

  it('converts bytes to image data URLs from file extension', () => {
    expect(bytesToDataUrl(new Uint8Array([1, 2, 3]), 'images/output.webp')).toBe('data:image/webp;base64,AQID')
  })

  it('converts blobs to data URLs with fallback MIME', async () => {
    await expect(blobToDataUrl(new Blob([new Uint8Array([1, 2, 3])]), 'image/png')).resolves.toBe('data:image/png;base64,AQID')
  })
})
