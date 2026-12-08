import type { InputImage } from '../types'

export type MaskCoverage = 'empty' | 'partial' | 'full'

export function validateMaskTarget(inputImages: InputImage[], targetImageId: string): InputImage {
  const target = inputImages.find((img) => img.id === targetImageId)
  if (!target) throw new Error('遮罩主图已不存在，请重新选择遮罩区域')
  return target
}

export function orderInputImagesForMask(inputImages: InputImage[], targetImageId: string): InputImage[] {
  const target = validateMaskTarget(inputImages, targetImageId)
  return [target, ...inputImages.filter((img) => img.id !== targetImageId)]
}

export function classifyMaskAlpha(imageData: Pick<ImageData, 'data'>): MaskCoverage {
  let edited = 0
  let fullyTransparent = 0
  const total = imageData.data.length / 4

  for (let i = 3; i < imageData.data.length; i += 4) {
    if (imageData.data[i] < 255) edited++
    if (imageData.data[i] === 0) fullyTransparent++
  }

  if (edited === 0) return 'empty'
  if (fullyTransparent === total) return 'full'
  return 'partial'
}

export function assertUsableMaskCoverage(coverage: MaskCoverage): void {
  if (coverage === 'empty') {
    throw new Error('请先涂抹需要编辑的区域')
  }
}

/** 将 OpenAI 风格 alpha 遮罩（alpha < 255 为编辑区）转为无损黑白二值 RGBA 像素（白=编辑，黑=保留） */
export function alphaMaskToBinaryMaskPixels(source: Pick<ImageData, 'data'>): Uint8ClampedArray {
  const output = new Uint8ClampedArray(source.data.length)
  for (let i = 0; i < source.data.length; i += 4) {
    const value = source.data[i + 3] < 255 ? 255 : 0
    output[i] = value
    output[i + 1] = value
    output[i + 2] = value
    output[i + 3] = 255
  }
  return output
}
