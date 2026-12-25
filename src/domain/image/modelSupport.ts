import type { ApiProfile, ApiProvider, CustomProviderDefinition } from '../../types'
import { isBuiltInProvider } from '../../providers/providerOptions'
import { resolveCustomProviderModel } from './customCapabilities'

export interface UnsupportedModelEntry {
  model: string
  reason: string
}

export type ModelSupportTarget = ApiProvider | Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>

export interface ModelSupportOptions {
  role?: 'any' | 'image' | 'text'
  customProvider?: CustomProviderDefinition | null
}

const NON_GENERATION_MODEL_PATTERNS = [
  /(?:^|\/)whisper(?:$|[-_./])/,
  /(?:^|\/)tts(?:$|[-_./])|[-_/]tts(?:$|[-_./])/,
  /[-_/]live(?:$|[-_./])/,
  /[-_/]transcribe(?:$|[-_./])/,
  /embedding/,
  /(?:^|\/)omni-moderation(?:$|[-_./])/,
  /(?:^|\/)veo(?:$|[-_./\d])/,
  /(?:^|\/)lyria(?:$|[-_./\d])/,
  /(?:^|\/)genie(?:$|[-_./\d])/,
  /(?:^|\/)aqa(?:$|[-_./])/,
  /(?:^|\/)babbage(?:$|[-_./])/,
  /(?:^|\/)davinci(?:$|[-_./])/,
  /(?:^|\/)learnlm(?:$|[-_./\d])/,
  /(?:^|\/)gemma(?:$|[-_./\d])/,
]

const LEGACY_TEXT_MODEL_PATTERNS = [
  /(?:^|\/)gpt-3\.5(?:$|[-_./])/,
  /(?:^|\/)gpt-4o?(?:$|[-_./])/,
  /(?:^|\/)chatgpt-4o(?:$|[-_./])/,
  /(?:^|\/)o1(?:$|[-_./])/,
  /(?:^|\/)o3(?:$|[-_./])/,
  /(?:^|\/)o4-mini(?:$|[-_./])/,
]

export function normalizeModelId(model: string) {
  return model.trim().toLowerCase().replace(/^models\//, '')
}

/** 从 `gpt-image-2.6-flare`、`openai/gpt-image-2.5/sunburst` 等 ID 中解析主次版本号，无法识别时返回 null */
export function parseGptImageVersion(model: string) {
  const match = normalizeModelId(model).match(/(?:^|[/\-_])gpt-image-(\d+)(?:\.(\d+))?(?:$|[-./_ ])/)
  return match ? { major: Number(match[1]), minor: Number(match[2] ?? 0) } : null
}

export function isSeedreamModel(model: string) {
  return /(?:^|\/)(?:doubao-|dola-)?seedream(?:$|[-_./ \d]|v\d)/.test(normalizeModelId(model))
}

function parseSeedreamVersion(model: string) {
  const match = model.match(/(?:^|\/)(?:doubao-|dola-)?seedream[-_/ ]*v?(\d+)(?:[._-](\d+))?(?:$|[-_./ ])/)
  if (!match || match[1].length >= 4) return null
  const major = Number(match[1])
  // 4 位及以上数字为日期后缀（如 260128），不作为次版本号
  const minor = match[2] && match[2].length < 4 ? Number(match[2]) : 0
  return { major, minor }
}

export function isSeedream55Plus(model: string) {
  const version = parseSeedreamVersion(normalizeModelId(model))
  if (!version) return false
  return version.major > 5 || (version.major === 5 && version.minor >= 5)
}

function isSupportedNanoBanana(model: string) {
  return /(?:^|\/)(?:gemini-)?nano[-_]?banana[-_/ ]?v?(?:pro|example|[2-9]|[1-9]\d)(?:$|[\s,._/-])/.test(model)
}

function isNanoBananaModel(model: string) {
  return isSupportedNanoBanana(model) || /(?:^|\/)(?:gemini-)?nano[-_]?banana(?:$|[-_./ \d])/.test(model)
}

export function isGptImageModel(model: string) {
  return /(?:^|[/\-_])gpt-image-/.test(normalizeModelId(model))
}

export function isGemini3PlusModel(model: string) {
  return /(?:^|\/)gemini-(?:[3-9]|[1-9]\d+)(?:$|[-_./])/.test(normalizeModelId(model))
}

export function isGeminiImageModel(model: string) {
  const normalized = normalizeModelId(model)
  return /(?:^|\/)gemini-[^/]*image/.test(normalized) || isNanoBananaModel(normalized)
}

export function isGrokImageModel(model: string) {
  const normalized = normalizeModelId(model)
  return !/[-_/]video(?:$|[-_./])/.test(normalized) && /(?:^|\/)grok-[^/]*image|(?:^|\/)grok-imagine[-_/]v?\d/.test(normalized)
}

function isKnownImageModel(model: string) {
  return isGptImageModel(model)
    || isGeminiImageModel(model)
    || isGrokImageModel(model)
    || isSeedreamModel(model)
}

function isGeminiTextCandidate(normalized: string) {
  return (isGemini3PlusModel(normalized) || /(?:^|\/)gemini-example(?:$|[-_./])/.test(normalized))
    && !isGeminiImageModel(normalized)
}

export function isGeminiTextModel(model: string): boolean {
  const normalized = normalizeModelId(model)
  return isGeminiTextCandidate(normalized) && !getUnsupportedModelReason('google', normalized)
}

function isGoogleSupportedModel(model: string) {
  return isGemini3PlusModel(model)
    || isSupportedNanoBanana(model)
    || /(?:^|\/)gemini-(?:example(?:-image)?|image)(?:$|[-_./])/.test(model)
}

/** 统一判断模型是否受支持；返回 null 表示支持，否则返回中文原因 */
export function getUnsupportedModelReason(
  target: ModelSupportTarget,
  model?: string,
  options?: ModelSupportOptions,
): string | null {
  const provider = typeof target === 'string' ? target : target.provider
  const rawModel = model ?? (typeof target === 'string' ? '' : target.model)
  const normalized = normalizeModelId(rawModel)
  if (!normalized) return null
  if (options?.role !== 'text' && !isBuiltInProvider(provider) && options?.customProvider && resolveCustomProviderModel(options.customProvider, rawModel.trim()).imageSize) {
    return null
  }

  if (/(?:^|\/)dall-?e(?:$|[-_./\d])/.test(normalized)) {
    return '不支持 DALL·E 系列模型'
  }

  const gptImageVersion = parseGptImageVersion(normalized)
  if (gptImageVersion && gptImageVersion.major < 2) {
    return '仅支持 GPT Image 2 及以上图像模型'
  }

  if (/(?:^|\/)imagen(?:$|[-_./\d])/.test(normalized)) {
    return 'Google 已下线 Imagen 系列，请改用 Nano Banana'
  }

  if (NON_GENERATION_MODEL_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return '此模型不是支持的文本或图像生成模型'
  }

  if (isNanoBananaModel(normalized) && !isSupportedNanoBanana(normalized)) {
    return '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'
  }

  const geminiVersionMatch = normalized.match(/(?:^|\/)gemini-(\d+)(?:\.(\d+))?(?:$|[-_./])/)
  if (geminiVersionMatch && Number(geminiVersionMatch[1]) < 3) {
    return isGeminiImageModel(normalized)
      ? '仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型'
      : '仅支持 Gemini 3 及以上文本模型'
  }

  if (/(?:^|\/)gemini-pro(?:-vision)?(?:$|[-_/])/.test(normalized)) {
    return '仅支持 Gemini 3 及以上文本模型'
  }

  if (isSeedreamModel(normalized)) {
    const version = parseSeedreamVersion(normalized)
    if (version && (version.major < 5 || (version.major === 5 && version.minor < 5))) {
      return '仅支持 Seedream 5.5 及以上模型'
    }
  }

  if (/(?:^|\/)grok-2-image(?:$|[-_./])/.test(normalized)
    || /(?:^|\/)grok-imagine(?:-image)?[-_/]v?1(?:[._-]\d+)?(?:$|[-_./])/.test(normalized)) {
    return '仅支持 Grok Imagine Image 2.0 及以上图像模型'
  }

  if (LEGACY_TEXT_MODEL_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return '不支持过旧的文本模型，请使用 GPT-5 及以上文本模型'
  }

  if (provider === 'bytedance' && !isSeedream55Plus(normalized)) {
    return '字节跳动供应商仅支持 Seedream 5.5 及以上模型'
  }

  if (provider === 'xai' && !isGrokImageModel(normalized)) {
    return 'xAI 供应商仅支持 Grok Imagine Image 2.0 及以上图像模型'
  }

  if (/(?:^|\/)grok(?:$|[-_./])/.test(normalized) && /[-_/]video(?:$|[-_./])/.test(normalized)) {
    return '此模型不是支持的文本或图像生成模型'
  }

  if (provider === 'google' && !isGoogleSupportedModel(normalized)) {
    return 'Google 供应商仅支持 Gemini 3 及以上文本或图像模型'
  }

  const role = options?.role ?? 'any'
  if (role === 'text' && isKnownImageModel(normalized)) {
    return '此模型为图像模型，不支持作为文本模型使用'
  }
  if (role === 'image' && isGeminiTextCandidate(normalized)) {
    return '此模型为文本模型，不支持直接生成图像'
  }

  return null
}

/** 将模型列表拆分为受支持与不受支持两组，保留原顺序 */
export function partitionSupportedModels(
  target: ModelSupportTarget,
  models: string[],
  options?: ModelSupportOptions,
): { supported: string[]; unsupported: UnsupportedModelEntry[] } {
  const supported: string[] = []
  const unsupported: UnsupportedModelEntry[] = []
  for (const model of models) {
    const reason = getUnsupportedModelReason(target, model, options)
    if (reason) unsupported.push({ model, reason })
    else supported.push(model)
  }
  return { supported, unsupported }
}
