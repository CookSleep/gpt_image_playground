// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const languageKey = 'playground-language'

function stubNavigatorLanguages(languages: readonly string[], language: string) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language)
}

afterEach(() => {
  delete document.documentElement.dataset.entryLocale
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('Playground language', () => {
  it('detects browser language by priority and defaults to English for other locales', async () => {
    const locale = await import('./i18n')

    expect(locale.detectBrowserLanguage(['zh-CN', 'en-US'])).toBe('zh-CN')
    expect(locale.detectBrowserLanguage(['fr-FR', 'ZH-Hans-CN', 'en-US'])).toBe('zh-CN')
    expect(locale.detectBrowserLanguage(['zh-TW'])).toBe('zh-CN')
    expect(locale.detectBrowserLanguage(['ja-JP', 'en-GB', 'zh-CN'])).toBe('en')
    expect(locale.detectBrowserLanguage(['EN-us', 'zh-CN'])).toBe('en')
    expect(locale.detectBrowserLanguage([], 'zh-HK')).toBe('zh-CN')
    expect(locale.detectBrowserLanguage(['fr-FR'], 'zh-SG')).toBe('zh-CN')
    expect(locale.detectBrowserLanguage(['ja-JP', 'de-DE'], 'ko-KR')).toBe('en')

    stubNavigatorLanguages(['fr-FR', 'zh-TW'], 'en-US')
    expect(locale.detectBrowserLanguage()).toBe('zh-CN')

    stubNavigatorLanguages([], 'zh-CN')
    expect(locale.detectBrowserLanguage()).toBe('zh-CN')

    stubNavigatorLanguages(['de-DE', 'fr-FR'], 'de-DE')
    expect(locale.detectBrowserLanguage()).toBe('en')
  })

  it.each([
    ['auto', 'en'],
    ['zh-CN', 'zh-CN'],
    ['en', 'en'],
  ])('resolves %s on the English entry and respects it on language changes', async (mode, expected) => {
    document.documentElement.dataset.entryLocale = 'en'
    stubNavigatorLanguages(['zh-CN'], 'zh-CN')
    localStorage.setItem(languageKey, mode)
    const locale = await import('./i18n')

    expect(locale.getLanguageMode()).toBe(mode)
    expect(locale.getLanguage()).toBe(expected)
    locale.syncAutoLanguage()
    expect(locale.getLanguage()).toBe(expected)
    expect(document.documentElement.lang).toBe(expected)
  })

  it('auto-detects browser language on first startup and persists explicit selections across reloads', async () => {
    stubNavigatorLanguages(['zh-CN', 'en-US'], 'zh-CN')
    vi.resetModules()
    let locale = await import('./i18n')
    expect(locale.getLanguageMode()).toBe('auto')
    expect(locale.getLanguage()).toBe('zh-CN')
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(locale.t('header.gallery')).toBe('画廊')

    stubNavigatorLanguages(['fr-FR', 'de-DE'], 'fr-FR')
    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.getLanguageMode()).toBe('auto')
    expect(locale.getLanguage()).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    expect(locale.t('header.gallery')).toBe('Gallery')

    locale.setLanguage('zh-CN')
    expect(locale.getLanguageMode()).toBe('zh-CN')
    expect(locale.t('header.gallery')).toBe('画廊')
    expect(localStorage.getItem(languageKey)).toBe('zh-CN')

    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.getLanguageMode()).toBe('zh-CN')
    expect(locale.getLanguage()).toBe('zh-CN')
    expect(locale.t('header.gallery')).toBe('画廊')

    locale.setLanguageMode('auto')
    expect(localStorage.getItem(languageKey)).toBe('auto')
    expect(locale.getLanguage()).toBe('en')
    expect(document.documentElement.lang).toBe('en')

    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.getLanguageMode()).toBe('auto')
    expect(locale.getLanguage()).toBe('en')
  })

  it('responds to window languagechange only in auto mode and migrates legacy local language on hydration', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    let currentLanguages: readonly string[] = ['zh-CN']
    let currentLanguage = 'zh-CN'
    vi.spyOn(navigator, 'languages', 'get').mockImplementation(() => currentLanguages)
    vi.spyOn(navigator, 'language', 'get').mockImplementation(() => currentLanguage)

    localStorage.setItem(languageKey, 'en')
    localStorage.setItem('gpt-image-playground', JSON.stringify({
      state: { settings: { colorMode: 'dark' } },
      version: 3,
    }))
    vi.resetModules()

    const { useStore } = await import('../store')
    const { useLanguageSetting } = await import('../hooks/useLanguageSetting')
    const locale = await import('./i18n')

    expect(useStore.getState().settings.language).toBe('en')
    expect(locale.getLanguage()).toBe('en')

    function Harness() {
      useLanguageSetting()
      const lang = locale.useLanguage()
      return createElement('span', { 'data-testid': 'lang' }, lang)
    }

    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      act(() => root.render(createElement(Harness)))
      expect(host.textContent).toBe('en')

      // 显式语言模式下不响应浏览器 languagechange
      currentLanguages = ['zh-CN']
      currentLanguage = 'zh-CN'
      act(() => window.dispatchEvent(new Event('languagechange')))
      expect(host.textContent).toBe('en')

      // 切换到 auto 后立即跟随当前浏览器语言，并响应后续 languagechange
      act(() => useStore.getState().setSettings({ language: 'auto' }))
      expect(host.textContent).toBe('zh-CN')
      expect(document.documentElement.lang).toBe('zh-CN')

      currentLanguages = ['en-US']
      currentLanguage = 'en-US'
      act(() => window.dispatchEvent(new Event('languagechange')))
      expect(host.textContent).toBe('en')
      expect(document.documentElement.lang).toBe('en')
    } finally {
      act(() => root.unmount())
    }
  })

  it('translates app errors at display time and keeps opaque provider text', async () => {
    const locale = await import('./i18n')
    const stored = '接口未返回图片数据'
    const providerError = '后端详情：任务 42'
    const withAppHint = providerError + '\n提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。'

    expect(locale.translateMessage(stored)).toBe(stored)
    locale.setLanguage('en')
    expect(locale.translateMessage(stored)).toBe('The API returned no image data')
    expect(locale.translateMessage(providerError)).toBe(providerError)
    expect(locale.translateMessage(withAppHint)).toBe(providerError + '\nThe API may not support streaming. Try turning off “Streaming”.')
    expect(locale.translateMessage('请求超时：超过 60 秒仍未完成，请稍后重试或提高超时时间。')).toBe(
      'The request timed out after 60 seconds. Try again later or increase the timeout.',
    )
    expect(locale.t('header.newVersion', { tag: '<test> {{next}} $t(header.gallery)' })).toBe(
      'New version <test> {{next}} $t(header.gallery)',
    )
    expect(locale.t('agentOrchestrator.generatedImages', { count: 1 })).toBe('Generated 1 image')
    expect(locale.t('agentOrchestrator.generatedImages', { count: 2 })).toBe('Generated 2 images')
    locale.setLanguage('zh-CN')
    expect(locale.t('agentOrchestrator.generatedImages', { count: 2 })).toBe('共生成 2 张图片')
    expect(locale.translateMessage(stored)).toBe(stored)
  })

  it('localizes cloud sync progress and transport errors at display time', async () => {
    const locale = await import('./i18n')
    const { translateSettingsMessage } = await import('./settingsMessages')
    const { formatHttpError } = await import('./syncStorage')
    const authError = formatHttpError('webdav', 401, '连接测试')
    const invalidWebDav = '目标地址未返回有效的 WebDAV 响应，请检查 WebDAV 地址是否正确。'

    expect(locale.translateMessage('正在清理云端图片')).toBe('正在清理云端图片')
    expect(translateSettingsMessage(authError.message)).toBe(authError.message)
    locale.setLanguage('en')
    expect(locale.translateMessage('正在清理云端图片')).toBe('Cleaning up remote images')
    expect(locale.translateMessage('正在清空云端数据')).toBe('Clearing remote data')
    expect(translateSettingsMessage(authError.message)).toBe(
      'WebDAV authentication failed or access was denied (HTTP 401). Check your credentials and storage permissions.',
    )
    expect(translateSettingsMessage(formatHttpError('s3', 404, '下载文件').message)).toBe(
      'The S3 target path or bucket does not exist (HTTP 404).',
    )
    expect(translateSettingsMessage(formatHttpError('s3', 503, '列举文件').message)).toBe(
      'The S3 server is temporarily unavailable or rate limiting requests (HTTP 503). Try again later.',
    )
    expect(translateSettingsMessage(formatHttpError('webdav', 405, '移动临时文件').message)).toBe(
      'WebDAV could not move the temporary file (HTTP 405).',
    )
    expect(translateSettingsMessage(invalidWebDav)).toBe('The server did not return a valid WebDAV response. Check the WebDAV URL.')
    expect(translateSettingsMessage('WebDAV 服务商详情（HTTP 400）。')).toBe('WebDAV 服务商详情（HTTP 400）。')
  })

  it('fixes appended-hint newline stripping, timeout spacing, Tauri network prefixes, recursive image patterns, and duplicate ID names', async () => {
    const locale = await import('./i18n')
    const { translateSettingsMessage, translateSyncSummary } = await import('./settingsMessages')
    locale.setLanguage('en')

    // appendedHints 剥离后不应残留末尾 \n 导致前缀漏翻
    expect(locale.translateMessage(
      '流式接口未返回最终图片数据\n提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。',
    )).toBe('The streaming API returned no final image data\nThe API may not support streaming. Try turning off “Streaming”.')

    expect(locale.translateMessage(
      '未从流式响应中解析到有效的 data 事件\n提示：API 返回了无法解析的流式数据格式，请尝试关闭「流式传输」功能。',
    )).toBe('No valid data events were parsed from the streaming response\nThe API returned an unreadable streaming response. Try turning off “Streaming”.')

    // 60s/120s 断开提示与流式提示拼接后英文句子间有单个空格
    expect(locale.translateMessage(
      'Failed to fetch\n提示：请求等待约 60 秒后被断开，这通常是 Nginx 等反向代理的默认超时，而非接口本身报错。可调大代理的超时时间（如 proxy_read_timeout），或降低图片尺寸/质量后重试。也可尝试打开「流式传输」，并提高「请求中间步骤图像数」来维持连接。',
    )).toBe(
      'Failed to fetch\nThe request disconnected after about 60 seconds, likely due to a reverse proxy timeout. Increase the proxy timeout (for example, proxy_read_timeout), or retry with a smaller image or lower quality. Try enabling “Streaming” and increasing “Intermediate preview images” to keep the connection open.',
    )

    expect(locale.translateMessage(
      '请求超时：超过 60 秒仍未完成，请稍后重试或提高超时时间。官方流式接口不发送心跳，当前「请求中间步骤图像数」为 0，连接可能因无数据传输而断开。建议提高到 2 或 3。',
    )).toBe(
      'The request timed out after 60 seconds. Try again later or increase the timeout. The official streaming API sends no heartbeat. Set “Intermediate preview images” to 2 or 3 to keep the connection open.',
    )

    // Tauri Rust 中文网络错误前缀与通用提示同时翻译
    expect(locale.translateMessage(
      '无法连接到服务器。（unexpected eof）\n提示：请求立即失败，可能原因：\n· API 服务器不可达或地址有误，请检查 API URL 是否正确、服务是否正常运行',
    )).toBe(
      'Could not connect to the server. (unexpected eof)\nThe request failed immediately. Possible causes:\n• The API server is unreachable. Check the API URL and make sure the server is running.',
    )

    expect(locale.translateMessage(
      '连接被服务器重置。（错误码 10054）\n提示：请求等待约 60 秒后被断开，这通常是 Nginx 等反向代理的默认超时，而非接口本身报错。可调大代理的超时时间（如 proxy_read_timeout），或降低图片尺寸/质量后重试。',
    )).toBe(
      'Connection reset by server. (Error code 10054)\nThe request disconnected after about 60 seconds, likely due to a reverse proxy timeout. Increase the proxy timeout (for example, proxy_read_timeout), or retry with a smaller image or lower quality.',
    )

    expect(locale.translateMessage('服务器未返回响应就关闭了连接。')).toBe(
      'The server closed the connection without returning a response.',
    )

    // imageMessages 嵌套原因递归翻译
    expect(locale.translateMessage('模型能力规则无效：size 不能同时作为条件和限制目标')).toBe(
      'Invalid model capability rule: size cannot be both a condition and a target of the rule',
    )
    expect(locale.translateMessage('模型能力规则无效：capabilityRules 应为数组')).toBe(
      'Invalid model capability rule: capabilityRules must be an array',
    )
    expect(locale.translateMessage('当前接口不支持参数 mask，请移除遮罩或切换模型／格式')).toBe(
      'This API does not support parameter mask. Remove the mask or switch models or formats.',
    )

    // settingsMessages 保留重复配置名捕获组
    expect(translateSettingsMessage('API 配置「My Profile」的 id「p1」重复')).toBe(
      'API configuration “My Profile” has duplicate ID “p1”',
    )
    expect(translateSettingsMessage('API 配置的 id「p1」重复')).toBe(
      'Duplicate API configuration ID “p1”',
    )

    // 复数与统一设置入口文案
    expect(translateSyncSummary('上传 1 个任务，下载 1 张图片')).toBe('Uploaded 1 task, Downloaded 1 image')
    expect(translateSyncSummary('上传 2 个任务，拉取 1 个任务，上传 1 张图片，下载 3 张图片')).toBe(
      'Uploaded 2 tasks, Fetched 1 task, Uploaded 1 image, Downloaded 3 images',
    )
    expect(locale.translateMessage('当前模型最多支持 1 张参考图')).toBe('This model accepts up to 1 reference image')
    expect(locale.translateMessage('当前模型最多支持 4 张参考图')).toBe('This model accepts up to 4 reference images')
    expect(locale.t('downloadImages.downloadedImages', { count: 1 })).toBe('Downloaded 1 image')
    expect(locale.t('downloadImages.downloadedImages', { count: 2 })).toBe('Downloaded 2 images')
    expect(locale.t('cloudSync.removedCloudFilesRunTheOperationAgain', { count: 1 })).toBe(
      'Removed 1 cloud file. Run the operation again to finish.',
    )
    expect(locale.t('cloudSync.removedCloudFilesRunTheOperationAgain', { count: 2 })).toBe(
      'Removed 2 cloud files. Run the operation again to finish.',
    )
    expect(locale.translateMessage('原生 Agent 模式需要使用支持 Responses API 的文本模型配置，或在「设置 → Agent 配置」中切换为「混合」模式')).toContain(
      'Settings → Agent configuration',
    )
    expect(locale.translateMessage('当前基于本地后处理，可在「设置 → API 配置」中更改')).toContain(
      'Settings → API configuration',
    )
    expect(locale.translateMessage('上次请求已中断')).toBe('Previous request was interrupted')
    expect(locale.translateMessage('无法继续恢复任务：文本模型 API 配置不完整：缺少 API Key')).toBe(
      'Could not resume task recovery: Incomplete text model API configuration: API key is required',
    )
    expect(locale.translateMessage('API URL 格式无效')).toBe('Invalid API URL')
    expect(locale.translateMessage('提示：当前使用的 API 不支持为该模型使用原生透明背景，请将「透明背景实现方式」切换为「本地后处理」。')).toBe(
      'The API does not support native transparency for this model. Switch “Transparent background method” to “Local processing”.',
    )
  })

  it('localizes runtime errors directly in English mode while preserving persisted Chinese compatibility', async () => {
    const locale = await import('./i18n')
    const { formatNetworkError, normalizeRemoteKey } = await import('./syncStorage')
    const { appendModerationDetails, assertImageInputPayloadSize, assertMaskEditFileSize, MAX_IMAGE_INPUT_PAYLOAD_BYTES, MAX_MASK_EDIT_FILE_BYTES } = await import('../providers/imagePipeline')
    const { parseReleasePage } = await import('./releaseUpdates')
    const { applyGroundingCitationsToOutputItems } = await import('./geminiGrounding')
    const { buildSettingsFromUrlParams } = await import('./urlSettings')
    const { getTaskApiProfileName } = await import('../store/helpers')
    const { importCustomProviderSettingsFromJson } = await import('../providers/providerImport')

    locale.setLanguage('en')

    expect(() => normalizeRemoteKey('')).toThrow('Sync path cannot be empty')
    expect(() => normalizeRemoteKey('a/../b')).toThrow('Sync path contains an invalid segment: ..')
    expect(formatNetworkError('webdav', new TypeError('Failed to fetch')).message).toContain('Could not connect to the WebDAV server')
    expect(formatNetworkError('s3', new TypeError('Failed to fetch')).message).toContain('Could not connect to the S3 server')

    expect(() => assertImageInputPayloadSize(MAX_IMAGE_INPUT_PAYLOAD_BYTES + 1024 * 1024)).toThrow('Total image input payload size is too large')
    expect(() => assertMaskEditFileSize('遮罩文件', MAX_MASK_EDIT_FILE_BYTES + 1024 * 1024)).toThrow('Mask file is too large')
    expect(appendModerationDetails('blocked', { moderation_stage: 'input', categories: ['violence', 'sexual'] })).toBe(
      'blocked\nBlocked at: prompt or reference image; Categories: violence, sexual',
    )
    expect(locale.translateMessage('blocked\n拦截来源：生成结果；类别：violence、sexual')).toBe(
      'blocked\nBlocked at: generated output; Categories: violence, sexual',
    )

    expect(() => parseReleasePage({})).toThrow('Release 数据格式不正确')
    expect(locale.translateMessage('Release 数据格式不正确')).toBe('Invalid release data format')
    expect(locale.translateMessage('GitHub 请求过于频繁，请稍后再试')).toBe('Too many requests to GitHub. Try again later.')
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      profiles: [{ name: 'Legacy', provider: 'openai', model: 'dall-e-3' }],
    }))).toThrow('API configuration “Legacy” contains an unsupported model: dall-e-3 (DALL·E models are unsupported)')

    const items = [{ id: 'm1', type: 'message' as const, content: [{ type: 'output_text', text: 'Answer' }] }]
    const cited = applyGroundingCitationsToOutputItems(
      items,
      { webSearchQueries: [], groundingChunks: [{ web: { uri: 'https://example.com', title: 'Example' } }], groundingSupports: [] },
      null,
    )
    expect(cited.appendedSuffix).toBe('\n\nSources: [Example](https://example.com)')

    const urlSettings = buildSettingsFromUrlParams({}, new URLSearchParams('apiUrl=https://api.example.com/v1&apiKey=sk-test'))
    expect(urlSettings.profiles?.some((p) => p.name === 'URL parameter configuration')).toBe(true)
    expect(getTaskApiProfileName({ apiProfileName: '', apiModel: '' } as never)).toBe('Unknown configuration')
  })
})
