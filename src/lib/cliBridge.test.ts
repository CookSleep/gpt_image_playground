import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_PARAMS, type AppSettings, type TaskParams, type TaskRecord } from '../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile } from '../providers/profileConfig'
import { getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { callImageApi, fetchProviderModels } from '../providers/registry'
import { getImageModelFields, resolveImageSpec, normalizeParamsForSettings } from '../domain/image'
import { ensureImageCached } from './imageCache'
import { installCliBridge } from './cliBridge'
import * as platform from './platform'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  submitTask: vi.fn(),
  dimensions: vi.fn(),
  removeTaskOutput: vi.fn(),
  recordSyncDeletion: vi.fn(),
}))
let state: {
  appMode?: 'agent' | 'gallery'
  settings: AppSettings
  params: TaskParams
  imageSourceUrls: Record<string, string>
  inputImages: { id: string }[]
  tasks: TaskRecord[]
  reusedTaskApiProfileId: string | null
  setParams: (patch: Partial<TaskParams>) => void
  setSettings: (settings: AppSettings) => void
  setReusedTaskApiProfile: (id: string | null) => void
  dismissPresetProfile: (id: string) => void
  dismissPresetProvider: (id: string) => void
}

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, isTauri: () => false }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
vi.mock('../providers/registry', { spy: true })
vi.mock('./networkProxy', () => ({ getProxySetting: async () => ({ mode: 'system', url: '' }), setProxySetting: vi.fn() }))
vi.mock('./imageCache', () => ({ ensureImageCached: vi.fn(), ensureImageDimensionsCached: mocks.dimensions }))
vi.mock('./syncStateStorage', () => ({ recordSyncDeletion: mocks.recordSyncDeletion }))
vi.mock('../store', () => ({
  useStore: { getState: () => state },
  submitTask: mocks.submitTask,
  createInputImageFromFile: vi.fn(),
  waitForTaskSettled: vi.fn(),
  removeTaskOutput: mocks.removeTaskOutput,
}))

beforeEach(() => {
  vi.clearAllMocks()
  const profiles = [
    createDefaultOpenAIProfile({ id: 'gpt', model: 'gpt-image-2', apiKey: 'test-key' }),
    createDefaultOpenAIProfile({ id: 'seedream', provider: 'bytedance', model: 'doubao-seedream-5-5-261028', apiKey: 'test-key' }),
  ]
  state = {
    settings: normalizeSettings({ profiles, activeProfileId: 'seedream' }),
    params: { ...DEFAULT_PARAMS },
    tasks: [],
    inputImages: [],
    imageSourceUrls: {},
    reusedTaskApiProfileId: null,
    setParams: (patch) => { state.params = { ...state.params, ...patch } },
    setSettings: (settings) => { state.settings = settings },
    setReusedTaskApiProfile: vi.fn((id: string | null) => { state.reusedTaskApiProfileId = id }),
    dismissPresetProfile: vi.fn(),
    dismissPresetProvider: vi.fn(),
  }
  mocks.invoke.mockResolvedValue(undefined)
  mocks.listen.mockResolvedValue(() => {})
  mocks.dimensions.mockResolvedValue(undefined)
  mocks.removeTaskOutput.mockResolvedValue(true)
  // 在提交入口截取参数，不执行真实生成请求。
  mocks.submitTask.mockResolvedValue([])
  installCliBridge()
})

async function send(tool: string, args: Record<string, unknown>) {
  mocks.invoke.mockClear()
  const listener = mocks.listen.mock.calls[0][1]
  listener({ payload: { id: 1, tool, arguments: args } })
  await vi.waitFor(() => expect(mocks.invoke.mock.calls.some(([cmd]) => cmd === 'cli_respond')).toBe(true))
  return mocks.invoke.mock.calls.find(([cmd]) => cmd === 'cli_respond')![1]
}

describe('CLI 供应商模型列表', () => {
  it('默认只查看当前配置的模型', async () => {
    const original = structuredClone(state.settings)
    vi.mocked(fetchProviderModels).mockResolvedValueOnce(['doubao-seedream-5-5-a', 'doubao-seedream-5-5-b'])
    const reply = await send('fetch_profile_models', {})
    expect(reply.result).toEqual({
      text: 'doubao-seedream-5-5-a\ndoubao-seedream-5-5-b',
      data: { profile_id: 'seedream', models: ['doubao-seedream-5-5-a', 'doubao-seedream-5-5-b'], unsupported_models: [] },
    })
    expect(state.settings).toEqual(original)
  })

  it('过滤不支持的模型并在文本末尾列出原因，追加不支持模型时抛错', async () => {
    vi.mocked(fetchProviderModels).mockResolvedValueOnce(['gpt-image-2', 'dall-e-3', 'veo-2.0-generate-001'])
    const listReply = await send('fetch_profile_models', { id: 'gpt' })
    expect(listReply.error).toBeUndefined()
    expect(listReply.result.data).toEqual({
      profile_id: 'gpt',
      models: ['gpt-image-2'],
      unsupported_models: [
        { model: 'dall-e-3', reason: expect.stringContaining('DALL·E') },
        { model: 'veo-2.0-generate-001', reason: expect.stringContaining('不是支持的文本或图像生成模型') },
      ],
    })
    expect(listReply.result.text).toContain('gpt-image-2')
    expect(listReply.result.text).toContain('以下不支持的模型已过滤：')
    expect(listReply.result.text).toContain('dall-e-3（')

    vi.mocked(fetchProviderModels).mockResolvedValueOnce(['gpt-image-2', 'dall-e-3'])
    const appendReply = await send('fetch_profile_models', { id: 'gpt', append: true, models: ['dall-e-3'] })
    expect(appendReply.error).toContain('dall-e-3')
    expect(state.settings.profiles[0].model).toBe('gpt-image-2')

    // 历史配置残留旧模型时，append 过滤掉旧模型后正常保存新增的受支持模型
    state.settings.profiles[0].model = 'gpt-image-1, gpt-image-2'
    vi.mocked(fetchProviderModels).mockResolvedValueOnce(['gpt-image-2.6-sunburst', 'dall-e-3'])
    const cleanedAppend = await send('fetch_profile_models', { id: 'gpt', append: true })
    expect(cleanedAppend.error).toBeUndefined()
    expect(cleanedAppend.result.data.models).toEqual(['gpt-image-2', 'gpt-image-2.6-sunburst'])
    expect(state.settings.profiles[0].model).toBe('gpt-image-2, gpt-image-2.6-sunburst')

    // 远端返回全是不支持模型且原配置无受支持模型时，append 抛错而不静默写回默认模型
    state.settings.profiles[0].model = 'dall-e-3'
    vi.mocked(fetchProviderModels).mockResolvedValueOnce(['dall-e-2'])
    const emptyAppend = await send('fetch_profile_models', { id: 'gpt', append: true })
    expect(emptyAppend.error).toContain('没有可追加的受支持模型')
    expect(state.settings.profiles[0].model).toBe('dall-e-3')
  })

  it.each([
    { models: undefined, expected: ['example-a', 'example-b'] },
    { models: ['example-b', 'example-b'], expected: ['example-b'] },
  ])('追加到指定配置，并保留请求期间新增的模型：$models', async ({ models, expected }) => {
    vi.mocked(fetchProviderModels).mockImplementationOnce(async () => {
      state.settings.profiles[0].model += ', example-local'
      return ['example-a', 'gpt-image-2', 'example-b']
    })
    const reply = await send('fetch_profile_models', { id: 'gpt', append: true, models })
    expect(reply.result.data.models).toEqual(['gpt-image-2', 'example-local', ...expected])
    expect(state.settings.profiles[0].model).toBe(reply.result.data.models.join(', '))
    expect(state.settings.activeProfileId).toBe('seedream')
  })

  it('桌面端直连供应商，即使导入的配置启用了代理', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const tauri = vi.spyOn(platform, 'isTauri', 'get').mockReturnValue(true)
    const fetch = vi.spyOn(platform, 'apiFetch').mockResolvedValue(Response.json({ data: [] }))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      tauri.mockRestore()
      fetch.mockRestore()
    })
    Object.assign(state.settings.profiles[0], { baseUrl: 'https://example.com', apiProxy: true })
    await send('fetch_profile_models', { id: 'gpt' })
    expect(fetch).toHaveBeenCalledWith('https://example.com/v1/models', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('等待期间切换接口模式时保留新的文本模型列表', async () => {
    vi.mocked(fetchProviderModels).mockImplementationOnce(async () => {
      Object.assign(state.settings.profiles[0], { apiMode: 'responses', model: 'example-text' })
      return ['example-image']
    })
    const reply = await send('fetch_profile_models', { id: 'gpt', append: true })
    expect(reply.error).toContain('重新获取')
    expect(state.settings.profiles[0].model).toBe('example-text')
  })

  it('指定列表外的模型时保留原配置', async () => {
    const original = structuredClone(state.settings)
    vi.mocked(fetchProviderModels).mockResolvedValueOnce(['example-a'])
    const reply = await send('fetch_profile_models', { append: true, models: ['example-b'] })
    expect(reply.error).toContain('不在供应商返回的列表中')
    expect(state.settings).toEqual(original)
  })
})

describe('CLI 生成任务', () => {
  it('读取参考图时切换配置或参数仍提交已校验的值，界面只合并命令参数', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', apiKey: 'example-key', model: 'example-a, example-b', selectedModel: 'example-b' })
    state.settings = normalizeSettings({ profiles: [profile] })
    state.params = { ...DEFAULT_PARAMS, n: 2 }
    const url = 'https://example.com/ref.png'
    state.imageSourceUrls = { 'example-ref': url }
    vi.mocked(ensureImageCached).mockImplementationOnce(async () => {
      state = { ...state, settings: normalizeSettings({ profiles: [{ ...profile, id: 'example-other', selectedModel: 'example-a' }] }),
        params: { ...DEFAULT_PARAMS, n: 3 }, imageSourceUrls: {} }
      return 'data:image/png;base64,example'
    })

    await send('generate_image', { prompt: '测试', reference_images: ['example-ref'], size: '1024x1024' })
    expect(mocks.submitTask).toHaveBeenCalledWith({ input: expect.objectContaining({
      settings: expect.objectContaining({ activeProfileId: 'example', profiles: [expect.objectContaining({ selectedModel: 'example-b' })] }),
      prepared: expect.objectContaining({ params: expect.objectContaining({ n: 2, size: '1024x1024' }) }),
      inputImages: [{ id: 'example-ref', dataUrl: 'data:image/png;base64,example' }], inputImageUrls: [url],
    }) })
    expect(state.params).toMatchObject({ n: 3, size: '1024x1024' })
    expect(state.settings.activeProfileId).toBe('example-other')
  })
})

describe('CLI 有效尺寸', () => {
  it('按规整后的宽高校验规则，查询、保存、任务和请求使用相同尺寸', async ({ onTestFinished }) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'aW1hZ2U=' }))
    onTestFinished(() => fetch.mockRestore())
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'example-image', apiKey: 'example' })
    state.settings = normalizeSettings({
      profiles: [profile], activeProfileId: profile.id,
      customProviders: [{ id: 'custom-example', name: 'Example',
        submit: { path: 'image', body: { size: '$size.pixels' }, result: { b64JsonPaths: ['image'] } },
        capabilityRules: [{ params: { size: { allowed: ['1280x720'] } } }],
      }],
    })
    for (const [size, effective, allowed] of [['1281×721', '1280x720', true], ['1535x1025', '1536x1024', false]] as const) {
      const ui = resolveImageSpec(state.settings, profile, state.params)
      const error = ui.output.sizeError({ size })
      const query = (await send('get_parameters', { size })).result.data.profiles[0].models[0]
      const saved = await send('update_settings', { params: { size } })
      const generated = await send('generate_image', { prompt: 'example', size })
      const request = { settings: state.settings, prompt: 'example', inputImageDataUrls: [], params: { ...state.params, size } }
      if (!allowed) {
        expect(error).toContain(effective)
        expect(query.unavailable_reason).toBe(error)
        expect(saved.error).toBe(error)
        expect(generated.error).toBe(error)
        await expect(callImageApi(request)).rejects.toThrow(error!)
        continue
      }
      expect(error).toBeUndefined()
      expect(query.unavailable_reason).toBeUndefined()
      expect(query.parameters.size.value).toBe(effective)
      expect(saved.result.data.params.size).toBe(effective)
      expect(mocks.submitTask.mock.calls[0][0].input.prepared.params.size).toBe(effective)
      await callImageApi(request)
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ size: effective })
    }
    expect(mocks.submitTask).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each(['fal', 'openai', 'codex', 'custom-example'])('%s 具体宽高模式在查询、设置和提交前拒绝档位字符串', async (provider) => {
    const profile = provider === 'fal' ? createDefaultFalProfile({ id: 'example', model: 'example/image', apiKey: 'example' })
      : createDefaultOpenAIProfile({ id: 'example', provider: provider === 'custom-example' ? provider : 'openai', codexCli: provider === 'codex', apiKey: 'example' })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id,
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'image', body: { pixels: '$size.pixels' } } }],
    })
    const size = '4K'
    const ui = resolveImageSpec(state.settings, getActiveApiProfile(state.settings), { ...state.params, size })
    expect(ui.error).toContain('具体宽高')
    expect((await send('get_parameters', { size })).result.data.profiles[0].models[0].unavailable_reason).toBe(ui.error)
    expect((await send('update_settings', { params: { size } })).error).toBe(ui.error)
    expect((await send('generate_image', { prompt: 'example', size })).error).toBe(ui.error)
    await expect(callImageApi({ settings: state.settings, prompt: 'example', params: { ...state.params, size }, inputImageDataUrls: [] })).rejects.toThrow(ui.error!)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('具体宽高要求两边都大于零', async () => {
    state.settings = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ apiKey: 'example' })] })
    const model = (await send('get_parameters', { size: '0x512' })).result.data.profiles[0].models[0]
    expect(model.unavailable_reason).toContain('具体宽高')
    expect((await send('generate_image', { prompt: 'example', size: '0x512' })).error).toBe(model.unavailable_reason)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('Codex CLI 查询和保存使用提示词中的 1K 尺寸', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', model: 'example-image', codexCli: true })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    const size = '2049x2049'
    const query = (await send('get_parameters', { size })).result.data.profiles[0].models[0]
    expect(query.parameters.size.value).toBe('1024x1024')
    expect((await send('update_settings', { params: { size } })).result.data.params.size).toBe('1024x1024')
  })
})

describe('CLI Seedream dimensions', () => {
  it('uses explicit generation dimensions even after choosing a preset ratio', async () => {
    state.params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '1K' }
    await send('generate_image', { prompt: '测试', size: '1281x721' })
    expect(mocks.submitTask).toHaveBeenCalledOnce()
    expect(normalizeParamsForSettings(state.params, state.settings)).toMatchObject({ size: '1281x721', aspect_ratio: 'custom', resolution: undefined })
  })

  it('uses the target profile when switching profiles and setting dimensions together', async () => {
    state.settings = normalizeSettings({ ...state.settings, activeProfileId: 'gpt' })
    const reply = await send('update_settings', { active_profile_id: 'seedream', params: { size: '8192x512' } })
    expect(reply.error).toBeUndefined()
    expect(state.settings.activeProfileId).toBe('seedream')
    expect(normalizeParamsForSettings(state.params, state.settings)).toMatchObject({ size: '8192x512', aspect_ratio: 'custom' })
  })

  it.each(['auto', '1K', '1.5K', '2K'])('leaves custom mode for %s', async (size) => {
    state.params = { ...DEFAULT_PARAMS, size: '1281x721', aspect_ratio: 'custom' }
    const expected = size === 'auto' ? '2K' : size
    const query = (await send('get_parameters', { size })).result.data.profiles[0].models[0]
    expect(query.parameters.size.value).toBe(expected)
    const reply = await send('update_settings', { params: { size } })
    expect(reply.error).toBeUndefined()
    expect(state.params).toMatchObject({ size: expected, aspect_ratio: 'auto' })
  })

  it('Seedream 按比例使用 4K 后，size auto 回退到 2K', async () => {
    const params = { aspect_ratio: '16:9', resolution: '4K' }
    await send('generate_image', { prompt: '测试', ...params })
    expect(mocks.submitTask.mock.lastCall?.[0].input.prepared.params).toMatchObject({ ...params, size: '3840x2160' })
    const query = (await send('get_parameters', { size: 'auto' })).result.data.profiles[0].models[0]
    expect(query.unavailable_reason).toBeUndefined()
    expect(query.parameters.size.value).toBe('2K')
    const reply = await send('update_settings', { params: { size: 'auto' } })
    expect(reply.error).toBeUndefined()
    expect(state.params).toMatchObject({ size: '2K', aspect_ratio: 'auto', resolution: '2K' })
  })

  it.each([{ all: true }, { profile_id: 'seedream' }])('从 Gemini 自动比例 4K 草稿查询 Seedream 时回退到 2K：%o', async (args) => {
    const gemini = createDefaultOpenAIProfile({ id: 'gemini', provider: 'google', model: 'gemini-3.1-flash-image-preview' })
    state.settings = normalizeSettings({ profiles: [gemini, ...state.settings.profiles], activeProfileId: 'gemini' })
    state.params = { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '4K' }
    const query = await send('get_parameters', args)
    const model = query.result.data.profiles.find((item: { id: string }) => item.id === 'seedream').models[0]
    expect(model.unavailable_reason).toBeUndefined()
    expect(model.parameters).toMatchObject({ aspect_ratio: { value: 'auto' }, resolution: { value: '2K' }, size: { value: '2K' } })
    expect(state.params.resolution).toBe('4K')
  })

  it('仅切换到自动比例时同步回退 Seedream 档位和尺寸', async () => {
    state.params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '4K', size: '3840x2160' }
    const reply = await send('update_settings', { params: { aspect_ratio: 'auto' } })
    expect(reply.error).toBeUndefined()
    expect(state.params).toMatchObject({ aspect_ratio: 'auto', resolution: '2K', size: '2K' })
  })

  it('仅切换到固定比例时同步写入 Seedream 具体宽高', async () => {
    state.params = { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '2K', size: '2K' }
    const reply = await send('update_settings', { params: { aspect_ratio: '16:9' } })
    expect(reply.error).toBeUndefined()
    expect(state.params).toMatchObject({ aspect_ratio: '16:9', resolution: '2K', size: '2730x1536' })
  })

  it('preserves the current custom mode if no size is supplied', async () => {
    state.params = { ...DEFAULT_PARAMS, size: '1281x721', aspect_ratio: 'custom' }
    await send('update_settings', { params: { output_format: 'jpeg' } })
    expect(state.params).toMatchObject({ size: '1281x721', aspect_ratio: 'custom', output_format: 'jpeg' })
  })

  it('keeps GPT size parsing unchanged when switching away from Seedream', async () => {
    await send('update_settings', { active_profile_id: 'gpt', params: { size: '1536x1024' } })
    expect(state.params.size).toBe('1536x1024')
    expect(state.params.aspect_ratio).toBeUndefined()
  })

  it('无效尺寸提示仅列出 Seedream 原生档位', async () => {
    const reply = await send('generate_image', { prompt: '测试', size: '3K' })
    expect(reply.error).toContain('Seedream size 必须是 auto、1K、1.5K、2K 或正整数宽高')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it.each([{ size: '4K' }, { resolution: '4K' }, { aspect_ratio: 'auto', resolution: '4K' }])('自动比例拒绝显式 4K：%o', async (args) => {
    const reply = await send('generate_image', { prompt: '测试', ...args })
    const query = await send('get_parameters', { all: true, ...args })
    expect(reply.error).toBe('自动比例不支持 4K 分辨率')
    expect((await send('update_settings', { params: args })).error).toBe(reply.error)
    expect(query.result.data.profiles.find((item: { id: string }) => item.id === 'seedream').models[0].unavailable_reason).toBe(reply.error)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })
})

describe('CLI 比例与档位', () => {
  it('Seedream 禁用档位时，CLI 只接受具体宽高和仍可用的比例', async () => {
    state.settings = normalizeSettings({ activeProfileId: 'example',
      profiles: [{ id: 'example', provider: 'custom-example', model: 'seedream-5-5-example', apiKey: 'example' }],
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'example', body: { size: '$params.size' } },
        capabilityRules: [{ params: { resolution: false }, reason: '不能选择档位' }],
      }],
    })
    state.params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '1.5K' }
    for (const patch of [{ size: '1.5K' }, { resolution: '1.5K' }]) {
      expect((await send('get_parameters', patch)).result.data.profiles[0].models[0].unavailable_reason).toContain('不能选择档位')
      expect((await send('generate_image', { prompt: 'example', ...patch })).error).toContain('不能选择档位')
    }
    await send('generate_image', { prompt: 'example', aspect_ratio: '16:9' })
    expect(mocks.submitTask.mock.lastCall?.[0].input.prepared.params).toMatchObject({ size: '2730x1536', resolution: undefined })
    await send('generate_image', { prompt: 'example', size: '2048x1152' })
    expect(mocks.submitTask.mock.lastCall?.[0].input.prepared.params).toMatchObject({ size: '2048x1152', aspect_ratio: 'custom', resolution: undefined })
  })

  it('设置比例和档位后由 Seedream 共用逻辑计算宽高', async () => {
    const reply = await send('update_settings', { params: { aspect_ratio: '16:9', resolution: '2k' } })
    expect(reply.error).toBeUndefined()
    expect(normalizeParamsForSettings(state.params, state.settings)).toMatchObject({ size: '2730x1536', aspect_ratio: '16:9', resolution: '2K' })
  })

  it.each(['$params.size', '$size.pixels'])('Seedream 可通过 %s 接收比例与档位，显式参数按映射和上限校验', async (size) => {
    state.settings = normalizeSettings({
      activeProfileId: 'example',
      profiles: [{ id: 'example', provider: 'custom-example', model: 'seedream-5-5', baseUrl: 'https://example.com', apiKey: 'example' }],
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'example', body: { size } }, capabilityRules: [{ params: { n: { max: 1 } } }] }],
    })
    for (const [args, reason] of [[{ n: 4 }, '最大值为 1'], [{ watermark: true }, '未映射水印参数']] as const) {
      expect((await send('generate_image', { prompt: '测试', ...args })).error).toContain(reason)
    }
    expect(mocks.submitTask).not.toHaveBeenCalled()
    await send('generate_image', { prompt: '测试', aspect_ratio: '16:9', resolution: '2K', n: 1 })
    expect(mocks.submitTask).toHaveBeenCalledOnce()
    expect(normalizeParamsForSettings(state.params, state.settings).size).toBe('2730x1536')
  })

  it('从自定义宽高设置档位时恢复自动比例', async () => {
    state.params = { ...DEFAULT_PARAMS, size: '1281x721', aspect_ratio: 'custom' }
    await send('update_settings', { params: { resolution: '1.5K' } })
    expect(state.params).toMatchObject({ aspect_ratio: 'auto', resolution: '1.5K' })
  })

  it('generate 使用自定义服务商的模型覆盖选项', async () => {
    state.settings = normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'custom', provider: 'custom-test', model: 'example-image', apiKey: 'test-key' })],
      activeProfileId: 'custom',
      customProviders: [{ id: 'custom-test', name: '测试', imageSize: { mode: 'pixels' }, submit: { path: 'generate' }, modelOverrides: [
        { models: ['example-*'], imageSize: { mode: 'aspect-ratio', ratios: ['auto', '3:1'], resolutions: ['4K', '8K'] }, submit: { path: 'generate', body: { ratio: '$params.aspect_ratio', resolution: '$resolution.upper' } } },
      ] }],
    })
    await send('generate_image', { prompt: '测试', aspect_ratio: '3:1', resolution: '8k' })
    expect(mocks.submitTask).toHaveBeenCalledOnce()
    expect(normalizeParamsForSettings(state.params, state.settings)).toMatchObject({ size: 'auto', aspect_ratio: '3:1', resolution: '8K' })
    const reply = await send('update_settings', { params: { resolution: '2K' } })
    expect(reply.error).toContain('4K、8K')
  })

  it.each([{ aspect_ratio: '不合法' }, { resolution: '' }, { resolution: '4K' }, { size: '1024x1024', resolution: '2K' }])('无效尺寸设置不修改参数：%s', async (params) => {
    const original = { ...state.params }
    const reply = await send('update_settings', { params })
    expect(reply.error).toBeTruthy()
    expect(state.params).toEqual(original)
  })

  it('具体宽高模式拒绝比例设置', async () => {
    const reply = await send('update_settings', { active_profile_id: 'gpt', params: { aspect_ratio: '16:9' } })
    expect(reply.error).toContain('具体宽高')
    expect(state.settings.activeProfileId).toBe('seedream')
  })
})

describe('CLI 透明背景', () => {
  it('切换格式时清理草稿继承的透明背景和压缩率', async () => {
    state.params = { ...state.params, output_format: 'png', background: 'transparent', transparent_output: true }
    const jpeg = await send('update_settings', { active_profile_id: 'gpt', params: { output_format: 'jpeg', output_compression: 65 } })
    expect(jpeg.error).toBeUndefined()
    expect(state.params).toMatchObject({ output_format: 'jpeg', background: 'opaque', transparent_output: false, output_compression: 65 })
    const png = await send('update_settings', { params: { output_format: 'png' } })
    expect(png.error).toBeUndefined()
    expect(state.params).toMatchObject({ output_format: 'png', output_compression: null })
  })

  it('拒绝互相冲突的显式背景设置', async () => {
    const reply = await send('generate_image', { prompt: '测试', output_format: 'jpeg', transparent_output: true, background: 'opaque' })
    expect(reply.error).toContain('background 与 transparent_output 的设置冲突')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it.each([{ transparent_output: true }, { background: 'transparent' }])('拒绝同时指定 JPEG 和透明背景：%o', async (args) => {
    const reply = await send('generate_image', { prompt: '测试', output_format: 'jpeg', ...args })
    expect(reply.error).toContain('JPEG 不支持透明背景')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it.each([
    { model: 'gpt-image-2.6-sunburst', output_format: 'svg', args: { transparent_output: true }, reason: '未映射 $params.background' },
    { model: 'gpt-image-2.6-sunburst', output_format: 'gif', args: { background: 'transparent' }, reason: '未映射 $params.background' },
    { model: 'gpt-image-2', output_format: 'svg', args: { background: 'transparent' }, reason: '不支持此格式' },
    { model: 'gpt-image-2', output_format: 'gif', args: { transparent_output: true }, reason: '不支持此格式' },
  ])('按最终格式校验未映射背景的 $model 请求：$output_format', async ({ model, output_format, args, reason }) => {
    state.settings = normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'custom', provider: 'custom-test', model, apiKey: 'test-key', transparentBackgroundMethod: 'local' })],
      activeProfileId: 'custom',
      customProviders: [{ id: 'custom-test', name: '测试', submit: { path: 'generate', body: { prompt: '$prompt', format: '$params.output_format' } } }],
    })
    const reply = await send('generate_image', { prompt: '测试', output_format, ...args })
    expect(reply.error).toContain(reason)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })
})

describe('可省略的模型参数', () => {
  it.each([
    ['complexity', 'gpt-image-2.6-example', 'low'],
    ['thinking_level', 'gemini-3.1-flash-image-example', 'minimal'],
  ] as const)('必填 %s 的 auto 在面板和 CLI 中不可选', async (key, model, fallback) => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model, apiKey: 'example' })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [{
      id: profile.provider, name: 'Example', submit: { path: 'example', body: { value: `$params.${key}` }, result: { b64JsonPaths: ['image'] } },
      capabilityRules: [{ params: { [key]: { required: true } } }],
    }] })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    onTestFinished(() => fetch.mockRestore())
    const controls = resolveImageSpec(state.settings, profile, state.params)
    const option = controls.controls[key].options!.find((item) => item.value === 'auto')
    expect(controls.error).toBeNull()
    expect(option?.disabledReason).toContain(key)
    const query = (await send('get_parameters', {})).result.data.profiles[0].models[0]
    expect(query.parameters[key].value).toBe(fallback)
    expect(query.parameters[key].options.find((item: { value: string }) => item.value === 'auto').enabled).toBe(false)
    const args = { [key]: 'auto' }
    expect((await send('update_settings', { params: args })).error).toContain(key)
    expect((await send('generate_image', { prompt: 'example', ...args })).error).toContain(key)
    expect(mocks.submitTask).not.toHaveBeenCalled()
    await send('generate_image', { prompt: 'example' })
    const prepared = mocks.submitTask.mock.calls[0][0].input.prepared
    await callImageApi({ settings: state.settings, params: prepared.params, prepared, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ value: fallback })
  })

  it.each([false, true])('固定 JPEG 模板以实际格式处理界面、CLI 和请求：显式禁用格式 %s', async (disabled) => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example' })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [{
      id: profile.provider, name: 'Example',
      submit: { path: 'example', body: { format: 'jpeg', quality: '$params.quality', count: '$params.n' }, result: { b64JsonPaths: ['image'] } },
      disabledParameterValues: { output_format: ['png', 'webp', 'gif', 'svg'] },
      capabilityRules: [...(disabled ? [{ params: { output_format: false } }] : []), { when: { output_format: 'jpeg' }, params: { quality: false } }],
    }] })
    state.params = { ...DEFAULT_PARAMS, n: 2, quality: 'high' }
    const controls = resolveImageSpec(state.settings, profile, state.params, { formatPolicy: 'draft' })
    expect(controls.error).toBeNull()
    expect(controls.params).toMatchObject({ output_format: 'jpeg', n: 2 })
    expect(controls.controls.quality.disabledReason).toBeTruthy()
    const model = (await send('get_parameters', {})).result.data.profiles[0].models[0]
    expect(model.unavailable_reason).toBeUndefined()
    expect(model.parameters.output_format).toMatchObject({ enabled: false, value: 'jpeg' })
    expect(model.parameters.quality.enabled).toBe(false)
    expect((await send('generate_image', { prompt: 'example', output_format: 'png' })).error).toBeTruthy()
    expect(mocks.submitTask).not.toHaveBeenCalled()
    await send('generate_image', { prompt: 'example' })
    const prepared = mocks.submitTask.mock.calls[0][0].input.prepared
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    onTestFinished(() => fetch.mockRestore())
    await callImageApi({ settings: state.settings, params: prepared.params, prepared, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ format: 'jpeg', count: 2 })
  })

  it('禁用格式与数量时使用一次默认位图请求，显式参数和矢量／动画重试会提示原因', async ({ onTestFinished }) => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example', codexCli: true })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [{
      id: profile.provider, name: 'Example', submit: { path: 'example', body: { n: '$params.n', format: '$params.output_format', prompt: '$prompt', frames: '$params.frame_count' }, result: { b64JsonPaths: ['image'] } },
      capabilityRules: [{ params: { output_format: false, n: false }, reason: '使用接口默认值' }],
    }] })
    state.params = { ...DEFAULT_PARAMS, n: 4, output_format: 'webp' }
    const controls = resolveImageSpec(state.settings, profile, state.params, { formatPolicy: 'draft' })
    expect(controls.error).toBeNull()
    expect(controls.params).toMatchObject({ n: 1, output_format: 'png' })
    expect(controls.output.canSplit).toBe(false)
    expect(controls.controls.frame_count.disabledReason).toBeTruthy()
    const result = (await send('get_parameters', {})).result.data.profiles[0].models[0]
    expect(result.unavailable_reason).toBeUndefined()
    expect(result.parameters.n).toMatchObject({ value: 1, max: 1, enabled: false })
    expect(result.parameters.output_format).toMatchObject({ value: 'png', enabled: false })
    for (const patch of [{ n: 1 }, { output_format: 'png' }]) {
      expect((await send('update_settings', { params: patch })).error).toContain('使用接口默认值')
      expect((await send('generate_image', { prompt: 'example', ...patch })).error).toContain('使用接口默认值')
    }
    for (const format of ['gif', 'svg'] as const) {
      expect(resolveImageSpec(state.settings, profile, { ...state.params, output_format: format }, { formatPolicy: 'retry' }).error).toBeTruthy()
    }
    expect(mocks.submitTask).not.toHaveBeenCalled()
    await send('generate_image', { prompt: 'example' })
    const prepared = mocks.submitTask.mock.calls[0][0].input.prepared
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    onTestFinished(() => fetch.mockRestore())
    await callImageApi({ settings: state.settings, params: prepared.params, prepared, prompt: 'example', inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledOnce()
    expect(Object.keys(JSON.parse(String(fetch.mock.calls[0][1]?.body)))).toEqual(['prompt'])
  })
})

describe('CLI 显式参数校验', () => {
  it.each([
    [{ frame_count: 5 }, '仅 GIF 输出可设置帧数'],
    [{ quality: 'max' }, '不支持此质量'],
    [{ output_compression: 50 }, '仅 JPEG 和 WebP 支持压缩率'],
    [{ watermark: false }, '不使用水印参数'],
  ] as const)('设置和生成均在写入前拒绝禁用项 %o', async (params, reason) => {
    const original = { ...state.params }
    const saved = await send('update_settings', { active_profile_id: 'gpt', params })
    expect(saved.error).toContain(reason)
    expect(state.settings.activeProfileId).toBe('seedream')
    state.settings = normalizeSettings({ ...state.settings, activeProfileId: 'gpt' })
    const generated = await send('generate_image', { prompt: '测试', ...params })
    expect(generated.error).toContain(reason)
    expect(state.params).toEqual(original)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('关闭 GIF 声明后查询和提交拒绝 GIF，SVG 仍可用', async () => {
    const fields = getImageModelFields(null)
    const original = fields.gif
    onTestFinished(() => { fields.gif = original })
    delete fields.gif
    state.settings = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ model: 'gpt-image-2.6-example', apiKey: 'example' })] })
    const model = (await send('get_parameters', { output_format: 'gif' })).result.data.profiles[0].models[0]
    expect(model.unavailable_reason).toBe('当前模型不支持 GIF 输出')
    expect((await send('generate_image', { prompt: 'example', output_format: 'gif' })).error).toBe(model.unavailable_reason)
    expect((await send('get_parameters', { output_format: 'svg' })).result.data.profiles[0].models[0].unavailable_reason).toBeUndefined()
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('固定 PNG 时，省略格式可用，手动传 PNG 在查询和生成中均被拒绝', async () => {
    state.settings = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: 'example', codexCli: true, apiKey: 'example' })] })
    const model = (await send('get_parameters', {})).result.data.profiles[0].models[0]
    expect(model.parameters.output_format).toMatchObject({ value: 'png', enabled: false })
    expect(model.unavailable_reason).toBeUndefined()
    const requested = (await send('get_parameters', { output_format: 'png' })).result.data.profiles[0].models[0]
    expect(requested.unavailable_reason).toContain('固定为 PNG')
    expect((await send('generate_image', { prompt: '测试', output_format: 'png' })).error).toBe(requested.unavailable_reason)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it.each(['google_search', 'image_search'] as const)('搜索规则仅覆盖本次请求，CLI 显式指定不支持的 %s 值时返回原因', async (key) => {
    state.settings = normalizeSettings({
      activeProfileId: 'example', profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gemini-example-image', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'example', body: { web: '$params.google_search', images: '$params.image_search' } },
        capabilityRules: [{ params: { [key]: { allowed: [true] } }, reason: '当前请求需要搜索' }],
      }],
    })
    const model = (await send('get_parameters', {})).result.data.profiles[0].models[0]
    expect(model.parameters[key]).toMatchObject({ value: true, options: [{ value: false, enabled: false }, { value: true, enabled: true }] })
    const requested = (await send('get_parameters', { [key]: false })).result.data.profiles[0].models[0]
    expect(requested.unavailable_reason).toContain('当前请求需要搜索')
    expect((await send('update_settings', { params: { [key]: false } })).error).toBe(requested.unavailable_reason)
    expect((await send('generate_image', { prompt: '示例', [key]: false })).error).toBe(requested.unavailable_reason)
    expect(mocks.submitTask).not.toHaveBeenCalled()
    await send('generate_image', { prompt: '示例' })
    expect(mocks.submitTask.mock.calls[0][0].input.prepared.params[key]).toBe(true)
    expect(state.params[key]).toBe(false)
  })

  it('更新混合 Agent 的其他参数时保留后续文生图使用的质量', async () => {
    state.appMode = 'agent'
    state.inputImages = [{ id: 'example' }]
    state.params.quality = 'high'
    state.settings = normalizeSettings({
      activeProfileId: 'example', agentApiConfigMode: 'hybrid', agentImageProfileId: 'example',
      profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example' })],
      customProviders: [{ id: 'custom-example', name: 'Example',
        submit: { path: 'image', body: { quality: '$params.quality', moderation: '$params.moderation', refs: '$inputImages.dataUrls' } },
        capabilityRules: [{ when: { mode: 'edit' }, params: { quality: { allowed: ['low'] } } }],
      }],
    })
    expect((await send('update_settings', { params: { moderation: 'low' } })).error).toBeUndefined()
    expect(state.params).toMatchObject({ quality: 'high', moderation: 'low' })
  })

  it('CLI 查询、设置和生成共用预设的质量禁用项', async () => {
    const submit = { path: 'example', body: { quality: '$params.quality' } }
    state.settings = normalizeSettings({
      activeProfileId: 'example', profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', disabledParameterValues: { quality: ['medium'] }, submit, modelOverrides: [{ models: ['gpt-image-*'], submit }] }],
    })
    const query = await send('get_parameters', {})
    const options = query.result.data.profiles[0].models[0].parameters.quality.options
    const blocked = options.find((option: { value: string }) => option.value === 'medium')
    expect(blocked).toMatchObject({ enabled: false, disabled_reason: '当前接口不支持 quality=medium' })
    expect((await send('generate_image', { prompt: '测试', quality: 'medium' })).error).toContain(blocked.disabled_reason)
    expect((await send('update_settings', { params: { quality: 'medium' } })).error).toContain(blocked.disabled_reason)
    expect(mocks.submitTask).not.toHaveBeenCalled()

    state.params.quality = 'medium'
    const inherited = (await send('get_parameters', {})).result.data.profiles[0].models[0]
    expect(inherited.unavailable_reason).toBeUndefined()
    expect(inherited.parameters.quality.value).toBe('auto')
    expect(state.params.quality).toBe('medium')
    await send('generate_image', { prompt: '测试' })
    expect(mocks.submitTask).toHaveBeenCalledOnce()
    expect(state.params.quality).toBe('auto')
  })

  it('按实际生成或编辑映射校验格式，查询和执行返回同一原因', async () => {
    const submit = { path: 'generate', body: { format: '$params.output_format' } }
    state.settings = normalizeSettings({
      activeProfileId: 'example',
      profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-flare', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', submit, editSubmit: { ...submit, path: 'edit', disabledParameterValues: { output_format: ['jpeg', 'webp', 'svg'] } } }],
    })
    state.inputImages = [{ id: 'example' }]
    const query = await send('get_parameters', { has_input_images: true })
    const formats = query.result.data.profiles[0].models[0].parameters.output_format.options
    expect(formats.find((option: { value: string }) => option.value === 'gif').enabled).toBe(true)
    const reason = formats.find((option: { value: string }) => option.value === 'svg').disabled_reason
    expect(reason).toBe('当前接口不支持 SVG 输出')
    const params = { output_format: 'svg' }
    expect((await send('generate_image', { prompt: '测试', reference_images: ['example'], ...params })).error).toContain(reason)
    expect((await send('update_settings', { params })).error).toContain(reason)
    expect(mocks.submitTask).not.toHaveBeenCalled()
    await send('generate_image', { prompt: '测试', ...params })
    expect(mocks.submitTask).toHaveBeenCalledOnce()
    expect(state.params.output_format).toBe('svg')
  })
})

describe('CLI 参数查询', () => {
  it('返回当前配置的可用选项、范围和默认值，不改变配置或参数', async () => {
    const original = structuredClone({ settings: state.settings, params: state.params })
    const reply = await send('get_parameters', {})
    expect(reply.error).toBeUndefined()
    const result = reply.result.data.profiles[0]
    expect(result.id).toBe('seedream')
    expect(result.models[0]).toMatchObject({
      model: 'doubao-seedream-5-5-261028', size_mode: 'seedream', reference_images: { max: 10 }, mask: { enabled: false },
      parameters: {
        resolution: { value: '2K', enabled: true, options: [{ value: '1K' }, { value: '1.5K' }, { value: '2K' }, { value: '4K', enabled: false, disabled_reason: '自动比例不支持 4K 分辨率' }] },
        quality: { visible: false, enabled: false }, n: { min: 1, max: 10 }, watermark: { value: false },
      },
    })
    expect({ settings: state.settings, params: state.params }).toEqual(original)
    expect(JSON.stringify(reply.result.data)).not.toContain('test-key')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('返回当前条件下的压缩率范围，并用数字列出不连续的出图数量', async () => {
    state.settings = normalizeSettings({
      activeProfileId: 'example',
      profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example' })],
      customProviders: [{
        id: 'custom-example', name: 'Example',
        submit: { path: 'image', body: { format: '$params.output_format', compression: '$params.output_compression', quality: '$params.quality', count: '$params.n' } },
        capabilityRules: [
          { params: { n: { allowed: [2, 4, 8] } } },
          { when: { quality: 'high' }, params: { output_compression: { min: 20, max: 65, required: true } } },
        ],
      }],
    })
    state.params = { ...DEFAULT_PARAMS, n: 2, output_format: 'webp', quality: 'high' }
    const query = await send('get_parameters', { quality: 'high' })
    const controls = query.result.data.profiles[0].models[0].parameters
    expect(controls.n).toMatchObject({ min: 2, max: 8, allowed_values: [2, 4, 8] })
    expect(controls.output_compression).toMatchObject({ min: 20, max: 65, nullable: false })
    expect((await send('generate_image', { prompt: 'example', output_compression: null })).error).toContain('需要参数 output_compression')
    expect(controls.output_compression).not.toHaveProperty('allowed_values')
    expect((await send('generate_image', { prompt: 'example', output_compression: 66 })).error).toContain('65')
    expect((await send('generate_image', { prompt: 'example', n: 3 })).error).toBeTruthy()
    const other = await send('get_parameters', { quality: 'low' })
    expect(other.result.data.profiles[0].models[0].parameters.output_compression).toMatchObject({ min: 0, max: 100 })
  })

  it('查询全部配置和模型，分别使用模型覆盖后的尺寸选项', async () => {
    state.settings = normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'custom', provider: 'custom-test', model: 'pixels-model, ratio-model', selectedModel: 'ratio-model' })],
      activeProfileId: 'custom',
      customProviders: [{ id: 'custom-test', name: '测试', imageSize: { mode: 'pixels' }, submit: { path: 'generate' }, modelOverrides: [
        { models: ['ratio-*'], imageSize: { mode: 'aspect-ratio', ratios: ['auto', '3:1'], resolutions: ['4K', '8K'] }, submit: { path: 'generate' } },
      ] }],
    })
    const reply = await send('get_parameters', { all: true })
    const models = reply.result.data.profiles[0].models
    expect(models.map((model: { model: string; size_mode: string }) => [model.model, model.size_mode])).toEqual([['pixels-model', 'pixels'], ['ratio-model', 'aspect-ratio']])
    expect(models[0].parameters.size.options).toContainEqual({ label: '1K 1:1', value: '1024x1024', enabled: true })
    expect(models[1].parameters.resolution.options.map((option: { value: string }) => option.value)).toEqual(['4K', '8K'])
    expect(models[1].parameters.aspect_ratio.options.map((option: { value: string }) => option.value)).toEqual(['auto', '3:1'])
    const current = await send('get_parameters', {})
    expect(current.result.data.profiles[0].models[0].model).toBe('ratio-model')
    const selected = await send('get_parameters', { profile_id: 'custom', model: 'pixels-model' })
    expect(selected.result.data.profiles[0].models[0].size_mode).toBe('pixels')
    expect(state.settings.profiles[0].selectedModel).toBe('ratio-model')
  })

  it('草稿数量按上限整理后，查询和显式参数都使用实际数量', async () => {
    state.settings = normalizeSettings({
      activeProfileId: 'example',
      profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example' })],
      customProviders: [{
        id: 'custom-example', name: 'Example',
        submit: { path: 'image', body: { quality: '$params.quality', count: '$params.n' } },
        capabilityRules: [{ params: { n: { max: 1 } } }, { when: { n: 1 }, params: { quality: false }, reason: '单张图片不支持设置质量' }],
      }],
    })
    state.params = { ...DEFAULT_PARAMS, n: 4 }
    const query = await send('get_parameters', {})
    const controls = query.result.data.profiles[0].models[0].parameters
    expect(controls.n.value).toBe(1)
    expect(controls.quality).toMatchObject({ enabled: false, disabled_reason: '单张图片不支持设置质量' })
    expect((await send('generate_image', { prompt: 'example', quality: 'high' })).error).toContain('单张图片不支持设置质量')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('查询和提交都按编辑模式、比例和档位限制数量', async () => {
    const submit = { path: 'example', body: { ratio: '$params.aspect_ratio', resolution: '$params.resolution', n: '$params.n', images: '$inputImages.dataUrls' } }
    state.settings = normalizeSettings({
      activeProfileId: 'example',
      profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'example-image', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', submit,
        imageSize: { mode: 'aspect-ratio', ratios: ['1:1', '16:9'], resolutions: ['1K', '2K'] },
        capabilityRules: [{ when: { mode: 'edit', aspect_ratio: '16:9', resolution: '2K' }, params: { n: { max: 1 } } }],
      }],
    })
    state.inputImages = [{ id: 'example' }]
    const dims = { aspect_ratio: '16:9', resolution: '2k' }
    const query = await send('get_parameters', { has_input_images: true, ...dims })
    expect(query.result.data.profiles[0].models[0].parameters.n.max).toBe(1)
    const invalid = await send('get_parameters', { input_image_count: 2, ...dims, n: 2 })
    const model = invalid.result.data.profiles[0].models[0]
    expect(model.unavailable_reason).toContain('1')
    expect(model.parameters.resolution.options).toContainEqual(expect.objectContaining({ value: '2K', enabled: true }))
    const generated = await send('get_parameters', dims)
    expect(generated.result.data.profiles[0].models[0].parameters.n.max).toBe(10)
    expect((await send('generate_image', { prompt: '测试', reference_images: ['example'], n: 2, ...dims })).error).toContain('最大值为 1')
    expect((await send('update_settings', { params: { n: 2, ...dims } })).error).toContain('最大值为 1')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('通过 size 发送比例时，查询、设置和提交使用同一条比例限制', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gemini-example-image', apiKey: 'example' })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [{
      id: profile.provider, name: 'Example', submit: { path: 'example', body: { ratio: '$params.size' } },
      capabilityRules: [{ params: { size: { allowed: ['16:9'] } } }],
    }] })
    const query = await send('get_parameters', { aspect_ratio: '16:9' })
    const ratio = query.result.data.profiles[0].models[0].parameters.aspect_ratio
    const option = ratio.options.find((item: { value: string }) => item.value === '1:1')
    expect(option.enabled).toBe(false)
    expect(option.disabled_reason).toContain('size=1:1')
    const params = { aspect_ratio: '1:1' }
    expect((await send('generate_image', { prompt: 'example', ...params })).error).toContain(option.disabled_reason)
    expect((await send('update_settings', { params })).error).toContain(option.disabled_reason)
    state.settings.customProviders[0].capabilityRules = [{ params: { size: false } }]
    const disabled = await send('get_parameters', {})
    expect(disabled.result.data.profiles[0].models[0].parameters.aspect_ratio.enabled).toBe(false)
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('查询和提交都拒绝显式指定的不兼容尺寸组合', async () => {
    const submit = { path: 'example', body: { size: '$params.size' } }
    state.settings = normalizeSettings({
      activeProfileId: 'example',
      profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'seedream-5-5', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', submit,
        capabilityRules: [
          { when: { resolution: '2K' }, params: { aspect_ratio: { allowed: ['1:1'] } } },
          { params: { aspect_ratio: { excluded: ['custom'] } } },
        ],
      }],
    })
    state.params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '1K' }
    for (const args of [{ resolution: '2k' }, { aspect_ratio: '16:9', resolution: '2k' }]) {
      const query = await send('get_parameters', args)
      const result = query.result.data.profiles[0].models[0]
      expect(result.parameters.resolution.value).toBe('2K')
      expect(result.unavailable_reason).toBeTruthy()
      expect((await send('generate_image', { prompt: '测试', ...args })).error).toBeTruthy()
    }
    const custom = { size: '1281x721' }
    const reason = (await send('get_parameters', custom)).result.data.profiles[0].models[0].unavailable_reason
    expect(reason).toContain('aspect_ratio=custom')
    expect((await send('generate_image', { prompt: '测试', ...custom })).error).toBe(reason)
    expect((await send('update_settings', { params: { size: '2k' } })).error).toBeTruthy()
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('按查询的输出格式显示参考图和数量限制', async () => {
    state.settings = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: 'fal', provider: 'fal', model: 'fal-ai/gpt-image-2.6-sunburst' })], activeProfileId: 'fal' })
    const generated = await send('get_parameters', { output_format: 'svg' })
    expect(generated.result.data.profiles[0].models[0].parameters.n.max).toBe(1)
    const edited = await send('get_parameters', { output_format: 'svg', has_input_images: true })
    const params = edited.result.data.profiles[0].models[0].parameters
    expect(params.output_format.value).toBe('svg')
    expect(params.n.max).toBe(1)
    expect(edited.result.data.profiles[0].models[0]).toMatchObject({ reference_images: { max: 0 }, mask: { enabled: false } })
    expect(params.output_format.options.find((option: { value: string }) => option.value === 'svg')).toMatchObject({ enabled: false, disabled_reason: 'fal.ai 的参考图编辑不支持 SVG' })
    expect(params.quality.options.find((option: { value: string }) => option.value === 'max').enabled).toBe(false)
    expect(state.params.output_format).toBe(DEFAULT_PARAMS.output_format)
  })

  it('按 GET 实际发送的字段查询和校验参考图、数量和像素尺寸', async () => {
    state.settings = normalizeSettings({
      activeProfileId: 'example', profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'example', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', capabilityRules: [{ params: { input_image_count: { max: 4 }, n: { max: 4 } } }],
        submit: { path: 'example', method: 'GET', query: { ref: '$inputImages.urls.0', size: 'default' }, body: { size: '$params.size', count: '$params.n', images: '$inputImages.dataUrls' } },
      }],
    })
    const query = await send('get_parameters', { input_image_count: 1 })
    expect(query.result.data.profiles[0].models[0]).toMatchObject({
      reference_images: { max: 1, url_required_positions: [1] }, parameters: { n: { max: 1 }, size: { enabled: false } },
    })
    vi.mocked(ensureImageCached).mockResolvedValueOnce('data:image/png;base64,YQ==')
    expect((await send('generate_image', { prompt: 'example', reference_images: ['example-local'] })).error).toContain('只接受链接参考图')
    expect((await send('generate_image', { prompt: 'example', reference_images: ['first', 'second'] })).error).toContain('最多支持 1 张')
    expect((await send('generate_image', { prompt: 'example', n: 2 })).error).toContain('最大值为 1')
    expect((await send('update_settings', { params: { size: '1024x1024' } })).error).toContain('未映射尺寸')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('GIF 只能用于文生图时，查询、带图提交和遮罩均按 GIF 判断', async () => {
    const submit = { path: 'example', body: { format: '$params.output_format' } }
    state.settings = normalizeSettings({
      activeProfileId: 'example', profiles: [createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example' })],
      customProviders: [{ id: 'custom-example', name: 'Example', submit, capabilityRules: [{ params: { input_image_count: { max: 4 } } }], editSubmit: {
        ...submit, disabledParameterValues: { output_format: ['gif'] }, files: [{ field: 'image', source: 'inputImages' }, { field: 'mask', source: 'mask' }],
      } }],
    })
    for (const edit of [false, true]) {
      const query = await send('get_parameters', { has_input_images: edit, output_format: 'gif' })
      const model = query.result.data.profiles[0].models[0]
      expect(model.parameters.output_format.value).toBe('gif')
      expect(model.reference_images.max).toBe(0)
      expect(model.mask.enabled).toBe(false)
      expect(model.unavailable_reason).toBe(edit ? '当前接口不支持 GIF 输出' : undefined)
    }
    const png = await send('get_parameters', { has_input_images: true, output_format: 'png' })
    expect(png.result.data.profiles[0].models[0]).toMatchObject({ reference_images: { max: 4 }, mask: { enabled: true } })
    const blocked = await send('generate_image', { prompt: '猫', output_format: 'gif', reference_images: ['example'] })
    expect(blocked.error).toContain('当前接口不支持 GIF 输出')
    expect(mocks.submitTask).not.toHaveBeenCalled()
  })

  it('查询其他配置不改变当前配置，预览 JPEG 时禁用透明背景', async () => {
    const reply = await send('get_parameters', { profile_id: 'gpt', output_format: 'jpeg' })
    const params = reply.result.data.profiles[0].models[0].parameters
    expect(params.output_compression).toMatchObject({ enabled: true, min: 0, max: 100, nullable: true })
    expect(params.transparent_output).toMatchObject({ enabled: false, disabled_reason: 'JPEG 不支持透明背景' })
    expect(state.settings.activeProfileId).toBe('seedream')
  })

  it.each([{ profile_id: 'missing' }, { model: 'missing' }, { all: true, profile_id: 'gpt' }, { output_format: 'invalid' }])('拒绝无效查询：%s', async (args) => {
    const reply = await send('get_parameters', args)
    expect(reply.error).toBeTruthy()
  })

  it('查询返回的 Gemini 搜索开关和思考等级可以通过 settings set 修改', async () => {
    state.settings = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: 'google', provider: 'google', model: 'gemini-3.1-flash-image-preview' })], activeProfileId: 'google' })
    const reply = await send('get_parameters', {})
    expect(reply.result.data.profiles[0].models[0].parameters.thinking_level).toMatchObject({ value: 'auto', enabled: true })
    const saved = await send('update_settings', { params: { google_search: true, image_search: true, thinking_level: 'high' } })
    expect(saved.error).toBeUndefined()
    expect(state.params).toMatchObject({ google_search: true, image_search: true, thinking_level: 'high' })
    const invalid = await send('update_settings', { params: { thinking_level: 'medium' } })
    expect(invalid.error).toContain('不支持此思考等级')
    expect(state.params.thinking_level).toBe('high')
    expect(reply.result.data.profiles[0].models[0].parameters.safety_tolerance).toMatchObject({ visible: false, enabled: false, value: null })
    expect((await send('update_settings', { params: { safety_tolerance: '6' } })).error).toContain('安全容忍度')
  })

  it('查询、设置和生成支持 fal.ai Nano Banana 的 safety_tolerance 并校验取值', async () => {
    state.settings = normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'fal', provider: 'fal', apiKey: 'fal-key', model: 'google/nano-banana-3' })],
      activeProfileId: 'fal',
    })
    state.params = { ...DEFAULT_PARAMS, safety_tolerance: undefined }
    const query = await send('get_parameters', {})
    expect(query.result.data.profiles[0].models[0].parameters.safety_tolerance).toMatchObject({
      type: 'enum',
      value: '4',
      visible: true,
      enabled: true,
      hint: '1 最严格，6 最宽松，默认为 4',
    })
    expect(query.result.data.profiles[0].models[0].parameters.safety_tolerance.options.map((o: { value: string }) => o.value)).toEqual(['1', '2', '3', '4', '5', '6'])

    const saved = await send('update_settings', { params: { safety_tolerance: 6 } })
    expect(saved.error).toBeUndefined()
    expect(state.params.safety_tolerance).toBe('6')
    expect((await send('update_settings', { params: { safety_tolerance: '5' } })).error).toBeUndefined()
    expect(state.params.safety_tolerance).toBe('5')
    expect((await send('update_settings', { params: { safety_tolerance: 'auto' } })).error).toContain('safety_tolerance 只能是 1、2、3、4、5、6')
    expect((await send('update_settings', { params: { safety_tolerance: 7 } })).error).toContain('safety_tolerance 只能是 1、2、3、4、5、6')
    expect((await send('update_settings', { params: { safety_tolerance: 6.5 } })).error).toContain('safety_tolerance 只能是 1、2、3、4、5、6')

    mocks.submitTask.mockResolvedValueOnce(['task-fal'])
    state.tasks = [{
      id: 'task-fal', status: 'done', createdAt: 1, finishedAt: 2, elapsed: 1, error: null, prompt: '测试',
      params: { ...DEFAULT_PARAMS, safety_tolerance: '2' }, inputImageIds: [], outputImages: ['img-1'],
    }]
    mocks.invoke.mockImplementation(async (cmd, args) => cmd === 'image_paths' ? args.ids.map((id: string) => `D:/${id}.png`) : undefined)
    const generated = await send('generate_image', { prompt: '测试', safety_tolerance: 2 })
    expect(generated.error).toBeUndefined()
    expect(mocks.submitTask.mock.lastCall?.[0].input.prepared.params.safety_tolerance).toBe('2')
  })
})

describe('CLI 任务结果', () => {
  beforeEach(() => {
    state.tasks = [{
      id: 'task-1', status: 'done', createdAt: 1, finishedAt: 2, elapsed: 1, error: null, prompt: '测试', params: { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '2K' },
      inputImageIds: [], outputImages: ['image-1', 'image-2'], outputErrors: [{ requestIndex: 1, error: '生成失败' }],
      actualParams: { size: '9999x9999', aspect_ratio: '16:9', resolution: '4K' },
    }]
    mocks.invoke.mockImplementation(async (cmd, args) => cmd === 'image_paths' ? args.ids.map((id: string) => `D:/${id}.png`) : undefined)
    mocks.dimensions.mockImplementation(async (id) => id === 'image-1' ? { width: 1024, height: 1024 } : undefined)
  })

  it('历史逐项返回真实尺寸、未知尺寸和失败结果，保留请求参数', async () => {
    const reply = await send('list_history', {})
    expect(reply.error).toBeUndefined()
    expect(reply.result.data.tasks[0].params.resolution).toBe('2K')
    expect(reply.result.data.tasks[0].outputs).toEqual([
      { index: 1, image_id: 'image-1', width: 1024, height: 1024, aspect_ratio: '1:1', resolution: '1K' },
      { index: 2, error: '生成失败' },
      { index: 3, image_id: 'image-2', width: null, height: null, aspect_ratio: null, resolution: null },
    ])
  })

  it('按历史任务的模型识别 Seedream 4K 成图', async () => {
    state.tasks[0].apiProvider = 'fal'
    state.tasks[0].apiModel = 'bytedance/seedream/v5.5/text-to-image'
    mocks.dimensions.mockResolvedValueOnce({ width: 3840, height: 2160 })
    const reply = await send('list_history', {})
    expect(reply.result.data.tasks[0].outputs[0]).toMatchObject({ aspect_ratio: '16:9', resolution: '4K' })
  })

  it('历史区分待恢复任务和最终失败', async () => {
    const pending = { ...state.tasks[0], status: 'error' as const, outputImages: [], outputErrors: undefined, apiProvider: 'custom-example', customTaskId: 'example-id', customRecoverable: true }
    state.tasks = [pending, { ...pending, id: 'example-failed', customRecoverable: false }]
    const reply = await send('list_history', {})
    expect(reply.result.data.tasks.map((t: { status: string }) => t.status)).toEqual(['recovering', 'error'])
  })

  it('generate 的 JSON 也包含逐张真实尺寸', async () => {
    mocks.submitTask.mockResolvedValue(['task-1'])
    const reply = await send('generate_image', { prompt: '测试' })
    expect(reply.result.data.tasks[0].outputs[0]).toMatchObject({ index: 1, width: 1024, height: 1024, resolution: '1K' })
  })

  it.each([1, 2])('删除第 %s 项复用界面的结果删除入口', async (index) => {
    const reply = await send('delete_task_result', { task_id: 'task-1', index })
    expect(reply.error).toBeUndefined()
    expect(mocks.removeTaskOutput).toHaveBeenCalledWith('task-1', index === 1
      ? { requestIndex: 0, outputImageIndex: 0, imageId: 'image-1', error: '' }
      : { requestIndex: 1, outputImageIndex: -1, imageId: '', error: '生成失败' })
    expect(reply.result.data).toEqual({ task_id: 'task-1', deleted_index: index })
  })

  it.each([0, 1.5, 99])('拒绝无效结果序号 %s', async (index) => {
    const reply = await send('delete_task_result', { task_id: 'task-1', index })
    expect(reply.error).toBeTruthy()
    expect(mocks.removeTaskOutput).not.toHaveBeenCalled()
  })

  it('不删除最后一个结果或未完成任务', async () => {
    state.tasks[0].outputImages = ['image-1']
    state.tasks[0].outputErrors = []
    expect((await send('delete_task_result', { task_id: 'task-1', index: 1 })).error).toContain('最后一项')
    state.tasks[0].status = 'running'
    expect((await send('delete_task_result', { task_id: 'task-1', index: 1 })).error).toContain('已完成')
    expect(mocks.removeTaskOutput).not.toHaveBeenCalled()
  })

  it('持久化失败时向 CLI 返回错误', async () => {
    mocks.removeTaskOutput.mockResolvedValue(false)
    expect((await send('delete_task_result', { task_id: 'task-1', index: 1 })).error).toContain('删除失败')
  })
})

describe('CLI 参考图数量校验', () => {
  it.each([
    ['openai', 'gpt-image-2', 16],
    ['google', 'gemini-3-pro-image', 14],
    ['fal', 'xai/grok-imagine-image', 3],
    ['fal', 'xai/grok-imagine-image/v2.0', 5],
    ['bytedance', 'doubao-seedream-5-5-261028', 10],
  ])('%s / %s 超限时向 CLI 返回具体错误', async (provider, model, limit) => {
    const profile = createDefaultOpenAIProfile({ id: 'test', provider, model, apiKey: 'test-key' })
    state.settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    const reply = await send('generate_image', { prompt: '测试', reference_images: Array(limit + 1).fill('missing-image-id') })
    expect(reply.error).toContain(`最多支持 ${limit} 张参考图`)
    expect(mocks.submitTask).not.toHaveBeenCalled()
    expect(mocks.invoke.mock.calls.some(([cmd]) => cmd === 'cli_progress')).toBe(false)
  })
})

describe('CLI API 配置与服务商管理', () => {
  it('通过设置接口读写首页模型列表的全局偏好', async () => {
    const saved = await send('update_settings', { settings: { showAllProfilesInModelList: true } })
    expect(saved.result.data.settings.showAllProfilesInModelList).toBe(true)
    expect((await send('get_settings', {})).result.data.settings.showAllProfilesInModelList).toBe(true)
  })

  it('save_api_profile 支持修改 showInModelList 并拒绝不可写字段', async () => {
    const enabled = await send('save_api_profile', { id: 'gpt', profile: { showInModelList: true } })
    expect(enabled.error).toBeUndefined()
    expect(enabled.result.data.showInModelList).toBe(true)
    expect(state.settings.profiles.find((p) => p.id === 'gpt')?.showInModelList).toBe(true)

    const disabled = await send('save_api_profile', { id: 'gpt', profile: { showInModelList: false } })
    expect(disabled.error).toBeUndefined()
    expect(state.settings.profiles.find((p) => p.id === 'gpt')?.showInModelList).toBeUndefined()

    for (const field of ['id', 'isDefault', 'description', 'providerDrafts']) {
      const rejected = await send('save_api_profile', { id: 'gpt', profile: { [field]: 'x' } })
      expect(rejected.error).toContain(field)
    }
  })

  it('save_api_profile 拒绝不支持的 model、selectedModel、imageGenerationModel 和 svgModel，并校验切换 provider/apiMode 与放行自定义服务商模型', async () => {
    expect((await send('save_api_profile', { id: 'gpt', profile: { model: 'dall-e-3' } })).error).toContain('dall-e-3')
    expect((await send('save_api_profile', { id: 'gpt', profile: { model: 123 } })).error).toContain('字符串')
    expect((await send('save_api_profile', { id: 'gpt', profile: { imageGenerationModel: 'veo-2.0-generate-001' } })).error).toContain('veo-2.0-generate-001')
    expect((await send('save_api_profile', { id: 'gpt', profile: { svgModel: 'gpt-image-2' } })).error).toContain('gpt-image-2')

    // 历史配置已包含不支持模型时，尝试通过 selectedModel 选中或仅切换 apiMode 也会被校验拒绝
    state.settings.profiles[0].model = 'gpt-image-2, dall-e-3'
    expect((await send('save_api_profile', { id: 'gpt', profile: { selectedModel: 'dall-e-3' } })).error).toContain('dall-e-3')
    expect((await send('save_api_profile', { id: 'gpt', profile: { apiMode: 'responses' } })).error).toContain('dall-e-3')

    // 仅切换 apiMode 为 responses 时，校验已有不支持的 imageGenerationModel
    state.settings.profiles[0].model = 'gpt-6.2-sol'
    state.settings.profiles[0].imageGenerationModel = 'veo-2.0-generate-001'
    expect((await send('save_api_profile', { id: 'gpt', profile: { apiMode: 'responses' } })).error).toContain('veo-2.0-generate-001')

    // 自定义服务商独立模型 ID 放行
    state.settings = normalizeSettings({
      ...state.settings,
      customProviders: [{ id: 'custom-foo', name: 'Custom Foo', submit: { path: 'generate' } }],
    })
    const savedCustom = await send('save_api_profile', { profile: { name: '自定义', provider: 'custom-foo', baseUrl: 'https://foo.example.com', apiKey: 'k', model: 'my-custom-v1' } })
    expect(savedCustom.error).toBeUndefined()
    expect(savedCustom.result.data.model).toBe('my-custom-v1')

    // 原 OpenAI 配置残留的 svgModel 不应阻塞切换到 Google / 字节跳动 / xAI 等原生图像服务商
    state.settings = normalizeSettings({
      activeProfileId: 'with-svg',
      profiles: [createDefaultOpenAIProfile({ id: 'with-svg', provider: 'openai', apiKey: 'k', model: 'gpt-image-2.6-sunburst', svgModel: 'gpt-6.2-sol' })],
    })
    const switchedToGoogle = await send('save_api_profile', { id: 'with-svg', profile: { provider: 'google', model: 'gemini-nano-banana-3' } })
    expect(switchedToGoogle.error).toBeUndefined()
    expect(switchedToGoogle.result.data.provider).toBe('google')

    // 原生图像服务商原样回写携带的 imageGenerationModel / svgModel 字段时不被误拦
    const roundTripGoogle = await send('save_api_profile', {
      id: 'with-svg',
      profile: {
        provider: 'google',
        model: 'gemini-nano-banana-3',
        imageGenerationModel: 'gpt-image-2.6-sunburst',
        svgModel: 'gpt-6.2-sol',
      },
    })
    expect(roundTripGoogle.error).toBeUndefined()

    // 纯生图配置（openai images）在 save_api_profile 中直接拦截 Gemini 文本模型，与生图入口一致
    expect((await send('save_api_profile', {
      id: 'with-svg',
      profile: { provider: 'openai', apiMode: 'images', model: 'gemini-3-pro' },
    })).error).toContain('不支持直接生成图像')

    // fal 支持 svgModel，拒绝不支持的 svgModel；xai / bytedance 忽略切换前残留的 svgModel
    const falBadSvg = await send('save_api_profile', {
      profile: { name: 'fal', provider: 'fal', apiKey: 'fal-key', model: 'openai/gpt-image-2.6/sunburst', svgModel: 'gpt-image-2' },
    })
    expect(falBadSvg.error).toContain('svgModel')
    expect(falBadSvg.error).toContain('gpt-image-2')

    for (const [provider, model] of [['xai', 'grok-imagine-image-2.0'], ['bytedance', 'doubao-seedream-5-5-261028']] as const) {
      const switched = await send('save_api_profile', { id: 'with-svg', profile: { provider, model } })
      expect(switched.error).toBeUndefined()
    }

    // 切回 openai 时校验已有不合法的 svgModel；从 responses 切回 images 时不误拦残留的 imageGenerationModel
    state.settings = normalizeSettings({
      activeProfileId: 'stale-svg',
      profiles: [createDefaultOpenAIProfile({ id: 'stale-svg', provider: 'google', apiKey: 'k', model: 'gemini-nano-banana-3', svgModel: 'gpt-image-2' })],
    })
    expect((await send('save_api_profile', {
      id: 'stale-svg',
      profile: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
    })).error).toContain('svgModel')

    state.settings = normalizeSettings({
      activeProfileId: 'resp-to-img',
      profiles: [createDefaultOpenAIProfile({ id: 'resp-to-img', provider: 'openai', apiMode: 'responses', apiKey: 'k', model: 'gpt-image-2.6-sunburst', imageGenerationModel: 'veo-2.0-generate-001' })],
    })
    expect((await send('save_api_profile', {
      id: 'resp-to-img',
      profile: { apiMode: 'images' },
    })).error).toBeUndefined()
  })

  it('save_api_profile 新建 Responses 配置默认开启 streamImages，显式传入和更新已有配置仍尊重原值', async () => {
    for (const provider of ['openai', 'new-api'] as const) {
      const created = await send('save_api_profile', {
        profile: { name: `${provider}-resp`, provider, baseUrl: 'https://api.example.com/v1', apiKey: 'k', apiMode: 'responses' },
      })
      expect(created.error).toBeUndefined()
      expect(created.result.data).toMatchObject({ provider, apiMode: 'responses', streamImages: true })

      const explicitOff = await send('save_api_profile', {
        profile: { name: `${provider}-resp-off`, provider, baseUrl: 'https://api.example.com/v1', apiKey: 'k', apiMode: 'responses', streamImages: false },
      })
      expect(explicitOff.error).toBeUndefined()
      expect(explicitOff.result.data).toMatchObject({ provider, apiMode: 'responses', streamImages: false })
    }

    const imagesProfile = await send('save_api_profile', {
      profile: { name: 'img-default', baseUrl: 'https://api.example.com/v1', apiKey: 'k' },
    })
    expect(imagesProfile.result.data).toMatchObject({ apiMode: 'images', streamImages: false })

    // 更新已有配置切换 apiMode 且未传 streamImages 时保留已有开关值
    const updated = await send('save_api_profile', {
      id: imagesProfile.result.data.id,
      profile: { apiMode: 'responses', model: 'gpt-6.2-sol' },
    })
    expect(updated.error).toBeUndefined()
    expect(updated.result.data).toMatchObject({ apiMode: 'responses', streamImages: false })
  })

  it('get_parameters 在自定义供应商仅配置 excluded 时返回离散 allowed_values', async () => {
    state.settings = normalizeSettings({
      activeProfileId: 'excl',
      profiles: [createDefaultOpenAIProfile({ id: 'excl', provider: 'custom-excl', apiKey: 'k', model: 'example-model' })],
      customProviders: [{
        id: 'custom-excl',
        name: 'Excluded',
        submit: { path: 'generate', body: { n: '$params.n' } },
        capabilityRules: [{ params: { n: { min: 1, max: 5, excluded: [3] } } }],
      }],
    })
    const reply = await send('get_parameters', {})
    expect(reply.error).toBeUndefined()
    expect(reply.result.data.profiles[0].models[0].parameters.n).toMatchObject({
      min: 1,
      max: 5,
      allowed_values: [1, 2, 4, 5],
    })
  })

  it('generate_image 与 get_parameters 拦截或标出不支持的模型、new-api Gemini 文本模型与 SVG 编写模型', async () => {
    state.settings = normalizeSettings({
      activeProfileId: 'bad',
      profiles: [createDefaultOpenAIProfile({ id: 'bad', provider: 'openai', apiKey: 'test-key', model: 'dall-e-3' })],
    })
    const generated = await send('generate_image', { prompt: '测试' })
    expect(generated.error).toContain('DALL·E')
    expect(mocks.submitTask).not.toHaveBeenCalled()

    const paramsReply = await send('get_parameters', {})
    expect(paramsReply.result.data.profiles[0].models[0].unavailable_reason).toContain('DALL·E')

    // new-api Responses 模式下选中 Gemini 文本模型时在生图与参数查询中均应标出不支持直接生图
    state.settings = normalizeSettings({
      activeProfileId: 'newapi-gemini-text',
      profiles: [createDefaultOpenAIProfile({ id: 'newapi-gemini-text', provider: 'new-api', apiMode: 'responses', baseUrl: 'https://newapi.example.com', apiKey: 'test-key', model: 'gemini-3-pro' })],
    })
    expect((await send('generate_image', { prompt: '测试' })).error).toContain('不支持直接生成图像')
    expect((await send('get_parameters', {})).result.data.profiles[0].models[0].unavailable_reason).toContain('不支持直接生成图像')

    // 输出 SVG 且 svgModel 不受支持时拦截
    state.settings = normalizeSettings({
      activeProfileId: 'svg-bad',
      profiles: [createDefaultOpenAIProfile({ id: 'svg-bad', provider: 'openai', apiMode: 'images', apiKey: 'test-key', model: 'gpt-image-2.6-sunburst', svgModel: 'gpt-image-2' })],
    })
    expect((await send('generate_image', { prompt: '测试', output_format: 'svg' })).error).toContain('不支持作为文本模型使用')
    expect((await send('get_parameters', { output_format: 'svg' })).result.data.profiles[0].models[0].unavailable_reason).toContain('不支持作为文本模型使用')
    expect((await send('get_parameters', { output_format: 'png' })).result.data.profiles[0].models[0].unavailable_reason).toBeUndefined()

    // 显式覆盖 imageSize 的自定义服务商即使使用旧模型 ID 也可通过 generate_image 校验
    state.settings = normalizeSettings({
      activeProfileId: 'custom-sized',
      customProviders: [{ id: 'custom-sized', name: 'Sized', imageSize: { mode: 'pixels' }, submit: { path: 'generate', body: { prompt: '$prompt' } } }],
      profiles: [createDefaultOpenAIProfile({ id: 'custom-sized', provider: 'custom-sized', apiKey: 'test-key', model: 'gpt-image-1' })],
    })
    mocks.submitTask.mockClear()
    await send('generate_image', { prompt: '测试' })
    expect(mocks.submitTask).toHaveBeenCalledOnce()
  })

  it('delete_api_profile 清理复用状态并记录同步删除墓碑', async () => {
    state.reusedTaskApiProfileId = 'seedream'
    const reply = await send('delete_api_profile', { id: 'seedream' })
    expect(reply.error).toBeUndefined()
    expect(state.reusedTaskApiProfileId).toBeNull()
    expect(state.settings.profiles.map((p) => p.id)).toEqual(['gpt'])
    expect(state.settings.activeProfileId).toBe('gpt')
    expect(mocks.recordSyncDeletion).toHaveBeenCalledWith('profiles', ['seedream'])
  })

  it('delete_custom_provider 切回 OpenAI 兼容接口并记录同步删除墓碑', async () => {
    state.settings = normalizeSettings({
      activeProfileId: 'custom',
      profiles: [createDefaultOpenAIProfile({ id: 'custom', provider: 'custom-example', model: 'example-image', apiKey: 'test-key' })],
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'generate' } }],
    })
    const reply = await send('delete_custom_provider', { id: 'custom-example' })
    expect(reply.error).toBeUndefined()
    expect(state.settings.customProviders).toEqual([])
    expect(state.settings.profiles[0].provider).toBe('openai')
    expect(mocks.recordSyncDeletion).toHaveBeenCalledWith('customProviders', ['custom-example'])
  })
})
