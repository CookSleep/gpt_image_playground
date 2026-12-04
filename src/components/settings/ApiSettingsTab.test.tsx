import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { ApiMode } from '../../types'
import { builtinAdapters } from '../../providers/registry'
import { normalizeSettings } from '../../store/settingsSchema'
import ApiSettingsTab from './ApiSettingsTab'

it.each<[ApiMode, string, string, boolean]>([
  ['responses', 'text-example', '', true],
  ['responses', 'text-example', 'gpt-image-2.6-example', true],
  ['responses', 'text-example', 'gpt-image-2', false],
  ['images', 'gpt-image-2.6-example', '', true],
  ['images', 'gpt-image-2', '', false],
])('画廊选中 Gemini 时按配置展示 %s 设置，模型 %s，图像工具 %s', (apiMode, model, imageGenerationModel, svg) => {
  const selectedModel = 'gemini-example-image'
  const draft = normalizeSettings({ profiles: [{ provider: 'new-api', apiMode, model: `${selectedModel}, ${model}`, imageGenerationModel, selectedModel }] })
  const html = renderToStaticMarkup(<ApiSettingsTab
    draft={draft} activeProfile={draft.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('new-api')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(html.includes('>模型 ID<')).toBe(true)
  expect(html.includes('Images API 直接请求图像模型；Responses API 由文本模型调用图像生成工具。')).toBe(true)
  expect(html.includes('>推理强度<')).toBe(apiMode === 'responses')
  expect(html.includes('aria-label="图像模型 ID"')).toBe(apiMode === 'responses')
  expect(html.includes('aria-label="SVG 编写模型 ID"')).toBe(svg)
})

it('非可选地址的原生服务商也渲染请求超时输入框', () => {
  const draft = normalizeSettings({ profiles: [{ provider: 'google', timeout: 120 }] })
  const html = renderToStaticMarkup(<ApiSettingsTab
    draft={draft} activeProfile={draft.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('google')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(html.includes('aria-label="请求超时 (秒)"')).toBe(true)
  expect(html.includes('value="120"')).toBe(true)
})
