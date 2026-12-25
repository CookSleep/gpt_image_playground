import { describe, expect, it } from 'vitest'
import { createDefaultOpenAIProfile } from '../../providers/profileConfig'
import {
  getUnsupportedModelReason, isGeminiTextModel, isSeedream55Plus, isSeedreamModel,
  normalizeModelId, parseGptImageVersion, partitionSupportedModels,
} from './modelSupport'

describe('getUnsupportedModelReason', () => {
  it.each([
    ['openai', 'gpt-image-1', '仅支持 GPT Image 2 及以上图像模型'],
    ['openai', 'gpt-image-1.5', '仅支持 GPT Image 2 及以上图像模型'],
    ['openai', 'gpt-image-1-mini', '仅支持 GPT Image 2 及以上图像模型'],
    ['fal', 'openai/gpt-image-1/edit', '仅支持 GPT Image 2 及以上图像模型'],
    ['custom-example', 'gpt-image-1', '仅支持 GPT Image 2 及以上图像模型'],
    ['openai', 'dall-e-2', '不支持 DALL·E 系列模型'],
    ['openai', 'dall-e-3', '不支持 DALL·E 系列模型'],
    ['custom-example', 'openai/dall-e-3', '不支持 DALL·E 系列模型'],
  ])('拒绝过旧 GPT Image 与 DALL·E 模型：%s / %s', (provider, model, expected) => {
    expect(getUnsupportedModelReason(provider, model)).toBe(expected)
  })

  it.each([
    ['google', 'imagen-3.0-generate-002', 'Google 已下线 Imagen 系列，请改用 Nano Banana'],
    ['fal', 'fal-ai/imagen4/preview', 'Google 已下线 Imagen 系列，请改用 Nano Banana'],
    ['custom-example', 'google/imagen-3', 'Google 已下线 Imagen 系列，请改用 Nano Banana'],
    ['google', 'gemini-2.5-flash-image', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['google', 'gemini-2.0-flash-exp-image-generation', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['google', 'nano-banana', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['google', 'nano-banana-preview', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['fal', 'google/nano-banana', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['fal', 'fal-ai/nano-banana', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['fal', 'fal-ai/nano-banana/edit', '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'],
    ['google', 'gemini-1.5-pro', '仅支持 Gemini 3 及以上文本模型'],
    ['google', 'gemini-2.0-flash', '仅支持 Gemini 3 及以上文本模型'],
    ['google', 'gemini-2.5-pro', '仅支持 Gemini 3 及以上文本模型'],
    ['new-api', 'models/gemini-2.5-flash', '仅支持 Gemini 3 及以上文本模型'],
  ])('拒绝过旧或下线的 Gemini / Imagen 模型：%s / %s', (provider, model, expected) => {
    expect(getUnsupportedModelReason(provider, model)).toBe(expected)
  })

  it.each([
    ['bytedance', 'doubao-seedream-3-0-t2i-250415', '仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'doubao-seedream-4-0', '仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'doubao-seedream-4-5-251128', '仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'doubao-seedream-5-0-260128', '仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'dola-seedream-4-5-251128', '仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'dola-seedream-5-0-260128', '仅支持 Seedream 5.5 及以上模型'],
    ['fal', 'bytedance/seedream/v4.5/text-to-image', '仅支持 Seedream 5.5 及以上模型'],
    ['custom-example', 'seedream-5.0', '仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'doubao-1.5-pro', '字节跳动供应商仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'gpt-image-2.6-sunburst', '字节跳动供应商仅支持 Seedream 5.5 及以上模型'],
    ['bytedance', 'custom-model', '字节跳动供应商仅支持 Seedream 5.5 及以上模型'],
  ])('拒绝过旧 Seedream 与字节跳动非 Seedream 模型：%s / %s', (provider, model, expected) => {
    expect(getUnsupportedModelReason(provider, model)).toBe(expected)
  })

  it.each([
    ['xai', 'grok-2-image', '仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['xai', 'grok-2-image-1212', '仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['openai', 'xai/grok-2-image', '仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['xai', 'grok-imagine-image-1', '仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['xai', 'grok-imagine-image-1.0', '仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['fal', 'xai/grok-imagine-image/v1.0/text-to-image', '仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['xai', 'grok-4', 'xAI 供应商仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['xai', 'grok-imagine-video', 'xAI 供应商仅支持 Grok Imagine Image 2.0 及以上图像模型'],
    ['xai', 'custom-model', 'xAI 供应商仅支持 Grok Imagine Image 2.0 及以上图像模型'],
  ])('拒绝过旧 Grok 图像与 xAI 非图像模型：%s / %s', (provider, model, expected) => {
    expect(getUnsupportedModelReason(provider, model)).toBe(expected)
  })

  it.each([
    'gpt-3.5-turbo',
    'gpt-4',
    'gpt-4-turbo',
    'gpt-4-vision-preview',
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4.1',
    'gpt-4.1-mini',
    'chatgpt-4o-latest',
    'o1',
    'o1-mini',
    'o3',
    'o3-mini',
    'o4-mini',
    'openai/gpt-4o',
  ])('拒绝过旧文本模型：%s', (model) => {
    expect(getUnsupportedModelReason('openai', model)).toBe('不支持过旧的文本模型，请使用 GPT-5 及以上文本模型')
    expect(getUnsupportedModelReason('custom-example', model)).toBe('不支持过旧的文本模型，请使用 GPT-5 及以上文本模型')
  })

  it.each([
    'whisper-1',
    'tts-1',
    'tts-1-hd',
    'gpt-4o-mini-tts',
    'gemini-2.5-flash-preview-tts',
    'gemini-2.0-flash-live-001',
    'gemini-live-2.5-flash',
    'gpt-4o-transcribe',
    'text-embedding-3-small',
    'gemini-embedding-001',
    'omni-moderation-latest',
    'veo-2.0-generate-001',
    'veo-3.0',
    'lyria-002',
    'genie-2',
    'aqa',
    'babbage-002',
    'davinci-002',
    'learnlm-2.0-flash',
    'gemma-3-27b-it',
  ])('拒绝非文本/非图像专用模型：%s', (model) => {
    expect(getUnsupportedModelReason('openai', model)).toBe('此模型不是支持的文本或图像生成模型')
    expect(getUnsupportedModelReason('google', model)).toBe('此模型不是支持的文本或图像生成模型')
  })

  it.each([
    'gpt-image-2.6-sunburst',
    'gpt-6.2-sol',
    'grok-imagine-image-2.0',
    'doubao-seedream-5-5-261028',
    'claude-sonnet-4',
    'custom-model',
  ])('Google 供应商拒绝非 Gemini 3+ 模型：%s', (model) => {
    expect(getUnsupportedModelReason('google', model)).toBe('Google 供应商仅支持 Gemini 3 及以上文本或图像模型')
  })

  it.each([
    ['openai', 'gpt-image-2'],
    ['openai', 'gpt-image-2.5-sunburst'],
    ['openai', 'gpt-image-2.6-sunburst'],
    ['openai', 'gpt-image-2.6-example'],
    ['openai', 'gpt-image-3'],
    ['openai', 'gpt-5'],
    ['openai', 'gpt-6.2-sol'],
    ['google', 'gemini-3-pro'],
    ['google', 'gemini-4-hydrogen'],
    ['google', 'gemini-5'],
    ['google', 'gemini-3-pro-image'],
    ['google', 'gemini-3.1-flash-image'],
    ['google', 'gemini-3.1-flash-lite-image'],
    ['google', 'gemini-nano-banana-2.1'],
    ['google', 'gemini-nano-banana-3'],
    ['google', 'gemini-example-image'],
    ['google', 'gemini-image'],
    ['fal', 'google/nano-banana-3'],
    ['fal', 'fal-ai/nano-banana-3/edit'],
    ['fal', 'fal-ai/nano-banana-2/edit'],
    ['fal', 'fal-ai/nano-banana/v2/edit'],
    ['fal', 'nano-banana-v3'],
    ['fal', 'fal-ai/nano-banana-pro/edit'],
    ['fal', 'xai/grok-imagine-image'],
    ['fal', 'xai/grok-imagine-image/edit'],
    ['fal', 'xai/grok-imagine-image/quality/edit'],
    ['fal', 'xai/grok-imagine-image/v2.0/text-to-image'],
    ['fal', 'xai/grok-imagine-image/v2.1/text-to-image'],
    ['xai', 'grok-imagine-image'],
    ['xai', 'grok-imagine-image-2.0'],
    ['xai', 'grok-imagine-image-2.1'],
    ['xai', 'grok-imagine-v2.0'],
    ['xai', 'xai/grok-imagine/v2.0/text-to-image'],
    ['bytedance', 'doubao-seedream-5-5-261028'],
    ['bytedance', 'dola-seedream-5-5-261028'],
    ['bytedance', 'bytedance/dola-seedream-5-5-261028'],
    ['bytedance', 'dola-seedream-6'],
    ['bytedance', 'seedream-5-5'],
    ['bytedance', 'seedream-6'],
    ['fal', 'bytedance/seedream/v6.0/text-to-image'],
    ['custom-example', 'flux-pro'],
    ['custom-example', 'midjourney-v7'],
    ['custom-example', 'custom-model'],
    ['custom-example', 'gemini-nano-banana-example'],
    ['new-api', 'gemini-4-hydrogen'],
  ])('放行受支持模型、未来版本和合法示例名：%s / %s', (provider, model) => {
    expect(getUnsupportedModelReason(provider, model)).toBeNull()
  })

  it('按 role 区分文本与图像角色校验', () => {
    expect(getUnsupportedModelReason('google', 'gemini-4-hydrogen', { role: 'text' })).toBeNull()
    expect(getUnsupportedModelReason('google', 'gemini-4-hydrogen', { role: 'image' })).toBe('此模型为文本模型，不支持直接生成图像')
    expect(getUnsupportedModelReason('google', 'gemini-example', { role: 'image' })).toBe('此模型为文本模型，不支持直接生成图像')
    expect(getUnsupportedModelReason('google', 'gemini-nano-banana-3', { role: 'image' })).toBeNull()
    expect(getUnsupportedModelReason('google', 'gemini-nano-banana-3', { role: 'text' })).toBe('此模型为图像模型，不支持作为文本模型使用')
    expect(getUnsupportedModelReason(createDefaultOpenAIProfile({ model: 'gpt-image-1' }))).toBe('仅支持 GPT Image 2 及以上图像模型')
  })

  it('拦截常见中转别名、Grok 视频与 1.x、且自定义服务商顶层 imageSize 不跳过文本角色校验', () => {
    expect(getUnsupportedModelReason('openai', 'dalle-3')).toBe('不支持 DALL·E 系列模型')
    expect(getUnsupportedModelReason('openai', 'dalle3')).toBe('不支持 DALL·E 系列模型')
    expect(getUnsupportedModelReason('xai', 'grok-imagine-1')).toBe('仅支持 Grok Imagine Image 2.0 及以上图像模型')
    expect(getUnsupportedModelReason('xai', 'grok-imagine-1.5')).toBe('仅支持 Grok Imagine Image 2.0 及以上图像模型')
    expect(getUnsupportedModelReason('xai', 'grok-imagine-image-1.0.1')).toBe('仅支持 Grok Imagine Image 2.0 及以上图像模型')
    expect(getUnsupportedModelReason('xai', 'grok-imagine-2-video')).toBe('xAI 供应商仅支持 Grok Imagine Image 2.0 及以上图像模型')
    expect(getUnsupportedModelReason('fal', 'xai/grok-imagine-video/text-to-video')).toBe('此模型不是支持的文本或图像生成模型')
    expect(getUnsupportedModelReason('fal', 'xai/grok-imagine/v2.0/text-to-video')).toBe('此模型不是支持的文本或图像生成模型')
    expect(getUnsupportedModelReason('openai', 'grok-video')).toBe('此模型不是支持的文本或图像生成模型')
    expect(getUnsupportedModelReason('openai', 'grok-imagine-2-video', { role: 'text' })).toBe('此模型不是支持的文本或图像生成模型')
    expect(getUnsupportedModelReason('fal', 'xai/grok-imagine-image/v1.0.1/text-to-image')).toBe('仅支持 Grok Imagine Image 2.0 及以上图像模型')

    const customWithSize = {
      id: 'custom-sized',
      name: 'Sized',
      imageSize: { mode: 'pixels' as const },
      submit: { path: 'generate' },
    }
    expect(getUnsupportedModelReason('custom-sized', 'gpt-4o', { role: 'text', customProvider: customWithSize })).toBe('不支持过旧的文本模型，请使用 GPT-5 及以上文本模型')
    expect(getUnsupportedModelReason('custom-sized', 'gpt-image-2', { role: 'text', customProvider: customWithSize })).toBe('此模型为图像模型，不支持作为文本模型使用')

    expect(getUnsupportedModelReason('openai', 'nano-banana1')).toBe('仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型')
    expect(getUnsupportedModelReason('google', 'nano-banana3', { role: 'text' })).toBe('此模型为图像模型，不支持作为文本模型使用')
  })

  it('三段版本号 Seedream 与覆盖 imageSize 的自定义服务商判定准确', () => {
    expect(getUnsupportedModelReason('bytedance', 'doubao-seedream-5.5.1')).toBeNull()
    expect(getUnsupportedModelReason('bytedance', 'doubao-seedream-4.5.1')).toBe('仅支持 Seedream 5.5 及以上模型')
    expect(getUnsupportedModelReason('openai', 'seedream-4.5.1')).toBe('仅支持 Seedream 5.5 及以上模型')

    const customWithSize = {
      id: 'custom-sized',
      name: 'Sized',
      imageSize: { mode: 'pixels' as const },
      submit: { path: 'generate' },
    }
    const customWithoutSize = {
      id: 'custom-builtin',
      name: 'Builtin',
      submit: { path: 'generate' },
    }
    const customWithOverrideSize = {
      id: 'custom-override',
      name: 'Override',
      submit: { path: 'generate' },
      modelOverrides: [{ models: ['gpt-image-1*'], imageSize: { mode: 'pixels' as const }, submit: { path: 'legacy' } }],
    }
    expect(getUnsupportedModelReason('custom-sized', 'gpt-image-1', { customProvider: customWithSize })).toBeNull()
    expect(getUnsupportedModelReason('custom-override', '  gpt-image-1.5  ', { customProvider: customWithOverrideSize })).toBeNull()
    expect(getUnsupportedModelReason('custom-builtin', 'gpt-image-1', { customProvider: customWithoutSize })).toBe('仅支持 GPT Image 2 及以上图像模型')
  })
})

describe('基础模型识别辅助函数', () => {
  it('normalizeModelId 统一去空白、转小写并移除 models/ 前缀', () => {
    expect(normalizeModelId('  models/Gemini-3-Pro  ')).toBe('gemini-3-pro')
    expect(normalizeModelId('OPENAI/GPT-IMAGE-2.6/sunburst')).toBe('openai/gpt-image-2.6/sunburst')
  })

  it('parseGptImageVersion 解析 GPT Image 主次版本', () => {
    expect(parseGptImageVersion('gpt-image-2')).toEqual({ major: 2, minor: 0 })
    expect(parseGptImageVersion('gpt-image-2.5-flare')).toEqual({ major: 2, minor: 5 })
    expect(parseGptImageVersion('OPENAI/GPT-IMAGE-2.10/edit')).toEqual({ major: 2, minor: 10 })
    expect(parseGptImageVersion('my-gpt-image-2.6-proxy')).toEqual({ major: 2, minor: 6 })
    expect(parseGptImageVersion('dall-e-3')).toBeNull()
  })

  it('isSeedreamModel 仅识别家族，isSeedream55Plus 负责 5.5+ 版本准入', () => {
    for (const model of ['doubao-seedream-4-0', 'dola-seedream-5-0-260128', 'seedream-5.4', 'bytedance/seedream/v5.0/text-to-image']) {
      expect(isSeedreamModel(model)).toBe(true)
      expect(isSeedream55Plus(model)).toBe(false)
    }
    for (const model of ['doubao-seedream-5-5-261028', 'dola-seedream-5-5-261028', 'seedream-5.10', 'bytedance/seedream/v6.0/text-to-image']) {
      expect(isSeedreamModel(model)).toBe(true)
      expect(isSeedream55Plus(model)).toBe(true)
    }
    for (const model of ['notseedream-v5.5', 'gpt-image-2.6-sunburst']) {
      expect(isSeedreamModel(model)).toBe(false)
      expect(isSeedream55Plus(model)).toBe(false)
    }
  })

  it('isGeminiTextModel 统一识别 Gemini 3+ 文本模型与示例名', () => {
    for (const model of ['gemini-3-pro', 'models/gemini-3.1-flash', 'gemini-4-hydrogen', 'gemini-example']) {
      expect(isGeminiTextModel(model)).toBe(true)
    }
    for (const model of ['gemini-2.5-pro', 'gemini-3-pro-image', 'gemini-nano-banana-3', 'gemini-3-flash-tts', 'gpt-6.2-sol']) {
      expect(isGeminiTextModel(model)).toBe(false)
    }
  })
})

describe('partitionSupportedModels', () => {
  it('将模型列表拆分为受支持与不受支持两组并保持顺序', () => {
    const result = partitionSupportedModels('google', [
      'gemini-nano-banana-3',
      'imagen-3.0-generate-002',
      'gemini-4-hydrogen',
      'gemini-2.5-flash-image',
      'veo-3.0',
    ])
    expect(result.supported).toEqual(['gemini-nano-banana-3', 'gemini-4-hydrogen'])
    expect(result.unsupported).toEqual([
      { model: 'imagen-3.0-generate-002', reason: 'Google 已下线 Imagen 系列，请改用 Nano Banana' },
      { model: 'gemini-2.5-flash-image', reason: '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型' },
      { model: 'veo-3.0', reason: '此模型不是支持的文本或图像生成模型' },
    ])
  })
})
