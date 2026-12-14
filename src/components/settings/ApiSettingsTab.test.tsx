// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApiMode } from '../../types'
import { setLanguage } from '../../lib/i18n'
import { builtinAdapters } from '../../providers/registry'
import { useStore } from '../../store'
import { normalizeSettings } from '../../store/settingsSchema'
import ConfirmDialog from '../ConfirmDialog'
import ApiSettingsTab from './ApiSettingsTab'

afterEach(() => {
  useStore.setState({ confirmDialog: null })
  vi.unstubAllGlobals()
})

it('uses icons and localized labels for English custom provider actions', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onEditProvider = vi.fn()
  const draft = normalizeSettings({
    profiles: [{ provider: 'openai', apiMode: 'images', model: 'gpt-image-2' }],
    customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'images' } }],
  })

  try {
    setLanguage('en')
    act(() => root.render(<ApiSettingsTab
      draft={draft} activeProfile={draft.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('openai')!}
      proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
      onEditProvider={onEditProvider} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
    />))

    const trigger = Array.from(container.querySelectorAll<HTMLElement>('.cursor-pointer')).find((element) => element.textContent === 'OpenAI-compatible API')!
    act(() => trigger.click())
    const option = container.querySelector('[data-option-value="custom-example"]')!
    const edit = option.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!
    const remove = option.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!
    expect(edit.querySelector('svg')).not.toBeNull()
    expect(remove.querySelector('svg')).not.toBeNull()
    expect(edit.textContent).toBe('')
    expect(remove.textContent).toBe('')

    act(() => edit.click())
    expect(onEditProvider).toHaveBeenCalledWith(draft.customProviders[0])
    act(() => { trigger.click() })
    act(() => container.querySelector<HTMLButtonElement>('[data-option-value="custom-example"] button[aria-label="Delete"]')!.click())
    expect(useStore.getState().confirmDialog).toMatchObject({ title: 'Delete provider', tone: 'danger' })
  } finally {
    act(() => root.unmount())
    container.remove()
    setLanguage('zh-CN')
  }
})

it('uses localized display label for sb2api-async model description in English', () => {
  const draft = normalizeSettings({ profiles: [{ provider: 'sb2api-async', model: 'gpt-image-2' }] })
  try {
    setLanguage('en')
    const html = renderToStaticMarkup(<ApiSettingsTab
      draft={draft} activeProfile={draft.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('sb2api-async')!}
      proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
      onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
    />)
    expect(html).toContain('sub2api (async)')
    expect(html).not.toContain('sub2api（异步）')
  } finally {
    setLanguage('zh-CN')
  }
})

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
  // New API 同时配置了 Gemini 与 GPT/Responses 模型时，按全量配置展示流式与中间图数
  expect(html.includes('>流式传输<')).toBe(true)
  expect(html.includes('>请求中间步骤图像数<')).toBe(true)
})

it('renders repeated inline code tags in Trans descriptions without empty elements', () => {
  const draft = normalizeSettings({ profiles: [{ provider: 'openai', apiMode: 'responses', model: 'gpt-6.2-sol' }] })
  const html = renderToStaticMarkup(<ApiSettingsTab
    draft={draft} activeProfile={draft.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('openai')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(html).toContain('<code class="rounded bg-fill px-1 py-0.5">?apiUrl=</code>')
  expect(html).toContain('<code class="rounded bg-fill px-1 py-0.5">?reasoningEffort=</code>')
  expect(html).toContain('<code class="rounded bg-fill px-1 py-0.5">?imageGenerationModel=</code>')
  expect(html).not.toContain('<code></code>')
  expect(html).not.toContain('<code class="rounded bg-fill px-1 py-0.5"></code>')
})

it('Google 与含 Gemini 文本模型的配置展示流式传输（无 partial_images）与推理强度', () => {
  const googleImage = normalizeSettings({ profiles: [{ provider: 'google', timeout: 120, model: 'gemini-nano-banana-2.1' }] })
  const imageHtml = renderToStaticMarkup(<ApiSettingsTab
    draft={googleImage} activeProfile={googleImage.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('google')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(imageHtml).toContain('aria-label="请求超时 (秒)"')
  expect(imageHtml).toContain('value="120"')
  expect(imageHtml).toContain('>流式传输<')
  expect(imageHtml).not.toContain('>请求中间步骤图像数<')
  expect(imageHtml).not.toContain('>推理强度<')
  expect(imageHtml).toContain('gemini-nano-banana-3')
  expect(imageHtml).toContain('流式预览中间图像')

  const googleText = normalizeSettings({ profiles: [{ provider: 'google', model: 'gemini-nano-banana-2.1, gemini-3-pro' }] })
  const textHtml = renderToStaticMarkup(<ApiSettingsTab
    draft={googleText} activeProfile={googleText.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('google')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(textHtml).toContain('>推理强度<')

  const newApiGeminiText = normalizeSettings({ profiles: [{ provider: 'new-api', apiMode: 'images', model: 'gemini-3-pro' }] })
  const newApiHtml = renderToStaticMarkup(<ApiSettingsTab
    draft={newApiGeminiText} activeProfile={newApiGeminiText.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('new-api')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(newApiHtml).toContain('>推理强度<')
  expect(newApiHtml).toContain('>流式传输<')
  expect(newApiHtml).not.toContain('>请求中间步骤图像数<')
  expect(newApiHtml).not.toContain('>返回 Base64 图片数据<')

  // 纯 OpenAI 兼容配置流式说明不含 Gemini 文案
  const openaiOnly = normalizeSettings({ profiles: [{ provider: 'openai', apiMode: 'images', model: 'gpt-image-2' }] })
  const openaiHtml = renderToStaticMarkup(<ApiSettingsTab
    draft={openaiOnly} activeProfile={openaiOnly.profiles[0]} activeProfileLocked={false} adapter={builtinAdapters.get('openai')!}
    proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={vi.fn()} commitSettings={vi.fn()}
    onEditProvider={vi.fn()} onOpenModelList={vi.fn()} onCopyImportUrl={vi.fn()}
  />)
  expect(openaiHtml).toContain('>流式传输<')
  expect(openaiHtml).toContain('>请求中间步骤图像数<')
  expect(openaiHtml).not.toContain('中间草图预览')
})

it('模型 ID、图像模型 ID、SVG 编写模型 ID 失焦遇到不支持模型时弹窗提示并可一键移除', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const confirmLayer = document.createElement('div')
  confirmLayer.id = 'confirm-dialogs'
  document.body.appendChild(confirmLayer)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const updateActiveProfile = vi.fn()
  const draft = normalizeSettings({
    profiles: [{
      id: 'resp',
      provider: 'openai',
      apiMode: 'responses',
      model: 'gpt-6.2-sol, dall-e-3',
      imageGenerationModel: 'dall-e-2',
      svgModel: 'gpt-image-2',
    }],
  })
  act(() => {
    root.render(
      <>
        <ApiSettingsTab
          draft={draft}
          activeProfile={draft.profiles[0]}
          activeProfileLocked={false}
          adapter={builtinAdapters.get('openai')!}
          proxy={{ available: false, locked: false, checked: false }}
          updateActiveProfile={updateActiveProfile}
          commitSettings={vi.fn()}
          onEditProvider={vi.fn()}
          onOpenModelList={vi.fn()}
          onCopyImportUrl={vi.fn()}
        />
        <ConfirmDialog />
      </>,
    )
  })

  const clickButton = (label: string) => {
    const btn = Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent === label)!
    act(() => btn.click())
  }

  // 模型 ID 失焦弹窗并点击移除
  const modelInput = container.querySelector<HTMLInputElement>('input[aria-label="文本模型 ID"]')!
  act(() => { modelInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  expect(useStore.getState().confirmDialog?.title).toBe('文本模型 ID 包含不支持的模型')
  expect(document.body.textContent).toContain('dall-e-3')
  clickButton('移除不支持的模型')
  expect(updateActiveProfile).toHaveBeenLastCalledWith({ model: 'gpt-6.2-sol' }, true, 'resp')

  // 图像模型 ID 失焦弹窗并点击移除
  const imageInput = container.querySelector<HTMLInputElement>('input[aria-label="图像模型 ID"]')!
  act(() => { imageInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  expect(useStore.getState().confirmDialog?.title).toBe('图像模型 ID 包含不支持的模型')
  expect(document.body.textContent).toContain('dall-e-2')
  clickButton('移除不支持的模型')
  expect(updateActiveProfile).toHaveBeenLastCalledWith({ imageGenerationModel: '' }, true, 'resp')

  // SVG 编写模型 ID 失焦弹窗并点击保留
  const draftSvg = normalizeSettings({
    profiles: [{ ...draft.profiles[0], imageGenerationModel: 'gpt-image-2.6-sunburst', svgModel: 'gpt-image-2' }],
  })
  act(() => {
    root.render(
      <>
        <ApiSettingsTab
          draft={draftSvg}
          activeProfile={draftSvg.profiles[0]}
          activeProfileLocked={false}
          adapter={builtinAdapters.get('openai')!}
          proxy={{ available: false, locked: false, checked: false }}
          updateActiveProfile={updateActiveProfile}
          commitSettings={vi.fn()}
          onEditProvider={vi.fn()}
          onOpenModelList={vi.fn()}
          onCopyImportUrl={vi.fn()}
        />
        <ConfirmDialog />
      </>,
    )
  })
  const svgInput = container.querySelector<HTMLInputElement>('input[aria-label="SVG 编写模型 ID"]')!
  updateActiveProfile.mockClear()
  act(() => { svgInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  expect(useStore.getState().confirmDialog?.title).toBe('SVG 编写模型 ID 包含不支持的模型')
  clickButton('保留')
  expect(updateActiveProfile).toHaveBeenCalledTimes(1)

  act(() => root.unmount())
  container.remove()
  confirmLayer.remove()
})
