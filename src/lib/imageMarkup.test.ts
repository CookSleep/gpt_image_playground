import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { callImageApi } from '../providers/registry'
import { composeMarkupDataUrl } from './canvasImage'
import { callOpenAIImageApi } from '../providers/openai'
import { callModelCompatImageApi } from '../providers/compatAdapters'

vi.mock('./canvasImage', () => ({
  toApiInputImageDataUrl: async (url: string) => url,
  composeMarkupDataUrl: vi.fn(async () => 'composite'),
}))
vi.mock('../providers/openai', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/openai')>(),
  callOpenAIImageApi: vi.fn(async () => ({ images: [] })),
}))
vi.mock('../providers/compatAdapters', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/compatAdapters')>(),
  callModelCompatImageApi: vi.fn(async () => ({ images: [] })),
}))

beforeEach(() => vi.clearAllMocks())

describe('独立标注请求兼容性', () => {
  it.each([
    { model: 'gpt-image-2', apiMode: 'images' as const, separate: false },
    { model: 'gpt-image-2.5-flare', apiMode: 'images' as const, separate: true },
    { model: 'gpt-image-2.6-sunburst', apiMode: 'images' as const, separate: true },
    { model: 'grok-imagine-image', apiMode: 'images' as const, separate: false },
    { model: 'gpt-6.1-sol', apiMode: 'responses' as const, separate: false },
  ])('$model / $apiMode 按接口能力发送标注', async ({ model, apiMode, separate }) => {
    const profile = createDefaultOpenAIProfile({ model, apiMode })
    await callImageApi({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      params: { ...DEFAULT_PARAMS }, prompt: '修改标注区域',
      inputImageDataUrls: ['original'], inputImageUrls: ['https://example.com/original.png'], markupDataUrl: 'markup',
    })
    const call = model === 'grok-imagine-image' ? callModelCompatImageApi : callOpenAIImageApi
    const [opts, , output] = vi.mocked(call).mock.calls[0]
    expect(opts).toMatchObject({
      inputImageDataUrls: [separate ? 'original' : 'composite'],
      inputImageUrls: [separate ? 'https://example.com/original.png' : null],
      markupDataUrl: separate ? 'markup' : undefined,
    })
    expect(output.provider).toBeNull()
    expect(composeMarkupDataUrl).toHaveBeenCalledTimes(separate ? 0 : 1)
  })
})
