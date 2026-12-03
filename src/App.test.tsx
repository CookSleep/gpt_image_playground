// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import App from './App'
import * as store from './store'
import * as importLinks from './hooks/useImportLinks'
import * as policy from './lib/presetConfig'
import { normalizeSettings } from './store/settingsSchema'

const provider = vi.hoisted(() => {
  const provider = { id: 'example', name: '部署服务商', submit: { path: 'generate' } }
  const config = { customProviders: [provider], profiles: [{ id: 'next', provider: provider.id }] }
  vi.stubEnv('VITE_DEFAULT_API_URL', '?' + new URLSearchParams({ settings: JSON.stringify(config) }))
  vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', 'true')
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
  return provider
})

it('启动合并遇到本地服务商 ID 冲突时恢复上次预置及其限制', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', async () => Response.json([]))
  const settings = normalizeSettings({
    autoCheckUpdate: false,
    customProviders: [{ ...provider, name: '本地服务商' }],
    profiles: [{ id: 'previous', provider: 'openai' }],
  })
  const previous = { profiles: settings.profiles, customProviders: [] }
  const initial = store.useStore.getState()
  store.useStore.setState({ settings, previousPresetConfig: previous })
  vi.spyOn(store, 'initStore').mockImplementation(async (apply) => { await apply?.() })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const promptImportLink = vi.spyOn(importLinks, 'promptImportLink')
  const url = window.location.href
  window.history.replaceState(null, '', '?provider=new-api')
  const layer = document.createElement('div')
  layer.id = 'confirm-dialogs'
  document.body.append(layer)
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<App />))
    expect(warn).toHaveBeenCalledWith('启动时加载配置失败', expect.objectContaining({ message: expect.stringContaining('ID「example」已被本地服务商使用') }))
    expect(promptImportLink).not.toHaveBeenCalled()
    expect(store.useStore.getState().confirmDialog).toMatchObject({
      title: '预置配置加载失败', icon: 'error', confirmText: '我知道了', showCancel: false,
      message: '预置服务商 ID「example」已被本地服务商使用，请修改预置服务商 ID 及其引用。',
    })
    expect(layer.querySelector('[data-selectable-text]')?.textContent).toBe(store.useStore.getState().confirmDialog?.message)
    expect(policy.getPresetConfig()).toEqual(previous)
    expect(policy.isPresetProfileLocked('previous')).toBe(true)
    expect(policy.isPresetConfigOnlyEnabled()).toBe(true)
  } finally {
    act(() => root.unmount())
    layer.remove()
    window.history.replaceState(null, '', url)
    store.useStore.setState(initial, true)
    policy.setPresetConfig(null)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})
