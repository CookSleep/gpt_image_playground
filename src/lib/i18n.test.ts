// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const languageKey = 'playground-language'

afterEach(() => {
  localStorage.clear()
  vi.resetModules()
})

describe('Playground language', () => {
  it('defaults to Chinese and loads the last selection on startup', async () => {
    let locale = await import('./i18n')
    expect(locale.t('header.gallery')).toBe('画廊')

    locale.setLanguage('en')
    expect(locale.t('header.gallery')).toBe('Gallery')
    expect(localStorage.getItem(languageKey)).toBe('en')

    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.t('header.gallery')).toBe('Gallery')

    locale.setLanguage('zh-CN')
    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.t('header.gallery')).toBe('画廊')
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
    expect(locale.translateMessage(withAppHint)).toBe(providerError + '\nThe API may not support streaming. Try turning off Streaming.')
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
})
