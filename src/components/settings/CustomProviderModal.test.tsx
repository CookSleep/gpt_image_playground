// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CustomProviderDefinition } from '../../types'
import { setLanguage } from '../../lib/i18n'
import { CUSTOM_PROVIDER_LLM_PROMPT, CUSTOM_PROVIDER_LLM_PROMPT_EN } from '../../lib/settingsCustomProvider'
import { useStore } from '../../store'
import CustomProviderModal from './CustomProviderModal'

const initial = useStore.getState()
const provider = { id: 'example', name: '示例', submit: { path: 'generate' } }
const readText = vi.fn<() => Promise<string>>()
const writeText = vi.fn<(text: string) => Promise<void>>()
let root: Root
let layer: HTMLDivElement

beforeEach(() => {
  readText.mockReset()
  writeText.mockReset().mockResolvedValue()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { readText, writeText } }))
  layer = document.createElement('div')
  layer.id = 'app-dialogs'
  document.body.append(layer)
  root = createRoot(document.createElement('div'))
  useStore.setState({ showToast: vi.fn() })
})

afterEach(() => {
  act(() => root.unmount())
  setLanguage('zh-CN')
  layer.remove()
  useStore.setState(initial, true)
  vi.unstubAllGlobals()
})

function render(provider: CustomProviderDefinition | null = null) {
  act(() => root.render(<CustomProviderModal draft={initial.settings} activeProfile={initial.settings.profiles[0]}
    provider={provider} commitSettings={vi.fn()} onImportSettings={vi.fn()} onClose={vi.fn()} />))
}

async function click(label: string) {
  const button = Array.from(layer.querySelectorAll('button')).find((button) => button.textContent === label)!
  await act(async () => button.click())
}

it.each([
  ['创建并使用', null, '无法创建自定义服务商'],
  ['保存修改', provider, '无法保存自定义服务商'],
] as const)('手动编辑无效 Manifest 后点击「%s」显示错误原因', async (button, editing, title) => {
  render(editing)
  const field = layer.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '{}')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click(button)
  expect(useStore.getState().confirmDialog).toMatchObject({
    title, message: '自定义服务商配置无效。', icon: 'error', confirmText: '我知道了', showCancel: false,
  })
  expect(useStore.getState().showToast).not.toHaveBeenCalled()
})

it.each([
  ['{', 'JSON 格式无效。'],
  ['{}', '无法识别该 JSON。请粘贴自定义服务商配置。'],
  [JSON.stringify({ ...provider, id: 'new-api' }), '自定义服务商的 id「new-api」与内置服务商冲突，请修改自定义服务商 ID 及其引用，或直接使用对应的内置服务商。'],
])('剪贴板导入 %s 时在弹窗中显示完整原因', async (json, message) => {
  render()
  readText.mockResolvedValueOnce(json)
  await click('从剪贴板粘贴并导入')
  expect(useStore.getState().confirmDialog).toMatchObject({
    title: '无法导入自定义服务商', message, icon: 'error', confirmText: '我知道了', showCancel: false,
  })
  expect(useStore.getState().showToast).not.toHaveBeenCalled()
})

it.each([
  ['', '剪贴板为空'],
  [new DOMException('Permission denied', 'NotAllowedError'), '无法读取剪贴板，请允许浏览器访问剪贴板，或直接粘贴到输入框中'],
] as const)('剪贴板为空或无权限时只显示短提示 %s', async (result, message) => {
  render()
  if (typeof result === 'string') readText.mockResolvedValueOnce(result)
  else readText.mockRejectedValueOnce(result)
  await click('从剪贴板粘贴并导入')
  expect(useStore.getState().showToast).toHaveBeenCalledExactlyOnceWith(message, 'error')
  expect(useStore.getState().confirmDialog).toBeNull()
})


it('localizes an app-authored import error in English without changing the provider ID', async () => {
  setLanguage('en')
  render()
  readText.mockResolvedValueOnce(JSON.stringify({ ...provider, id: 'new-api' }))
  await click('Paste and import')
  expect(useStore.getState().confirmDialog).toMatchObject({
    title: 'Could not import custom provider',
    message: 'Custom provider ID “new-api” conflicts with a built-in provider. Rename the ID and its references, or use the built-in provider.',
  })
})

it('中文模式下复制中文提示词并使用中文默认模板名称', async () => {
  setLanguage('zh-CN')
  render()
  const field = layer.querySelector('textarea')!
  expect(JSON.parse(field.value).name).toBe('自定义服务商')

  await click('复制生成提示词')
  expect(writeText).toHaveBeenCalledExactlyOnceWith(CUSTOM_PROVIDER_LLM_PROMPT)
  expect(useStore.getState().showToast).toHaveBeenCalledExactlyOnceWith('LLM 生成提示词已复制', 'success')
})

it('copies the English prompt and uses the English default template name in English mode', async () => {
  setLanguage('en')
  render()
  const field = layer.querySelector('textarea')!
  expect(JSON.parse(field.value).name).toBe('Custom Provider')

  await click('Copy generation prompt')
  expect(writeText).toHaveBeenCalledExactlyOnceWith(CUSTOM_PROVIDER_LLM_PROMPT_EN)
  const copied = writeText.mock.calls[0][0]
  expect(copied).toContain('# Role')
  expect(copied).toContain('$profile.model')
  expect(copied).not.toMatch(/[\u4e00-\u9fff]/)
  expect(useStore.getState().showToast).toHaveBeenCalledExactlyOnceWith('Prompt copied', 'success')
})

it('preserves existing provider JSON when editing in English mode', () => {
  setLanguage('en')
  render(provider)
  const field = layer.querySelector('textarea')!
  expect(JSON.parse(field.value)).toEqual({ name: '示例', submit: { path: 'generate' } })
})
