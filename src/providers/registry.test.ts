import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type CustomProviderDefinition } from '../types'
import { createDefaultOpenAIProfile, DEFAULT_BASE_URL, DEFAULT_FAL_BASE_URL, DEFAULT_FAL_MODEL_LIST, DEFAULT_IMAGINEART_BASE_URL, DEFAULT_IMAGINEART_MODEL_LIST, DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL, NATIVE_IMAGE_PROVIDERS } from './profileConfig'
import { IMAGINEART_PROVIDER, OPENAI_IMAGE_TASK_PROVIDER, SUB2API_PROVIDER } from './customProviderSchema'
import { getProviderAdapter, pollProviderAsyncJob } from './registry'
import * as fal from './fal'

const profile = createDefaultOpenAIProfile({ baseUrl: 'https://example.test', apiProxy: false })
const settings = { customProviders: [] }
const signal = new AbortController().signal
const job = { jobId: 'example/1' }
const image = 'data:image/png;base64,QQ=='

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('内置服务商', () => {
  it.each([
    ['openai', DEFAULT_BASE_URL, 'v1', DEFAULT_IMAGES_MODEL, true, true, true, true],
    ['google', NATIVE_IMAGE_PROVIDERS.google.baseUrl, 'v1beta', NATIVE_IMAGE_PROVIDERS.google.model, false, false, false, false],
    ['xai', NATIVE_IMAGE_PROVIDERS.xai.baseUrl, 'v1', NATIVE_IMAGE_PROVIDERS.xai.model, false, false, true, true],
    ['bytedance', NATIVE_IMAGE_PROVIDERS.bytedance.baseUrl, 'v3', NATIVE_IMAGE_PROVIDERS.bytedance.model, false, false, true, true],
    ['new-api', '', 'v1', DEFAULT_IMAGES_MODEL, true, true, true, true],
    ['sb2api-async', DEFAULT_BASE_URL, 'v1', DEFAULT_IMAGES_MODEL, true, false, true, true],
    ['fal', DEFAULT_FAL_BASE_URL, 'v1', DEFAULT_FAL_MODEL_LIST, false, false, false, true],
  ] as const)('%s 提供对应的默认配置与能力', (id, baseUrl, apiVersion, model, codexCli, apiProxy, b64, asyncRecovery) => {
    const adapter = getProviderAdapter(settings, id)
    expect(adapter).toMatchObject({ id, kind: 'builtin', defaults: { baseUrl, apiVersion } })
    const defaultModel = adapter.defaults.defaultModel
    expect(typeof defaultModel === 'function' ? defaultModel('images') : defaultModel).toBe(model)
    expect(adapter.features).toMatchObject({
      modelList: true, codexCli, apiProxy, asyncRecovery, openAICompatible: codexCli,
      streaming: id === 'openai' || id === 'new-api' || id === 'google', responseFormatB64Json: b64, apiModes: id === 'openai' || id === 'new-api' ? ['images', 'responses'] : ['images'],
    })
    expect(Boolean(adapter.pollAsyncJob)).toBe(asyncRecovery)
  })

  it('Responses 和 Images 按模式与模型判断默认值和透明背景', () => {
    const adapter = getProviderAdapter(settings, 'openai')
    expect(adapter.defaults.defaultModel).toEqual(expect.any(Function))
    expect(typeof adapter.defaults.defaultModel === 'function' && adapter.defaults.defaultModel('responses')).toBe(DEFAULT_RESPONSES_MODEL)
    expect(adapter.features.nativeTransparent('gemini-example-image', 'images')).toBe(false)
    expect(adapter.features.nativeTransparent('gemini-example-image', 'responses')).toBe(true)
    expect(getProviderAdapter(settings, 'google').features.nativeTransparent('gemini-nano-banana-3', 'images')).toBe(true)
    expect(getProviderAdapter(settings, 'google').features.nativeTransparent('gemini-3.1-flash-image', 'images')).toBe(false)
    expect(getProviderAdapter(settings, 'new-api').features.nativeTransparent('gemini-nano-banana-3', 'images')).toBe(true)
    expect(getProviderAdapter(settings, 'new-api').features.nativeTransparent('gemini-3.1-flash-image', 'images')).toBe(false)
    expect(getProviderAdapter(settings, 'bytedance').features.nativeTransparent('doubao-seedream-5-5-261028', 'images')).toBe(true)
    expect(getProviderAdapter(settings, 'xai').features.nativeTransparent('grok-imagine-image-2.1', 'images')).toBe(false)
    expect(getProviderAdapter(settings, 'fal').features.nativeTransparent('google/nano-banana-3', 'images')).toBe(true)
    expect(getProviderAdapter(settings, 'fal').features.nativeTransparent('google/nano-banana-2.1', 'images')).toBe(false)
    expect(getProviderAdapter(settings, 'fal').features.nativeTransparent('bytedance/seedream/v6.0/text-to-image', 'images')).toBe(true)
    expect(getProviderAdapter(settings, 'fal').features.nativeTransparent('xai/grok-imagine-image/v2.1/text-to-image', 'images')).toBe(false)
  })

  it.each([
    ['openai', 'v1/tasks'],
    ['new-api', 'v1/tasks'],
    ['xai', 'v1/tasks'],
    ['bytedance', 'v3/tasks'],
    ['sb2api-async', 'v1/images/tasks'],
  ])('%s 使用相应的任务查询协议', async (provider, path) => {
    const sub2api = provider === 'sb2api-async'
    const fetch = vi.fn().mockResolvedValue(Response.json(sub2api
      ? { status: 'completed', result: { data: [{ url: image }] } }
      : { data: { status: 'completed', result: { images: [{ url: image }] } } }))
    vi.stubGlobal('fetch', fetch)
    const result = await pollProviderAsyncJob(settings, { ...profile, provider }, job, DEFAULT_PARAMS, signal)
    expect(result.images).toEqual([image])
    expect(fetch).toHaveBeenCalledWith(`https://example.test/${path}/example%2F1`, expect.objectContaining({ method: 'GET', signal }))
  })

  it('ImagineArt 使用异步任务协议且不提供模型列表拉取', async () => {
    const adapter = getProviderAdapter(settings, 'imagineart')
    expect(adapter).toMatchObject({
      id: 'imagineart', label: 'ImagineArt', kind: 'builtin', customProvider: IMAGINEART_PROVIDER,
      defaults: { baseUrl: DEFAULT_IMAGINEART_BASE_URL, apiVersion: 'v1', defaultModel: DEFAULT_IMAGINEART_MODEL_LIST },
      features: {
        apiModes: ['images'], modelList: false, codexCli: false, apiProxy: false,
        responseFormatB64Json: false, streaming: false, asyncRecovery: true, openAICompatible: false,
      },
    })
    expect(adapter.fetchModels).toBeUndefined()
    expect(adapter.features.nativeTransparent('imagineart-2.0')).toBe(false)

    const fetch = vi.fn().mockResolvedValue(Response.json({
      status: 'success',
      data: { id: 'example/1', status: 'completed', images: [{ url: image }] },
    }))
    vi.stubGlobal('fetch', fetch)
    const config = { ...profile, provider: 'imagineart', baseUrl: DEFAULT_IMAGINEART_BASE_URL, model: 'imagineart-2.0' }
    await expect(pollProviderAsyncJob(settings, config, job, DEFAULT_PARAMS, signal)).resolves.toMatchObject({ images: [image] })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.imagine.art/v1/generations/example%2F1/status',
      expect.objectContaining({ method: 'GET', signal }),
    )
  })

  it('fal.ai 恢复已保存的端点，缺少端点时报告错误', async () => {
    const poll = vi.spyOn(fal, 'getFalQueuedImageResult').mockResolvedValue({ images: [image] })
    const config = { ...profile, provider: 'fal' }
    await expect(pollProviderAsyncJob(settings, config, job, DEFAULT_PARAMS)).rejects.toThrow('端点')
    const endpoint = 'example/image/edit'
    await expect(pollProviderAsyncJob(settings, config, { ...job, endpoint }, DEFAULT_PARAMS, signal)).resolves.toEqual({ images: [image] })
    expect(poll).toHaveBeenCalledExactlyOnceWith(config, endpoint, job.jobId, DEFAULT_PARAMS, signal)
  })

  it('Google 不提供异步任务恢复', async () => {
    await expect(pollProviderAsyncJob(settings, { ...profile, provider: 'google' }, job, DEFAULT_PARAMS)).rejects.toThrow('不支持异步任务恢复')
  })
})

describe('自定义服务商', () => {
  const definition: CustomProviderDefinition = { id: 'custom-example', name: 'Example', submit: { path: 'image' } }

  it('按当前 Manifest 提供代理、模型列表和恢复能力', async () => {
    const sync = getProviderAdapter({ customProviders: [definition] }, definition.id)
    expect(sync).toMatchObject({ kind: 'custom', label: 'Example', features: { apiProxy: true, modelList: false, asyncRecovery: false } })
    const provider = {
      ...definition, modelList: { path: 'catalog' },
      modelOverrides: [{ models: ['example-*'], submit: { path: 'jobs', taskIdPath: 'id' }, poll: { ...OPENAI_IMAGE_TASK_PROVIDER.poll!, path: 'jobs/{task_id}' } }],
    }
    const config = { customProviders: [provider] }
    const adapter = getProviderAdapter(config, provider.id)
    expect(adapter.defaults.baseUrl).toBe(DEFAULT_BASE_URL)
    expect(adapter.features).toMatchObject({ apiProxy: false, modelList: true, asyncRecovery: true })
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(['example-model']))
      .mockResolvedValueOnce(Response.json({ data: { status: 'completed', result: { images: [{ url: image }] } } }))
    vi.stubGlobal('fetch', fetch)
    const api = { ...profile, provider: provider.id, model: 'example-model' }
    await expect(adapter.fetchModels!(api, { useProxy: false, signal })).resolves.toEqual(['example-model'])
    await expect(pollProviderAsyncJob(config, api, job, DEFAULT_PARAMS, signal)).resolves.toMatchObject({ images: [image] })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://example.test/v1/catalog', 'https://example.test/v1/jobs/example%2F1'])
  })

  it('内置名称优先于导入的同名定义，未知名称明确报错', () => {
    expect(getProviderAdapter({ customProviders: [{ ...definition, id: SUB2API_PROVIDER.id }] }, SUB2API_PROVIDER.id).customProvider).toBe(SUB2API_PROVIDER)
    expect(() => getProviderAdapter(settings, 'constructor')).toThrow('找不到服务商')
  })

  it('自定义服务商按模板映射和模型家族判定原生透明背景', () => {
    const withBg: CustomProviderDefinition = {
      id: 'custom-bg', name: 'With BG', submit: { path: 'image', body: { background: '$params.background' } },
    }
    const withoutBg: CustomProviderDefinition = { id: 'custom-nobg', name: 'No BG', submit: { path: 'image' } }
    const adapterWithBg = getProviderAdapter({ customProviders: [withBg] }, withBg.id)
    const adapterWithoutBg = getProviderAdapter({ customProviders: [withoutBg] }, withoutBg.id)
    expect(adapterWithBg.features.nativeTransparent('gemini-nano-banana-3', 'images')).toBe(true)
    expect(adapterWithBg.features.nativeTransparent('seedream-6.0', 'images')).toBe(true)
    expect(adapterWithBg.features.nativeTransparent('grok-imagine-image-2.1', 'images')).toBe(false)
    expect(adapterWithoutBg.features.nativeTransparent('gemini-nano-banana-3', 'images')).toBe(false)
    expect(adapterWithoutBg.features.nativeTransparent('gpt-image-2.6-sunburst', 'images')).toBe(false)
  })
})
