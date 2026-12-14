import type { ApiProfile, AppSettings, TaskParams } from '../../types'
import { getCustomProviderDefinition } from '../../providers/profileConfig'
import { normalizeSeedreamImageSize, SEEDREAM_AUTO_RESOLUTIONS, SEEDREAM_RESOLUTIONS } from '../../lib/size'
import { getCustomRequestCapabilities } from './customCapabilities'
import { getImageModelFamily, getImageModelFieldsForProfile } from './modelCatalog'
import { getImageParameterPatch, parseCliParameterPatch } from './parameterSchema'
import { getImageSizeMode, resolveImageSpec, type ImageParameterContext } from './resolveImageSpec'

export function getParameterError(spec: ReturnType<typeof resolveImageSpec>, key: keyof TaskParams, value: unknown) {
  const control = spec.controls[key]
  if (control.disabledReason) return `${key}：${control.disabledReason}`
  if (control.type === 'integer' && typeof value === 'number' && control.max !== undefined && value > control.max) {
    return `${key} 最大值为 ${control.max}`
  }
  if (control.type === 'integer' && typeof value === 'number' && control.min !== undefined && value < control.min) {
    return `${key} 最小值为 ${control.min}`
  }
  const option = control.options?.find((item) => item.value === value)
  if (option?.disabledReason) return `${key}=${value}：${option.disabledReason}`
  if (control.type !== 'enum' || option) {
    const reason = spec.output.valueReason(key, value)
    return reason ? `${key}：${reason}` : undefined
  }
  if (key === 'background' && value === 'transparent' && spec.output.transparentReason) return spec.output.transparentReason
  const allowed = control.options?.filter((item) => !item.disabledReason).map((item) => item.value)
  return allowed?.length ? `${key} 只能是 ${allowed.join('、')}` : `当前配置不支持 ${key}=${value}`
}

/** 查询、设置和生成共用显式参数及其别名的校验结果。 */
export function resolveCliParams(
  args: Record<string, unknown>,
  settings: AppSettings,
  profile: ApiProfile,
  draft: TaskParams,
  context: ImageParameterContext,
  input = parseCliParameterPatch(args),
) {
  const patch = getImageParameterPatch(draft, input)
  const family = getImageModelFamily(profile)
  const provider = getCustomProviderDefinition(settings, profile.provider)
  const edit = context.inputImageCount !== undefined ? context.inputImageCount > 0 : Boolean(context.hasInputImages)
  const sizeMode = getImageSizeMode(family, getCustomRequestCapabilities(provider, profile, edit, family))
  let explicitError: string | undefined
  if (sizeMode === 'seedream' && patch.size !== undefined) {
    const size = patch.size.toUpperCase()
    if (size === 'AUTO' || (SEEDREAM_RESOLUTIONS as readonly string[]).includes(size)) {
      patch.aspect_ratio = 'auto'
      if (size !== 'AUTO') patch.resolution = size
    } else if (normalizeSeedreamImageSize(patch.size)) {
      patch.aspect_ratio = 'custom'
      patch.resolution = undefined
    } else {
      explicitError = `Seedream size 必须是 auto、${SEEDREAM_AUTO_RESOLUTIONS.join('、')} 或正整数宽高（如 1281x721）`
    }
  } else if (sizeMode === 'seedream' && patch.resolution !== undefined && draft.aspect_ratio === 'custom' && patch.aspect_ratio === undefined) {
    patch.aspect_ratio = 'auto'
  }
  if (args.transparent_output !== undefined && args.background === undefined && getImageModelFieldsForProfile(profile).background && !context.agent) {
    patch.background = patch.transparent_output ? 'transparent' : 'opaque'
  }

  const resolve = () => resolveImageSpec(settings, profile, { ...draft, ...patch }, { ...context, explicitParams: input, formatPolicy: 'requested' })
  let spec = resolve()
  if (sizeMode === 'seedream' && patch.resolution === undefined
    && (patch.aspect_ratio === undefined || patch.aspect_ratio === 'auto')
    && spec.params.aspect_ratio === 'auto' && spec.error) {
    const auto = spec.resolveSizeSelection({ ...patch, aspect_ratio: 'auto' }, 'ratio')
    if (!auto.error && auto.params.resolution !== spec.params.resolution) {
      patch.resolution = auto.params.resolution
      spec = resolve()
    }
  }
  for (const key of ['quality', 'complexity', 'moderation'] as const) {
    const value = spec.output.choices[key].value
    if (args[key] === undefined && value !== undefined && key in spec.draftChanges) Object.assign(patch, { [key]: value })
  }
  if (args.output_format !== undefined) explicitError ??= spec.output.formatError
  if (args.transparent_output !== undefined && patch.background) explicitError ??= spec.output.valueReason('background', patch.background)
  for (const key of Object.keys(spec.controls) as Array<keyof TaskParams>) {
    if (args[key] === undefined) continue
    const seedreamSize = sizeMode === 'seedream' && (key === 'aspect_ratio' || key === 'resolution' && patch.resolution === spec.params.resolution)
    if (key === 'size' || seedreamSize) {
      if (key === 'aspect_ratio') explicitError ??= getParameterError(spec, key, patch[key])
      const selecting = sizeMode !== 'seedream' ? undefined : patch.resolution ? 'tier' : 'ratio'
      explicitError ??= spec.controls.size.disabledReason ?? spec.resolveSizeSelection(patch, selecting).error
      if (!explicitError) patch.size = spec.params.size
    } else {
      explicitError ??= getParameterError(spec, key, patch[key])
    }
  }
  if (patch.transparent_output && spec.output.transparent) explicitError ??= spec.output.transparentReason
  return { patch, spec, explicitError, error: explicitError ?? spec.error }
}
