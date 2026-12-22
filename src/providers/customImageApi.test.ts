import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { getImageEditSupport, normalizeParamsForSettings, resolveImageSpec } from '../domain/image'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { PROMPT_REWRITE_GUARD_PREFIX } from './imagePipeline'
import { DEFAULT_IMAGES_MODEL } from './profileConfig'
import { callImageApi } from './registry'

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

describe('callImageApi (custom providers)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it.each(['POST', 'GET'] as const)('uses the same-origin API proxy path for sync custom providers using %s', async (method) => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: '',
        apiKey: 'test-key',
        apiProxy: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          template: 'http-image',
          submit: {
            path: 'custom/images',
            method,
            query: method === 'GET' ? { prompt: '$prompt' } : undefined,
            contentType: 'json',
            body: { model: '$profile.model', prompt: '$prompt', background: '$params.background' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom-sync',
          provider: 'custom-sync',
          baseUrl: '',
          apiKey: 'test-key',
          model: 'model',
          apiProxy: true,
        }],
        activeProfileId: 'profile-custom-sync',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledWith(
      method === 'GET' ? '/api-proxy/custom/images?prompt=prompt' : '/api-proxy/custom/images',
      expect.objectContaining({ method }),
    )
    const body = fetchMock.mock.calls[0][1]?.body
    if (method === 'GET') expect(body).toBeUndefined()
    else expect(JSON.parse(String(body)).background).toBe('transparent')
  })

  it.each([
    ['普通模型', undefined, 4],
    ['单图模型', 1, 1],
  ] as const)('自定义服务商的数量上限同时约束控件和单次请求：%s', async (model, override, max) => {
    const submit = { path: 'generate', body: { n: '$params.n' }, result: { b64JsonPaths: ['image'] } }
    const settings = normalizeSettings({
      activeProfileId: 'test',
      profiles: [{ id: 'test', provider: 'custom-test', model, codexCli: true, baseUrl: 'https://example.com/v1', apiKey: 'test' }],
      customProviders: [{
        id: 'custom-test', name: '测试', submit, capabilityRules: [{ params: { n: { max: 4 } } }],
        modelOverrides: [{ models: [model], submit, capabilityRules: override === undefined ? undefined : [{ params: { n: { max: override } } }] }],
      }],
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const params = { ...DEFAULT_PARAMS, n: 5 }
    expect(resolveImageSpec(settings, getActiveApiProfile(settings), params).controls.n.max).toBe(max)
    expect(normalizeParamsForSettings(params, settings).n).toBe(max)
    await callImageApi({ settings, prompt: '猫', params, inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ n: max })
  })

  it('splits Codex CLI sync custom provider output count into concurrent n=1 requests', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      data: [{ b64_json: `aW1hZ2Ut${fetchMock.mock.calls.length}` }],
    }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: {
            path: 'images/generations',
            body: {
              model: '$profile.model',
              prompt: '$prompt',
              size: '$params.size',
              quality: '$params.quality',
              n: '$params.n',
            },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-sync-profile',
          provider: 'custom-sync',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          codexCli: true,
        }],
        activeProfileId: 'custom-sync-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high', n: 3 },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(String((init as RequestInit).body))
      expect(body).toMatchObject({
        prompt: `${PROMPT_REWRITE_GUARD_PREFIX}\nGenerate at 1024x768 resolution. prompt`,
        n: 1,
      })
      expect(body).not.toHaveProperty('size')
      expect(body).not.toHaveProperty('quality')
    }
    expect(result.images).toHaveLength(3)
    expect(result.actualParams).toMatchObject({ n: 3 })
  })

  it('keeps custom prompts unchanged when Codex CLI prompt transforms are disabled', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        allowPromptRewrite: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: {
            path: 'images/generations',
            body: { prompt: '$prompt', size: '$params.size', quality: '$params.quality' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-sync',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high' },
      inputImageDataUrls: [],
      agent: true,
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body).toEqual({ prompt: 'prompt' })
  })

  it('keeps successful Codex CLI sync custom results when one request fails', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const callIndex = fetchMock.mock.calls.length
      if (callIndex === 2) throw new TypeError('Failed to fetch')
      return jsonResponse({ data: [{ b64_json: `aW1hZ2Ut${callIndex}` }] })
    })

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: {
            path: 'images/generations',
            body: { n: '$params.n' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-sync',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, n: 3 },
      inputImageDataUrls: [],
    })

    expect(result.images).toHaveLength(2)
    expect(result.failedRequests).toEqual([{ requestIndex: 1, error: 'Failed to fetch' }])
    expect(result.actualParams).toMatchObject({ n: 2 })
  })

  it('splits a sync edit mapping when the same custom provider has async generation', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        codexCli: true,
        customProviders: [{
          id: 'custom-mixed',
          name: 'Custom Mixed',
          submit: {
            path: 'images/generations',
            body: { n: '$params.n' },
            taskIdPath: 'task_id',
          },
          editSubmit: {
            path: 'images/edits',
            body: { prompt: '$prompt', size: '$params.size', quality: '$params.quality', n: '$params.n', background: '$params.background' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
          poll: {
            path: 'images/tasks/{task_id}',
            statusPath: 'status',
            successValues: ['completed'],
            failureValues: ['failed'],
            result: { b64JsonPaths: ['result.data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-mixed',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high', n: 3 },
      nativeTransparentBackground: true,
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
    })

    const submitCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('https://api.example.com/'))
    expect(submitCalls).toHaveLength(3)
    for (const [url, init] of submitCalls) {
      expect(url).toBe('https://api.example.com/v1/images/edits')
      const body = (init as RequestInit).body as FormData
      expect(body.get('prompt')).toBe(`${PROMPT_REWRITE_GUARD_PREFIX}\nGenerate at 1024x768 resolution. prompt`)
      expect(body.get('size')).toBeNull()
      expect(body.get('quality')).toBeNull()
      expect(body.get('n')).toBe('1')
      expect(body.get('background')).toBe('transparent')
    }
  })

  it('submits raw base64 reference images for custom providers via $inputImages.base64', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-raw-base64',
          name: 'Custom Raw Base64',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.base64' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-raw-base64-profile',
          provider: 'custom-raw-base64',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-raw-base64-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2Ux', 'data:image/jpeg;base64,aW1hZ2Uy'],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image).toEqual(['aW1hZ2Ux', 'aW1hZ2Uy'])
  })

  it('submits reference image URLs for custom providers via $inputImages.urls', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-links',
          name: 'Custom Links',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.urls' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-links-profile',
          provider: 'custom-links',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-links-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,aW1hZ2Uy'],
      inputImageUrls: ['https://cdn.example.com/a.png?e=1&token=x', 'https://oss.example.com/b.png'],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image).toEqual([
      'https://cdn.example.com/a.png?e=1&token=x',
      'https://oss.example.com/b.png',
    ])
  })

  it('omits the image field when there are no reference images', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-links',
          name: 'Custom Links',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.urls' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-links-profile',
          provider: 'custom-links',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-links-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image).toBeUndefined()
  })

  it.each(['POST', 'GET'] as const)('rejects local references when %s only sends image URLs', async (method) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: 'aW1hZ2U=' }] }))

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-links',
          name: 'Custom Links',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.urls' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
          editSubmit: method === 'GET' ? {
            path: 'images/edits', method, query: { image: '$inputImages.urls' }, body: { image: '$inputImages.dataUrls' },
          } : undefined,
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-links-profile',
          provider: 'custom-links',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-links-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,aW1hZ2Uy'],
      inputImageUrls: ['https://cdn.example.com/a.png', null],
    })).rejects.toThrow('有 1 张参考图不是通过链接添加的')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['POST', 'GET'] as const)('treats image URLs as optional when %s also sends base64 images', async (method) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }))

    const fields = { model: '$profile.model', prompt: '$prompt', image: '$inputImages.base64', image_urls: '$inputImages.urls' }
    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-mixed',
          name: 'Custom Mixed',
          submit: {
            path: 'images/generations',
            method,
            ...(method === 'GET' ? { query: fields } : { body: fields }),
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-mixed-profile',
          provider: 'custom-mixed',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-mixed-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2Ux', 'data:image/png;base64,aW1hZ2Uy'],
      inputImageUrls: ['https://cdn.example.com/a.png', null],
    })

    const [url, init] = fetchMock.mock.calls[0]
    if (method === 'GET') {
      const query = new URL(String(url)).searchParams
      expect(init?.body).toBeUndefined()
      expect(query.get('image')).toBe('aW1hZ2Ux,aW1hZ2Uy')
      expect(query.get('image_urls')).toBe('https://cdn.example.com/a.png')
      return
    }
    const body = JSON.parse(String(init?.body))
    expect(body.image).toEqual(['aW1hZ2Ux', 'aW1hZ2Uy'])
    expect(body.image_urls).toEqual(['https://cdn.example.com/a.png'])
  })

  it.each([['example-standard', 4], ['example-single', 1]] as const)(
    '%s 的旧任务按当前上限提交一次', async (model, max) => {
      const submit = { path: 'example/jobs', body: { model: '$profile.model', n: '$params.n' }, taskIdPath: 'data.0.task_id' }
      const settings = normalizeSettings({
        customProviders: [{ id: 'custom-example', name: 'Example', submit, capabilityRules: [{ params: { n: { max: 4 } } }], modelOverrides: [
          { models: ['*-single'], capabilityRules: [{ params: { n: { max: 1 } } }], submit },
        ], poll: { path: 'example/jobs/{task_id}', statusPath: 'state' } }], activeProfileId: 'test',
        profiles: [{ id: 'test', provider: 'custom-example', model, apiKey: 'test', baseUrl: 'https://example.com/v1' }],
      })
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{ task_id: 'task-1' }],
      })))
      const controller = new AbortController()
      const enqueued = vi.fn(() => controller.abort())
      await expect(callImageApi({
        settings, prompt: '猫', params: { ...DEFAULT_PARAMS, n: 8 }, inputImageDataUrls: [],
        signal: controller.signal, onCustomTaskEnqueued: enqueued,
      })).rejects.toThrow()
      expect(enqueued).toHaveBeenCalledExactlyOnceWith({ taskId: 'task-1' })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ model, n: max })
    },
  )

  it('旧版同步配置的显式数量上限优先于 Codex CLI 拆分', async () => {
    const settings = normalizeSettings({
      activeProfileId: 'limit',
      profiles: [{ id: 'limit', provider: 'custom-old', model: 'gpt-image-2', codexCli: true, apiKey: 'test', baseUrl: 'https://example.com' }],
      customProviders: [{ id: 'custom-old', name: '旧配置', template: 'openai-compatible', capabilityRules: [{ params: { n: { max: 2 } } }] }],
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] })))
    await callImageApi({ settings, prompt: '猫', params: { ...DEFAULT_PARAMS, n: 4 }, inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).n).toBe(2)
  })

  it('keeps Codex CLI async custom provider output count in one submitted task', async () => {
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ task_id: 'task-1' }))
      .mockResolvedValueOnce(jsonResponse({
        status: 'completed',
        result: {
          data: [
            { b64_json: 'aW1hZ2UtMQ==' },
            { b64_json: 'aW1hZ2UtMg==' },
            { b64_json: 'aW1hZ2UtMw==' },
          ],
        },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          submit: {
            path: 'images/generations',
            body: { prompt: '$prompt', size: '$params.size', quality: '$params.quality', n: '$params.n' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            statusPath: 'status',
            successValues: ['completed'],
            failureValues: ['failed'],
            result: { b64JsonPaths: ['result.data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-async',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high', n: 3 },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const submitBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(submitBody).toMatchObject({
      prompt: `${PROMPT_REWRITE_GUARD_PREFIX}\nGenerate at 1024x768 resolution. prompt`,
      n: 3,
    })
    expect(submitBody).not.toHaveProperty('size')
    expect(submitBody).not.toHaveProperty('quality')
    expect(onCustomTaskEnqueued).toHaveBeenCalledOnce()
    expect(result.images).toHaveLength(3)
  })

  it('adds the transparent background hint when an async custom task rejects it', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: 'task-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'failed',
        error: 'Transparent background is not supported for this model.',
      }), { status: 200 }))

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-async-background',
          name: 'Custom Async Background',
          submit: {
            path: 'images/generations',
            body: { prompt: '$prompt', background: '$params.background' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            statusPath: 'status',
            successValues: ['completed'],
            failureValues: ['failed'],
            errorPath: 'error',
            result: { b64JsonPaths: ['result.data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom-async-background',
          provider: 'custom-async-background',
          baseUrl: 'https://api.example.com/v1',
        }],
        activeProfileId: 'profile-custom-async-background',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    })).rejects.toThrow('请将「透明背景实现方式」切换为「本地后处理」')
  })

  it('rejects API proxy for async custom providers', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch')

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: '',
        apiKey: 'test-key',
        apiProxy: true,
        customProviders: [{
          id: 'custom-async-proxy',
          name: 'Custom Async Proxy',
          template: 'http-image',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            body: { model: '$profile.model', prompt: '$prompt' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            method: 'GET',
            intervalSeconds: 1,
            statusPath: 'status',
            successValues: ['done'],
            failureValues: ['failed'],
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom-async-proxy',
          provider: 'custom-async-proxy',
          baseUrl: '',
          apiKey: 'test-key',
          model: 'model',
          apiProxy: true,
        }],
        activeProfileId: 'profile-custom-async-proxy',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })).rejects.toThrow('异步任务的自定义服务商')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('polls custom async tasks immediately and keeps polling after transient network errors', async () => {
    vi.useFakeTimers()
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ task_id: 'task-1' }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          status: 'SUCCESS',
          data: {
            data: [{ b64_json: 'aW1hZ2U=' }],
          },
        },
      }))

    const promise = callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          template: 'http-image',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            query: { async: 'true' },
            body: { model: '$profile.model', prompt: '$prompt' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            method: 'GET',
            intervalSeconds: 1,
            statusPath: 'data.status',
            successValues: ['SUCCESS'],
            failureValues: ['FAILURE'],
            errorPath: 'data.fail_reason',
            result: {
              imageUrlPaths: ['data.data.data.*.url'],
              b64JsonPaths: ['data.data.data.*.b64_json'],
            },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom',
          provider: 'custom-async',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
          timeout: 60,
        }],
        activeProfileId: 'profile-custom',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(onCustomTaskEnqueued).toHaveBeenCalledWith({ taskId: 'task-1' })
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.example.com/v1/images/tasks/task-1')
    await vi.advanceTimersByTimeAsync(1000)

    await expect(promise).resolves.toEqual({
      images: ['data:image/png;base64,aW1hZ2U='],
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('uses the built-in sub2api async endpoints and result mapping', async () => {
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({
        task_id: 'imgtask-1',
        status: 'processing',
      }, 202))
      .mockResolvedValueOnce(jsonResponse({
        task_id: 'imgtask-1',
        status: 'completed',
        result: {
          data: [{ url: 'data:image/png;base64,aW1hZ2U=' }],
        },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://sub2api.example.com/v1',
        apiKey: 'test-key',
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'sub2api-profile',
          provider: 'sb2api-async',
          baseUrl: 'https://sub2api.example.com/v1',
          apiKey: 'test-key',
        }],
        activeProfileId: 'sub2api-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    expect(fetchMock.mock.calls[0][0]).toBe('https://sub2api.example.com/v1/images/generations/async')
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toMatchObject({
      model: DEFAULT_IMAGES_MODEL,
      prompt: 'prompt',
      n: 1,
    })
    expect(fetchMock.mock.calls[1][0]).toBe('https://sub2api.example.com/v1/images/tasks/imgtask-1')
    expect(onCustomTaskEnqueued).toHaveBeenCalledWith({ taskId: 'imgtask-1' })
    expect(result).toEqual({ images: ['data:image/png;base64,aW1hZ2U='] })
  })

  it('uses the built-in ImagineArt generation endpoint and result mapping', async () => {
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({
        status: 'success',
        data: { id: 'gen-1', status: 'pending' },
      }, 202))
      .mockResolvedValueOnce(jsonResponse({
        status: 'success',
        data: {
          id: 'gen-1',
          status: 'completed',
          images: [{ url: 'data:image/png;base64,aW1hZ2U=' }],
        },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'imagineart-profile',
          provider: 'imagineart',
          baseUrl: 'https://api.imagine.art/v1',
apiKey: <redacted>
          model: 'imagineart-2.0, imagineart-2.0-edit',
          selectedModel: 'imagineart-2.0',
        }],
        activeProfileId: 'imagineart-profile',
      },
      prompt: 'a lighthouse at dawn',
      params: { ...DEFAULT_PARAMS, aspect_ratio: '16:9' },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.imagine.art/v1/image/generate')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer test-key' }),
    })
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toEqual({
      model: 'imagineart-2.0',
      input: { prompt: 'a lighthouse at dawn', aspect_ratio: '16:9' },
    })
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.imagine.art/v1/generations/gen-1/status')
    expect(onCustomTaskEnqueued).toHaveBeenCalledWith({ taskId: 'gen-1' })
    expect(result).toEqual({ images: ['data:image/png;base64,aW1hZ2U='] })
  })

  it('sends linked reference images to the built-in ImagineArt edit model', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({
        status: 'success',
        data: { id: 'edit-1', status: 'pending' },
      }, 202))
      .mockResolvedValueOnce(jsonResponse({
        status: 'success',
        data: {
          id: 'edit-1',
          status: 'completed',
          images: [{ url: 'data:image/png;base64,ZWRpdA==' }],
        },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'imagineart-edit-profile',
          provider: 'imagineart',
          baseUrl: 'https://api.imagine.art/v1',
apiKey: <redacted>
          model: 'imagineart-2.0, imagineart-2.0-edit',
          selectedModel: 'imagineart-2.0-edit',
        }],
        activeProfileId: 'imagineart-edit-profile',
      },
      prompt: 'make it watercolor',
      params: { ...DEFAULT_PARAMS, aspect_ratio: '3:4' },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
      inputImageUrls: ['https://cdn.example.com/reference.png'],
    })

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.imagine.art/v1/image/generate')
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toEqual({
      model: 'imagineart-2.0-edit',
      input: {
        prompt: 'make it watercolor',
        image_urls: ['https://cdn.example.com/reference.png'],
        aspect_ratio: '3:4',
      },
    })
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.imagine.art/v1/generations/edit-1/status')
    expect(result).toEqual({ images: ['data:image/png;base64,ZWRpdA=='] })
  })

  it('does not apply submit timeout to custom async polling after receiving a task id', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ task_id: 'task-1' }))
      .mockResolvedValueOnce(jsonResponse({ data: { status: 'IN_PROGRESS' } }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          status: 'SUCCESS',
          data: {
            data: [{ b64_json: 'aW1hZ2U=' }],
          },
        },
      }))

    const promise = callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          template: 'http-image',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            query: { async: 'true' },
            body: { model: '$profile.model', prompt: '$prompt' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            method: 'GET',
            intervalSeconds: 5,
            statusPath: 'data.status',
            successValues: ['SUCCESS'],
            failureValues: ['FAILURE'],
            result: {
              b64JsonPaths: ['data.data.data.*.b64_json'],
            },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom',
          provider: 'custom-async',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
          timeout: 1,
        }],
        activeProfileId: 'profile-custom',
        timeout: 1,
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    await vi.advanceTimersByTimeAsync(6000)

    await expect(promise).resolves.toEqual({
      images: ['data:image/png;base64,aW1hZ2U='],
    })
  })
})

describe('自定义请求按模型、模式和格式读取能力', () => {
  afterEach(() => vi.restoreAllMocks())

  const submit = {
    path: 'example/generate',
    body: { format: '$params.output_format', frames: '$params.frame_count', time: '$params.frame_duration_ms', quality: '$params.quality' },
    result: { b64JsonPaths: ['image'] },
  }
  const editSubmit = {
    ...submit, path: 'example/edit', contentType: 'json',
    body: { ...submit.body, size: '$params.size', images: '$inputImages.urls', mask: '$mask.dataUrl' },
  }
  const profile = { id: 'example', provider: 'custom-example-copy', apiKey: 'example', baseUrl: 'https://example.com/v1', model: 'gpt-image-2.6-example' }
  const settings = normalizeSettings({
    activeProfileId: profile.id, profiles: [profile],
    customProviders: [{ id: profile.provider, name: 'Example Copy', submit, modelOverrides: [
      { models: ['*-example'], submit, editSubmit, capabilityRules: [
        { params: { input_image_count: { max: 3 } } },
        { when: { output_format: 'gif' }, params: { input_image_count: { max: 1 } } },
        { when: { output_format: 'svg' }, params: { input_image_count: { max: 0 } } },
      ] },
    ] }],
  })
  const image = 'data:image/png;base64,YQ=='
  const opts = { settings, prompt: '猫', params: { ...DEFAULT_PARAMS, output_format: 'gif' as const }, inputImageDataUrls: [image], inputImageUrls: ['https://example.com/a.png'] }

  it('按格式限制参考图张数，编辑时保留帧数和质量', async () => {
    const active = getActiveApiProfile(settings)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'png' }, settings).inputImageLimit).toBe(3)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'gif' }, settings).inputImageLimit).toBe(1)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'svg' }, settings).inputImageLimit).toBe(0)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'png' }, settings).maskDisabledReason).toBeUndefined()
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'gif' }, settings).maskDisabledReason).toContain('不支持遮罩')
    const controls = resolveImageSpec(settings, active, opts.params, { hasInputImages: true }).controls
    expect(controls.frame_count).toMatchObject({ min: 2, max: 16 })
    expect(controls.output_format.options).toContainEqual(expect.objectContaining({ value: 'svg', disabledReason: undefined }))
    expect(resolveImageSpec(settings, active, opts.params).controls.frame_count).toMatchObject({ min: 2, max: 16 })
    expect(normalizeParamsForSettings({ ...opts.params, size: '512x512', quality: 'high', frame_count: 8, frame_duration_ms: 140 }, settings, { hasInputImages: true })).toMatchObject({ size: '816x816', quality: 'high', frame_count: 8, frame_duration_ms: 140 })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'YQ==' })))
    await expect(callImageApi({ ...opts, inputImageDataUrls: [image, image] })).rejects.toThrow('最多支持 1 张')
    await expect(callImageApi({ ...opts, params: { ...opts.params, output_format: 'svg' } })).rejects.toThrow('不支持参考图')
    expect(fetch).not.toHaveBeenCalled()
    await callImageApi({ ...opts, params: { ...opts.params, size: '832x832', frame_count: 8 } })
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ format: 'gif', frames: 8, time: 200, quality: 'auto', size: '832x832', images: opts.inputImageUrls })
  })

  it.each([[false, true], [true, false], [true, true], [false, false]])('单独传递网页搜索 %s 和图片搜索 %s', async (web, images) => {
    const generate = { ...submit, body: { web: '$params.google_search', images: '$params.image_search' } }
    const config = normalizeSettings({
      activeProfileId: profile.id, profiles: [{ ...profile, model: 'gemini-example-image' }],
      customProviders: [{ id: profile.provider, name: 'Example', submit: generate, editSubmit: { ...generate, body: { images: '$params.image_search' } } }],
    })
    const params = { ...DEFAULT_PARAMS, google_search: web, image_search: images }
    const active = getActiveApiProfile(config)
    expect(resolveImageSpec(config, active, params).controls.google_search.disabledReason).toBeUndefined()
    expect(resolveImageSpec(config, active, params, { hasInputImages: true }).controls.google_search.disabledReason).toBeTruthy()
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'YQ==' })))
    await callImageApi({ settings: config, prompt: '猫', params, inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ web, images })
  })
})
