import { MAX_INPUT_IMAGES, type ApiProfile, type CustomProviderDefinition, type CustomProviderSubmitMapping } from '../../types'

export const GROK_IMAGE_REQUEST = {
  body: {
    model: '$profile.model',
    prompt: '$prompt',
    n: '$params.n',
    aspect_ratio: '$params.aspect_ratio',
    resolution: '$resolution.lower',
    quality: '$params.quality',
    image: '$grok.image',
    images: '$grok.images',
  },
  omitValues: { '$params.aspect_ratio': ['auto'] },
}

export interface CustomRequestCapabilities {
  model: CustomProviderDefinition
  submit: CustomProviderSubmitMapping
  poll: CustomProviderDefinition['poll']
  imageSize: CustomProviderDefinition['imageSize']
  maps: (param: string) => boolean
  aspectRatio: boolean
  resolution: boolean
  quality: boolean
  watermark: boolean
  mask: boolean
  pixelSize: boolean
  inputLimit: number
  urlSlots: Set<number>
  inputUrlError(urls: ReadonlyArray<string | null | undefined>, count?: number): string | undefined
}

export function getByPath(source: unknown, path: string | undefined): unknown {
  if (!path) return source
  return path.split('.').filter(Boolean).reduce<unknown>((current, key) => {
    if (current == null) return undefined
    if (/^\d+$/.test(key) && Array.isArray(current)) return current[Number(key)]
    if (typeof current === 'object') return (current as Record<string, unknown>)[key]
    return undefined
  }, source)
}

export function resolveCustomProviderModel(provider: CustomProviderDefinition, model: string): CustomProviderDefinition {
  const override = provider.modelOverrides?.find((item) => item.models.some((pattern) => {
    const escaped = pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    return new RegExp(`^${escaped}$`, 'i').test(model)
  }))
  return override ? {
    ...provider,
    capabilityRules: override.capabilityRules ?? provider.capabilityRules,
    imageSize: override.imageSize ?? provider.imageSize,
    disabledParameterValues: override.disabledParameterValues ?? provider.disabledParameterValues,
    submit: override.submit,
    editSubmit: override.editSubmit,
    poll: override.poll ?? provider.poll,
  } : provider
}

export function getSubmitParamMapping(submit: CustomProviderSubmitMapping): (param: string) => boolean {
  const variables = new Set<string>()
  const objects = new Set<string>()
  function collect(value: unknown, nested: boolean) {
    if (typeof value === 'string' && value.startsWith('$')) {
      const path = value.replace(/\.0+(?=\d+(?:\.|$))/g, '.')
      variables.add(path)
      if (nested) objects.add(path)
    } else if (Array.isArray(value)) value.forEach((item) => collect(item, nested))
    else if (nested && value && typeof value === 'object') Object.values(value).forEach((item) => collect(item, true))
  }
  for (const value of Object.values(submit.query ?? {})) collect(value, false)
  if (submit.method !== 'GET') {
    // multipart 表单会把对象转换成字符串，只有标量和数组元素能传递模板值。
    for (const value of Object.values(submit.body ?? {})) collect(value, submit.contentType !== 'multipart')
  }
  return (param: string) => variables.has(param) || objects.has(param.split('.')[0])
}

/** 按本次请求的模型和编辑模式读取同一份能力配置。 */
export function getCustomRequestCapabilities(
  provider: CustomProviderDefinition | null | undefined,
  profile: ApiProfile,
  edit: boolean,
  family: 'gemini' | 'grok' | 'seedream' | null,
): CustomRequestCapabilities | undefined {
  if (!provider) return undefined
  const model = resolveCustomProviderModel(provider, profile.model)
  const mapping = edit ? model.editSubmit ?? model.submit : model.submit
  // sub2api 的 Grok 编辑接口只有 JSON 请求能保留 quality。
  const grok = provider.id === 'sb2api-async' && family === 'grok'
  const submit: CustomProviderSubmitMapping = grok
    ? { path: mapping.path, taskIdPath: mapping.taskIdPath, method: 'POST', contentType: 'json', ...GROK_IMAGE_REQUEST }
    : mapping
  const maps = getSubmitParamMapping(submit)
  const files = submit.method !== 'GET' && submit.contentType === 'multipart' ? submit.files : undefined
  const allData = grok && edit || maps('$inputImages.dataUrls') || maps('$inputImages.base64') || Boolean(files?.some((file) => file.source === 'inputImages'))
  const urlSlots = new Set<number>()
  let inputLimit = 0
  for (; inputLimit < MAX_INPUT_IMAGES; inputLimit++) {
    if (allData || maps(`$inputImages.dataUrls.${inputLimit}`) || maps(`$inputImages.base64.${inputLimit}`)) continue
    if (!maps('$inputImages.urls') && !maps(`$inputImages.urls.${inputLimit}`)) break
    urlSlots.add(inputLimit)
  }
  const sizeUsesRatio = model.imageSize?.mode === 'aspect-ratio' || (!model.imageSize && family !== null)
  const pixelSize = maps('$params.size') || maps('$size.pixels')
  const seedreamSize = !model.imageSize && family === 'seedream' && pixelSize
  return {
    submit,
    poll: model.poll,
    maps,
    aspectRatio: maps('$params.aspect_ratio') || (sizeUsesRatio && maps('$params.size')) || seedreamSize,
    resolution: maps('$params.resolution') || maps('$resolution.upper') || maps('$resolution.lower') || seedreamSize,
    quality: maps('$params.quality'),
    watermark: maps('$params.watermark'),
    model,
    mask: maps('$mask.dataUrl') || Boolean(files?.some((file) => file.source === 'mask')),
    pixelSize,
    inputLimit,
    urlSlots,
    inputUrlError(urls: ReadonlyArray<string | null | undefined>, count = urls.length) {
      const missing = [...urlSlots].filter((idx) => idx < count && !urls[idx]).length
      if (missing) return `当前服务商只接受链接参考图，有 ${missing} 张参考图不是通过链接添加的。请在输入框的「+ → 添加链接」中添加，或移除这些参考图后重试。`
    },
    imageSize: model.imageSize,
  }
}

export function customProviderSupportsNativeTransparentBackground(provider: CustomProviderDefinition, model?: string): boolean {
  // 保存配置时保留任一模型可用的偏好，请求时按实际模型判断。
  const mappings = model === undefined ? [provider, ...provider.modelOverrides ?? []] : [resolveCustomProviderModel(provider, model)]
  return mappings.some((mapping) => getSubmitParamMapping(mapping.submit)('$params.background')
    && (!mapping.editSubmit || getSubmitParamMapping(mapping.editSubmit)('$params.background')))
}
