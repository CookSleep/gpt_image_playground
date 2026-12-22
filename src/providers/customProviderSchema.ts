import type {
  CustomProviderContentType,
  CustomProviderDefinition,
  CustomProviderFileMapping,
  CustomProviderImageSize,
  CustomProviderModelMapping,
  CustomProviderPollMapping,
  CustomProviderRequestMethod,
  CustomProviderResultMapping,
  CustomProviderSubmitMapping,
  CustomProviderTemplate,
  DisabledParameterValues,
} from '../types'
import { IMAGE_PARAMETER_VALUES } from '../types'
import { assertImageCapabilityRules } from '../domain/image/capabilityRules'
import { customProviderSupportsNativeTransparentBackground } from '../domain/image/customCapabilities'
import { isRecord } from '../lib/isRecord'
import { BUILT_IN_PROVIDER_IDS } from './providerOptions'

export { BUILT_IN_PROVIDER_IDS } from './providerOptions'

export const DEFAULT_CUSTOM_PROVIDER_PATHS = {
  generationPath: 'images/generations',
  editPath: 'images/edits',
  taskPath: 'images/tasks/{task_id}',
}
export const DEFAULT_GENERATE_BODY = {
  model: '$profile.model',
  prompt: '$prompt',
  size: '$params.size',
  quality: '$params.quality',
  output_format: '$params.output_format',
  moderation: '$params.moderation',
  output_compression: '$params.output_compression',
  n: '$params.n',
  background: '$params.background',
}
export const DEFAULT_EDIT_BODY = DEFAULT_GENERATE_BODY
export const DEFAULT_OPENAI_RESULT: CustomProviderResultMapping = {
  imageUrlPaths: ['data.*.url'],
  b64JsonPaths: ['data.*.b64_json'],
}
export const DEFAULT_EDIT_FILES: CustomProviderFileMapping[] = [
  { field: 'image[]', source: 'inputImages', array: true },
  { field: 'mask', source: 'mask' },
]

const SUB2API_BODY = {
  ...DEFAULT_GENERATE_BODY,
  complexity: '$params.complexity',
  frame_count: '$params.frame_count',
  frame_duration_ms: '$params.frame_duration_ms',
  svg: '$params.svg',
}

export const SUB2API_PROVIDER: CustomProviderDefinition = {
  id: 'sb2api-async',
  name: 'sub2api（异步）',
  template: 'http-image',
  submit: {
    path: 'images/generations/async',
    method: 'POST',
    contentType: 'json',
    body: SUB2API_BODY,
    taskIdPath: 'task_id',
  },
  editSubmit: {
    path: 'images/edits/async',
    method: 'POST',
    contentType: 'multipart',
    body: SUB2API_BODY,
    files: DEFAULT_EDIT_FILES,
    taskIdPath: 'task_id',
  },
  poll: {
    path: 'images/tasks/{task_id}',
    method: 'GET',
    intervalSeconds: 3,
    statusPath: 'status',
    successValues: ['completed'],
    failureValues: ['failed'],
    errorPath: 'error.message',
    result: {
      imageUrlPaths: ['result.data.*.url'],
      b64JsonPaths: ['result.data.*.b64_json'],
    },
  },
}

const IMAGINEART_IMAGE_SIZE: CustomProviderImageSize = {
  mode: 'aspect-ratio',
  ratios: ['auto', '1:1', '9:16', '16:9', '4:3', '3:4', '2:3', '3:2', '21:9', '4:5', '5:4'],
  resolutions: [],
}

const IMAGINEART_POLL: CustomProviderPollMapping = {
  path: 'generations/{task_id}/status',
  method: 'GET',
  intervalSeconds: 3,
  statusPath: 'data.status',
  successValues: ['completed'],
  failureValues: ['failed'],
  errorPath: 'data.message',
  result: { imageUrlPaths: ['data.images.*.url'] },
}

const IMAGINEART_SUBMIT: CustomProviderSubmitMapping = {
  path: 'image/generate',
  method: 'POST',
  contentType: 'json',
  body: {
    model: '$profile.model',
    input: { prompt: '$prompt', aspect_ratio: '$params.aspect_ratio' },
  },
  omitValues: { '$params.aspect_ratio': ['auto'] },
  taskIdPath: 'data.id',
}

const IMAGINEART_EDIT_SUBMIT: CustomProviderSubmitMapping = {
  ...IMAGINEART_SUBMIT,
  body: {
    model: '$profile.model',
    input: {
      prompt: '$prompt',
      image_urls: '$inputImages.urls',
      aspect_ratio: '$params.aspect_ratio',
    },
  },
}

export const IMAGINEART_PROVIDER: CustomProviderDefinition = {
  id: 'imagineart',
  name: 'ImagineArt',
  template: 'http-image',
  imageSize: IMAGINEART_IMAGE_SIZE,
  capabilityRules: [{
    params: { input_image_count: { max: 0 } },
    reason: 'imagineart-2.0 不支持参考图，请切换到 imagineart-2.0-edit',
  }],
  submit: IMAGINEART_SUBMIT,
  poll: IMAGINEART_POLL,
  modelOverrides: [{
    models: ['imagineart-2.0-edit'],
    imageSize: IMAGINEART_IMAGE_SIZE,
    capabilityRules: [{
      params: { input_image_count: { min: 1, max: 3 } },
      reason: 'imagineart-2.0-edit 需要 1–3 张链接参考图',
    }],
    submit: IMAGINEART_EDIT_SUBMIT,
    editSubmit: IMAGINEART_EDIT_SUBMIT,
    poll: IMAGINEART_POLL,
  }],
}

function isCustomProviderTemplate(value: unknown): value is CustomProviderTemplate {
  return value === 'http-image'
}

function normalizeProviderPath(value: unknown, fallback: string): string {
  return (typeof value === 'string' && value.trim() ? value : fallback).trim().replace(/^\/+/, '').replace(/^v1\//, '')
}

function normalizeStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value) && !Array.isArray(value)) return undefined

  const entries = Object.entries(value)
    .filter((entry): entry is [string, string | number | boolean] =>
      typeof entry[0] === 'string' && ['string', 'number', 'boolean'].includes(typeof entry[1]),
    )
    .map(([key, item]) => [key, String(item)] as const)

  return entries.length ? Object.fromEntries(entries) : undefined
}

function normalizeStringArray(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => item.trim())
    : fallback
}

function normalizeRequestMethod(value: unknown, fallback: CustomProviderRequestMethod = 'POST'): CustomProviderRequestMethod {
  return value === 'GET' || value === 'POST' ? value : fallback
}

function normalizeContentType(value: unknown, fallback: CustomProviderContentType = 'json'): CustomProviderContentType {
  return value === 'multipart' || value === 'json' ? value : fallback
}

function normalizeBodyTemplate(value: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  return isRecord(value) ? value : fallback
}

function normalizeFileMappings(value: unknown, fallback: CustomProviderFileMapping[] = []): CustomProviderFileMapping[] {
  if (!Array.isArray(value)) return fallback
  const files = value
    .map((item): CustomProviderFileMapping | null => {
      if (!isRecord(item) || typeof item.field !== 'string' || !item.field.trim()) return null
      if (item.source !== 'inputImages' && item.source !== 'mask') return null
      return {
        field: item.field.trim(),
        source: item.source,
        array: Boolean(item.array),
      }
    })
    .filter((item): item is CustomProviderFileMapping => Boolean(item))
  return files.length ? files : fallback
}

function normalizeResultMapping(value: unknown, fallback: CustomProviderResultMapping = DEFAULT_OPENAI_RESULT): CustomProviderResultMapping {
  const record = isRecord(value) ? value : {}
  const imageUrlPaths = normalizeStringArray(record.imageUrlPaths, fallback.imageUrlPaths ?? [])
  const b64JsonPaths = normalizeStringArray(record.b64JsonPaths, fallback.b64JsonPaths ?? [])
  return {
    imageUrlPaths,
    b64JsonPaths,
  }
}

function normalizeDisabledParameterValues(value: unknown): DisabledParameterValues | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(IMAGE_PARAMETER_VALUES).flatMap(([key, choices]) => {
    const input = value[key]
    if (!Array.isArray(input)) return []
    const disabled = choices.filter((choice) => input.includes(choice))
    return disabled.length ? [[key, disabled]] : []
  })
  return Object.fromEntries(entries)
}

function normalizeSubmitMapping(value: unknown, fallback: CustomProviderSubmitMapping): CustomProviderSubmitMapping {
  const record = isRecord(value) ? value : {}
  const contentType = normalizeContentType(record.contentType, fallback.contentType ?? 'json')
  const omitValues = isRecord(record.omitValues) ? Object.fromEntries(Object.entries(record.omitValues).flatMap(([key, values]) => {
    if (!key.startsWith('$') || !Array.isArray(values)) return []
    const items = values.filter((item): item is string | number | boolean => typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item))
    return items.length ? [[key, items]] : []
  })) : fallback.omitValues
  return {
    path: normalizeProviderPath(record.path, fallback.path),
    method: normalizeRequestMethod(record.method, fallback.method ?? 'POST'),
    contentType,
    query: normalizeStringRecord(record.query) ?? fallback.query,
    body: normalizeBodyTemplate(record.body, fallback.body ?? (contentType === 'multipart' ? DEFAULT_EDIT_BODY : DEFAULT_GENERATE_BODY)),
    disabledParameterValues: normalizeDisabledParameterValues(record.disabledParameterValues),
    omitValues,
    files: contentType === 'multipart' ? normalizeFileMappings(record.files, fallback.files) : undefined,
    taskIdPath: typeof record.taskIdPath === 'string' && record.taskIdPath.trim() ? record.taskIdPath.trim() : fallback.taskIdPath,
    result: normalizeResultMapping(record.result, fallback.result ?? DEFAULT_OPENAI_RESULT),
  }
}

function normalizePollMapping(value: unknown, fallback?: CustomProviderPollMapping): CustomProviderPollMapping | undefined {
  if (!isRecord(value) && !fallback) return undefined
  const record = isRecord(value) ? value : {}
  const path = normalizeProviderPath(record.path, fallback?.path ?? DEFAULT_CUSTOM_PROVIDER_PATHS.taskPath)
  const statusPath = typeof record.statusPath === 'string' && record.statusPath.trim() ? record.statusPath.trim() : fallback?.statusPath
  if (!statusPath) return undefined

  return {
    path,
    method: normalizeRequestMethod(record.method, fallback?.method ?? 'GET'),
    query: normalizeStringRecord(record.query) ?? fallback?.query,
    intervalSeconds: typeof record.intervalSeconds === 'number' && Number.isFinite(record.intervalSeconds)
      ? Math.max(1, record.intervalSeconds)
      : fallback?.intervalSeconds ?? 5,
    statusPath,
    successValues: normalizeStringArray(record.successValues, fallback?.successValues ?? ['SUCCESS', 'succeeded', 'completed', 'COMPLETED']),
    failureValues: normalizeStringArray(record.failureValues, fallback?.failureValues ?? ['FAILURE', 'failed', 'error', 'FAILED', 'cancelled']),
    errorPath: typeof record.errorPath === 'string' && record.errorPath.trim() ? record.errorPath.trim() : fallback?.errorPath,
    result: normalizeResultMapping(record.result, fallback?.result ?? DEFAULT_OPENAI_RESULT),
  }
}

function legacyCustomProviderToManifest(record: Record<string, unknown>): Record<string, unknown> | null {
  if (record.template !== 'openai-compatible' && record.template !== 'openai-compatible-async') return null
  const isAsync = record.template === 'openai-compatible-async'
  const taskResultPath = typeof record.taskResultPath === 'string' && record.taskResultPath.trim() ? record.taskResultPath.trim() : 'data.data'
  return {
    id: record.id,
    name: record.name,
    modelList: record.modelList,
    capabilityRules: record.capabilityRules,
    disabledParameterValues: record.disabledParameterValues,
    template: 'http-image',
    submit: {
      path: record.generationPath ?? DEFAULT_CUSTOM_PROVIDER_PATHS.generationPath,
      method: 'POST',
      contentType: 'json',
      query: isAsync ? normalizeStringRecord(record.submitQuery) ?? { async: 'true' } : undefined,
      body: DEFAULT_GENERATE_BODY,
      taskIdPath: isAsync ? (record.taskIdPath ?? 'data') : undefined,
      result: DEFAULT_OPENAI_RESULT,
    },
    editSubmit: {
      path: record.editPath ?? DEFAULT_CUSTOM_PROVIDER_PATHS.editPath,
      method: 'POST',
      contentType: 'multipart',
      query: isAsync ? normalizeStringRecord(record.submitQuery) ?? { async: 'true' } : undefined,
      body: DEFAULT_EDIT_BODY,
      files: DEFAULT_EDIT_FILES,
      taskIdPath: isAsync ? (record.taskIdPath ?? 'data') : undefined,
      result: DEFAULT_OPENAI_RESULT,
    },
    poll: isAsync ? {
      path: record.taskPath ?? DEFAULT_CUSTOM_PROVIDER_PATHS.taskPath,
      method: 'GET',
      statusPath: record.taskStatusPath ?? 'data.status',
      successValues: normalizeStringArray(record.taskSuccessValues, ['SUCCESS', 'succeeded', 'completed', 'COMPLETED']),
      failureValues: normalizeStringArray(record.taskFailureValues, ['FAILURE', 'failed', 'error', 'FAILED']),
      errorPath: 'data.fail_reason',
      intervalSeconds: typeof record.pollIntervalSeconds === 'number' ? record.pollIntervalSeconds : 5,
      result: {
        imageUrlPaths: [`${taskResultPath}.data.*.url`],
        b64JsonPaths: [`${taskResultPath}.data.*.b64_json`],
      },
    } : undefined,
  }
}

function createCustomProviderId(name: string, usedIds: Set<string>): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'custom'
  let id = `custom-${slug}`
  let index = 2
  while (usedIds.has(id) || BUILT_IN_PROVIDER_IDS.has(id)) {
    id = `custom-${slug}-${index}`
    index += 1
  }
  usedIds.add(id)
  return id
}

function normalizeCustomProviderMapping(record: Record<string, unknown>): CustomProviderModelMapping {
  const capabilityRules = record.capabilityRules
  if (capabilityRules !== undefined) assertImageCapabilityRules(capabilityRules)
  const imageSize = isRecord(record.imageSize) ? record.imageSize : undefined
  const ratios = normalizeStringArray(imageSize?.ratios, []).filter((value) => /^[a-z][a-z0-9_-]*$/i.test(value) || /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(value) && value.split(':').every((part) => Number(part) > 0))
  const resolutions = normalizeStringArray(imageSize?.resolutions, []).map((value) => value.toUpperCase())

  return {
    capabilityRules,
    disabledParameterValues: normalizeDisabledParameterValues(record.disabledParameterValues),
    imageSize: imageSize?.mode === 'pixels' ? { mode: 'pixels' }
      : imageSize?.mode === 'aspect-ratio' && ratios.length && Array.isArray(imageSize.resolutions)
        ? { mode: 'aspect-ratio', ratios: [...new Set(ratios)], resolutions: [...new Set(resolutions)] }
        : undefined,
    submit: normalizeSubmitMapping(record.submit, {
      path: DEFAULT_CUSTOM_PROVIDER_PATHS.generationPath,
      method: 'POST',
      contentType: 'json',
      body: DEFAULT_GENERATE_BODY,
      result: DEFAULT_OPENAI_RESULT,
    }),
    editSubmit: isRecord(record.editSubmit) ? normalizeSubmitMapping(record.editSubmit, {
      path: DEFAULT_CUSTOM_PROVIDER_PATHS.editPath,
      method: 'POST',
      contentType: 'multipart',
      body: DEFAULT_EDIT_BODY,
      files: DEFAULT_EDIT_FILES,
      result: DEFAULT_OPENAI_RESULT,
    }) : undefined,
    poll: normalizePollMapping(record.poll),
  }
}

function assertCustomProviderId(id: string) {
  if (BUILT_IN_PROVIDER_IDS.has(id)) {
    throw new Error(`自定义服务商的 id「${id}」与内置服务商冲突，请修改自定义服务商 ID 及其引用，或直接使用对应的内置服务商`)
  }
}

export function validateCustomProviderIds(input: unknown) {
  if (input === undefined) return
  if (!Array.isArray(input)) throw new Error('customProviders 必须是数组')
  const ids = new Set<string>()
  for (const item of input) {
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (!id) continue
    assertCustomProviderId(id)
    if (ids.has(id)) throw new Error(`自定义服务商的 id「${id}」重复`)
    ids.add(id)
  }
}

export function normalizeCustomProviderDefinition(input: unknown, usedIds = new Set<string>(), reservedIds = usedIds): CustomProviderDefinition | null {
  if (!isRecord(input) && !Array.isArray(input)) return null
  const rawRecord = input as Record<string, unknown>
  const record = legacyCustomProviderToManifest(rawRecord) ?? rawRecord
  const explicitId = typeof record.id === 'string' ? record.id.trim() : ''
  assertCustomProviderId(explicitId)
  const template = record.template == null ? 'http-image' : isCustomProviderTemplate(record.template) ? record.template : null
  if (!template || !isRecord(record.submit)) return null

  const rawName = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : '自定义服务商'
  const id = explicitId && !usedIds.has(explicitId)
    ? explicitId
    : createCustomProviderId(rawName, reservedIds)
  usedIds.add(id)

  const modelList = isRecord(record.modelList) ? record.modelList : undefined
  const path = normalizeProviderPath(modelList?.path, '')
  return {
    id,
    name: rawName,
    template,
    modelList: path ? {
      path,
      listPath: typeof modelList?.listPath === 'string' ? modelList.listPath.trim() : undefined,
      nextCursorPath: typeof modelList?.nextCursorPath === 'string' ? modelList.nextCursorPath.trim() : undefined,
      cursorParam: typeof modelList?.cursorParam === 'string' ? modelList.cursorParam.trim() : undefined,
      idPath: typeof modelList?.idPath === 'string' ? modelList.idPath.trim() : undefined,
    } : undefined,
    ...normalizeCustomProviderMapping(record),
    modelOverrides: Array.isArray(record.modelOverrides) ? record.modelOverrides.flatMap((item) => {
      if (!isRecord(item) || !isRecord(item.submit)) return []
      const models = normalizeStringArray(item.models, [])
      return models.length ? [{ models, ...normalizeCustomProviderMapping(item) }] : []
    }) : undefined,
  }
}

/** 当前配置和部署快照共用同一组 ID，先预留所有显式 ID 再为冲突项分配名称。 */
export function getStoredProviderIdMap(...sources: unknown[]) {
  const ids = new Set(sources.flatMap((source) => isRecord(source) && Array.isArray(source.customProviders)
    ? source.customProviders.flatMap((p) => typeof p?.id === 'string' ? [p.id.trim()] : [])
    : []))
  const renamed = new Map<string, string>()
  for (const id of BUILT_IN_PROVIDER_IDS) {
    if (ids.has(id)) renamed.set(id, createCustomProviderId(id, ids))
  }
  return renamed
}

export function remapStoredProviderIds(input: unknown, renamed = getStoredProviderIdMap(input)): Record<string, unknown> {
  const record = isRecord(input) ? input : {}
  if (!renamed.size) return record
  const remap = (id: unknown) => typeof id === 'string' ? renamed.get(id.trim()) ?? id : id
  return {
    ...record,
    customProviders: Array.isArray(record.customProviders)
      ? record.customProviders.map((p) => isRecord(p) ? { ...p, id: remap(p.id) } : p) : record.customProviders,
    providerOrder: Array.isArray(record.providerOrder) ? record.providerOrder.map(remap) : record.providerOrder,
    profiles: Array.isArray(record.profiles) ? record.profiles.map((profile) => isRecord(profile) ? {
      ...profile,
      provider: remap(profile.provider),
      providerDrafts: isRecord(profile.providerDrafts)
        ? Object.fromEntries(Object.entries(profile.providerDrafts).map(([id, draft]) => [remap(id), draft]))
        : profile.providerDrafts,
    } : profile) : record.profiles,
  }
}

export function normalizeCustomProviderDefinitions(input: unknown, skipInvalid = false): CustomProviderDefinition[] {
  const usedIds = new Set<string>()
  const list = Array.isArray(input) ? input : []
  const reservedIds = new Set(list.flatMap((item) => typeof item?.id === 'string' ? [item.id.trim()] : []))
  return list.flatMap((item) => {
    try {
      const provider = normalizeCustomProviderDefinition(item, usedIds, reservedIds)
      return provider ? [provider] : []
    } catch (err) {
      if (!skipInvalid) throw err
      console.warn('忽略无法读取的本地服务商配置', err)
      return []
    }
  })
}

export function getCustomProviderIds(providers: CustomProviderDefinition[]) {
  return {
    customProviderIds: new Set(providers.map((provider) => provider.id)),
    nativeTransparentProviderIds: new Set(providers.filter((provider) => customProviderSupportsNativeTransparentBackground(provider)).map((provider) => provider.id)),
  }
}

export function validateCustomProviderTaskMappings(providers: CustomProviderDefinition[]) {
  const invalid = providers.find((provider) =>
    ((provider.submit.taskIdPath || provider.editSubmit?.taskIdPath) && !provider.poll)
    || provider.modelOverrides?.some((item) => (item.submit.taskIdPath || item.editSubmit?.taskIdPath) && !item.poll && !provider.poll),
  )
  if (invalid) throw new Error(`自定义服务商「${invalid.name}」配置了 taskIdPath，但缺少 poll`)
}

export function getCustomProviderDedupKey({ id, ...config }: CustomProviderDefinition): string {
  return JSON.stringify(config)
}

export function mergeImportedCustomProviders(currentProviders: CustomProviderDefinition[], importedProviders: CustomProviderDefinition[]) {
  const providers = [...currentProviders]
  const providerIdMap = new Map<string, string>()
  const usedIds = new Set(providers.map((provider) => provider.id))

  for (const provider of importedProviders) {
    const sameIdIdx = providers.findIndex((item) => item.id === provider.id)
    if (sameIdIdx >= 0) {
      providers[sameIdIdx] = provider
      providerIdMap.set(provider.id, provider.id)
      continue
    }

    const normalized = normalizeCustomProviderDefinition(provider, usedIds)
    if (!normalized) continue
    providerIdMap.set(provider.id, normalized.id)
    providers.push(normalized)
  }

  return { providers, providerIdMap }
}

export function usesCompatibleImageTaskProtocol(provider: string) {
  return provider === 'openai' || provider === 'new-api' || provider === 'xai' || provider === 'bytedance'
}

/** Images 兼容接口的任务 ID 与 /tasks/{task_id} 查询协议 */
export const OPENAI_IMAGE_TASK_PROVIDER: CustomProviderDefinition = {
  id: 'openai',
  name: 'OpenAI Images 异步任务',
  submit: { path: 'images/generations', taskIdPath: 'data.0.task_id' },
  poll: {
    path: 'tasks/{task_id}',
    intervalSeconds: 4,
    statusPath: 'data.status',
    successValues: ['completed'],
    failureValues: ['failed', 'cancelled'],
    errorPath: 'data.error.message',
    result: { imageUrlPaths: ['data.result.images.*.url'] },
  },
}
