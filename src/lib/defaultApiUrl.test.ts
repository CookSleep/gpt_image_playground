import { describe, expect, it } from 'vitest'
import { buildApiUrl } from './devProxy'
import { parseDefaultApiUrl } from './defaultApiUrl'

describe('parseDefaultApiUrl', () => {
  it('only sets model list visibility for explicit deployment values', () => {
    expect(parseDefaultApiUrl('https://example.com').showInModelList).toBeUndefined()
    expect(parseDefaultApiUrl('https://example.com?showInModelList=true').showInModelList).toBe(true)
    expect(parseDefaultApiUrl('https://example.com?showInModelList=false').showInModelList).toBe(false)
  })

  it.each(['', '   ', ' gpt-image-2.5-flare '])('preserves and trims an explicit image generation model %j', (model) => {
    const params = new URLSearchParams({ apiMode: 'responses', imageGenerationModel: model })
    const parsed = parseDefaultApiUrl(`https://api.example.com?${params}`)

    expect(parsed).toMatchObject({ apiMode: 'responses', imageGenerationModel: model.trim() })
  })

  it('leaves an omitted image generation model unset', () => {
    expect(parseDefaultApiUrl('https://api.example.com?apiMode=responses')).not.toHaveProperty('imageGenerationModel')
  })

  it('keeps automatic v1 routing for a root URL without a trailing slash', () => {
    const parsed = parseDefaultApiUrl('https://api.example.com')

    expect(parsed.baseUrl).toBe('https://api.example.com')
    expect(buildApiUrl(parsed.baseUrl, 'responses')).toBe('https://api.example.com/v1/responses')
  })

  it('preserves a trailing slash for direct endpoint joining', () => {
    const parsed = parseDefaultApiUrl('https://api.example.com/')

    expect(parsed.baseUrl).toBe('https://api.example.com/')
    expect(buildApiUrl(parsed.baseUrl, 'responses')).toBe('https://api.example.com/responses')
  })
})

it('parses SVG, Base64 and timeout defaults without accepting invalid values', () => {
  expect(parseDefaultApiUrl('https://example.com?svgModel=svg-author&svgReasoningEffort=high&responseFormatB64Json=false&timeout=120')).toMatchObject({
    svgModel: 'svg-author', svgReasoningEffort: 'high', responseFormatB64Json: false, timeout: 120,
  })
  expect(parseDefaultApiUrl('https://example.com?svgReasoningEffort=invalid&responseFormatB64Json=1&apiProxy=yes&timeout=-1')).toEqual({ baseUrl: 'https://example.com' })
})

it('ignores the apiProxy query parameter', () => {
  expect(parseDefaultApiUrl('https://example.com?apiProxy=true')).toEqual({ baseUrl: 'https://example.com' })
})

it.each([false, true])('部署默认地址识别 New API 并保留租户路径，带 apiUrl 参数 %s', (override) => {
  const target = 'https://example.test/v1/tenant/v1beta/'
  const url = new URL(override ? 'https://app.example.test' : target)
  url.searchParams.set('provider', 'new-api')
  if (override) url.searchParams.set('apiUrl', target)
  expect(parseDefaultApiUrl(url.href)).toEqual({ provider: 'new-api', baseUrl: 'https://example.test/v1/tenant' })
})
