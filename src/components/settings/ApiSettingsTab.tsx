import type { ApiProfile, AppSettings, CustomProviderDefinition, ReasoningEffort } from '../../types'
import { REASONING_EFFORT_VALUES } from '../../types'
import { DEFAULT_SVG_MODEL, getImageModelFamily, isGptImage26PlusModel } from '../../domain/image'
import { normalizeStreamPartialImages } from '../../lib/defaultApiUrl'
import { isTauri } from '../../lib/platform'
import { getPresetProfileDescription, isPresetConfigOnlyEnabled, isPresetProvider, isPresetProviderDeletionPrevented, isPresetProviderLocked } from '../../lib/presetConfig'
import { getCustomProviderDeleteBlock, removeCustomProvider } from '../../lib/settingsActions'
import { DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL, getCustomProviderDefinition, resolveApiProfileModel, shouldReturnBase64, splitModelList, switchApiProfileProvider } from '../../providers/profileConfig'
import { builtinAdapters } from '../../providers/registry'
import type { ProviderAdapter } from '../../providers/types'
import { useStore } from '../../store'
import { DEFAULT_SETTINGS, normalizeSettings } from '../../store/settingsSchema'
import MarkdownRenderer from '../MarkdownRenderer'
import Select from '../Select'
import ApiProfileList from './ApiProfileList'
import ModelIdInput from './ModelIdInput'

const ADD_CUSTOM_PROVIDER_VALUE = ''

interface ApiSettingsTabProps {
  draft: AppSettings
  activeProfile: ApiProfile
  activeProfileLocked: boolean
  adapter: ProviderAdapter
  proxy: { available: boolean, locked: boolean, checked: boolean }
  timeoutInput: string
  setTimeoutInput: (value: string) => void
  showApiKey: boolean
  setShowApiKey: (value: boolean) => void
  updateActiveProfile: (patch: Partial<ApiProfile>, commit?: boolean) => void
  commitSettings: (next: AppSettings) => void
  onEditProvider: (provider: CustomProviderDefinition | null) => void
  onOpenModelList: () => void
  onCopyImportUrl: (profile: ApiProfile) => void
}

export default function ApiSettingsTab({
  draft, activeProfile, activeProfileLocked, adapter, proxy, timeoutInput, setTimeoutInput,
  showApiKey, setShowApiKey, updateActiveProfile, commitSettings, onEditProvider, onOpenModelList, onCopyImportUrl,
}: ApiSettingsTabProps) {
  const dismissPresetProvider = useStore((s) => s.dismissPresetProvider)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const activePresetDescription = getPresetProfileDescription(activeProfile.id)
  const { defaults, features, customProvider: activeCustomProvider } = adapter
  const apiProxyEnabled = proxy.available && proxy.checked
  const defaultModel = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : defaults.defaultModel(activeProfile.apiMode)
  const resolvedActiveProfile = resolveApiProfileModel(activeProfile, undefined, activeCustomProvider)
  const activeImageFamily = getImageModelFamily(resolvedActiveProfile)
  const supportsNativeTransparent = features.nativeTransparent(resolvedActiveProfile.model, activeProfile.apiMode)
  const isResponsesProfile = activeProfile.apiMode === 'responses'
  // 只有 GPT Image 2.6 及以上能输出 SVG，才需要填写编写 SVG 的文本模型
  const showSvgModel = !activeProfile.codexCli && (splitModelList(activeProfile.model).some(isGptImage26PlusModel)
    || isResponsesProfile && isGptImage26PlusModel(activeProfile.imageGenerationModel || DEFAULT_IMAGES_MODEL))

  const defaultProviderOrder = [...builtinAdapters.keys(), ...draft.customProviders.map((p) => p.id)]
  const providerOrder = draft.providerOrder || defaultProviderOrder

  const unorderedProviderOptions = [
    ...Array.from(builtinAdapters.values(), (adapter) => ({ label: adapter.label, value: adapter.id, draggable: true })),
    ...draft.customProviders.map((provider) => {
      const actions = [
        ...(!presetConfigOnly && !isPresetProviderLocked(provider.id) ? [{ label: '编辑', onClick: () => onEditProvider(provider) }] : []),
        ...(!presetConfigOnly && !isPresetProviderDeletionPrevented(provider.id, draft.profiles) ? [{
          label: '删除',
          variant: 'danger' as const,
          onClick: () => confirmDeleteCustomProvider(provider),
        }] : []),
      ]
      return {
        label: provider.name,
        value: provider.id,
        draggable: true,
        actions: actions.length ? actions : undefined,
      }
    }),
  ]

  const providerOptions = [
    ...(!presetConfigOnly && !activeProfileLocked
      ? [{ label: '创建自定义服务商', value: ADD_CUSTOM_PROVIDER_VALUE, variant: 'action' as const }]
      : []),
    ...unorderedProviderOptions.sort((a, b) => {
      const aIndex = providerOrder.indexOf(String(a.value))
      const bIndex = providerOrder.indexOf(String(b.value))
      const validA = aIndex !== -1 ? aIndex : defaultProviderOrder.indexOf(String(a.value))
      const validB = bIndex !== -1 ? bIndex : defaultProviderOrder.indexOf(String(b.value))
      return validA - validB
    })
  ]

  const commitTimeout = () => {
    if (activeProfileLocked || !features.openAICompatible) return
    const nextTimeout = Number(timeoutInput)
    const normalizedTimeout =
      timeoutInput.trim() === '' ? DEFAULT_SETTINGS.timeout : Number.isNaN(nextTimeout) ? activeProfile.timeout : nextTimeout
    setTimeoutInput(String(normalizedTimeout))
    updateActiveProfile({ timeout: normalizedTimeout }, true)
  }

  const handleProviderReorder = (sourceValue: string | number, targetValue: string | number, position: 'before' | 'after' | null) => {
    const sourceIndex = providerOrder.indexOf(String(sourceValue))
    const targetIndex = providerOrder.indexOf(String(targetValue))
    if (sourceIndex < 0 || targetIndex < 0) return

    const newOrder = [...providerOrder]
    const [removed] = newOrder.splice(sourceIndex, 1)

    let newTargetIndex = targetIndex
    if (position === 'after') newTargetIndex++
    if (sourceIndex < targetIndex) newTargetIndex--

    newOrder.splice(newTargetIndex, 0, removed)

    const nextDraft = normalizeSettings({ ...draft, providerOrder: newOrder })
    commitSettings(nextDraft)
  }

  const handleProviderTypeChange = (value: string | number) => {
    if (presetConfigOnly || activeProfileLocked) return
    if (value === ADD_CUSTOM_PROVIDER_VALUE) {
      onEditProvider(null)
      return
    }

    const provider = String(value) as ApiProfile['provider']
    const customProvider = getCustomProviderDefinition(draft, provider) ?? undefined
    updateActiveProfile(switchApiProfileProvider(activeProfile, provider, customProvider), true)
  }

  function confirmDeleteCustomProvider(provider: CustomProviderDefinition) {
    if (presetConfigOnly || isPresetProviderDeletionPrevented(provider.id, draft.profiles)) return
    setConfirmDialog({
      title: '删除服务商',
      message: `确定要删除自定义服务商「${provider.name}」吗？正在使用它的配置会切回 OpenAI 兼容接口。`,
      action: () => deleteCustomProvider(provider),
    })
  }

  function deleteCustomProvider(provider: CustomProviderDefinition) {
    if (getCustomProviderDeleteBlock(draft, provider.id)) return
    if (isPresetProvider(provider.id)) dismissPresetProvider(provider.id)
    commitSettings(removeCustomProvider(draft, provider.id))
    showToast('服务商已删除', 'success')
  }

  return (
    <div className="space-y-4">
      <div>
        <ApiProfileList
          draft={draft}
          activeProfile={activeProfile}
          commitSettings={commitSettings}
          onCopyImportUrl={onCopyImportUrl}
        />
        {activePresetDescription && (
          <div data-selectable-text className="mt-2.5 flex items-start gap-3 rounded-xl border border-transparent bg-black/[0.04] px-3.5 py-3 text-sm leading-6 text-gray-600 dark:bg-white/[0.06] dark:text-gray-300">
            <svg className="mt-0.5 h-5 w-5 shrink-0 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <MarkdownRenderer content={activePresetDescription} className="min-w-0 flex-1" />
          </div>
        )}
        {!presetConfigOnly && !activeProfileLocked && (
          <div className="mt-4 block">
            <div className="mb-1 flex items-center justify-between">
              <span className="block text-sm text-gray-600 dark:text-gray-300">在输入框模型列表中展示</span>
              <button
                type="button"
                onClick={() => updateActiveProfile({ showInModelList: !activeProfile.showInModelList || undefined }, true)}
                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${activeProfile.showInModelList ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}`}
                role="switch"
                aria-checked={Boolean(activeProfile.showInModelList)}
                aria-label="在输入框模型列表中展示"
              >
                <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${activeProfile.showInModelList ? 'translate-x-[14px]' : 'translate-x-[2px]'}`} />
              </button>
            </div>
            <div data-selectable-text className="text-xs text-gray-500 dark:text-gray-500">
              开启后，此配置及其模型会出现在首页输入框的模型列表中，可直接切换模型和配置。
            </div>
          </div>
        )}
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">配置名称</span>
        <input
          aria-label="配置名称"
          value={activeProfile.name}
          onChange={(e) => updateActiveProfile({ name: e.target.value })}
          onBlur={(e) => updateActiveProfile({ name: e.target.value }, true)}
          type="text"
          disabled={activeProfileLocked}
          className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">服务商类型</span>
        <Select
          value={activeProfile.provider}
          onChange={handleProviderTypeChange}
          onReorder={handleProviderReorder}
          options={providerOptions}
          disabled={presetConfigOnly || activeProfileLocked}
          className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
        />
      </div>

      <div className="block">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="block text-sm text-gray-600 dark:text-gray-300">API URL</span>
        </div>
        <input
          aria-label="API URL"
          value={activeProfile.baseUrl}
          onChange={(e) => updateActiveProfile({ baseUrl: e.target.value })}
          onBlur={(e) => updateActiveProfile({ baseUrl: e.target.value }, true)}
          type="text"
          disabled={apiProxyEnabled || activeProfileLocked}
          placeholder={activeProfile.provider === 'new-api' ? 'https://newapi.example.com' : defaults.baseUrl}
          className={`w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50 ${apiProxyEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        />
        <div data-selectable-text className="mt-1.5 min-h-[22px] flex items-center text-xs leading-6 text-gray-500 dark:text-gray-500">
          {apiProxyEnabled ? (
            <span className="text-yellow-600 dark:text-yellow-500">已开启代理，实际请求目标由部署端决定，此处设置被忽略。</span>
          ) : activeProfile.provider === 'new-api' ? (
            <span>填写 New API 站点地址，末尾的 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">/v1</code>、<code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">/v1beta</code> 等后缀会自动去除。</span>
          ) : activeProfile.provider === 'fal' ? (
            <span>默认使用 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">{defaults.baseUrl}</code>；填写自定义地址时将作为 fal.ai 代理 URL。</span>
          ) : defaults.apiVersion !== 'v1' ? (
            <span>末尾带 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">/</code> 时直接使用该地址拼接接口，不补 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">/{defaults.apiVersion}</code> 前缀；可通过配置分享链接导入。</span>
          ) : (
            <span>末尾带 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">/</code> 时直接使用该地址拼接接口，不补 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">/v1</code> 前缀；支持通过链接参数导入：<code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">?apiUrl=</code>。</span>
          )}
        </div>
      </div>

      {proxy.available && (
        <div className="block">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="block text-sm text-gray-600 dark:text-gray-300">API 代理</span>
            <button
              type="button"
              onClick={() => {
                if (!proxy.locked && !activeProfileLocked) updateActiveProfile({ apiProxy: !activeProfile.apiProxy }, true)
              }}
              disabled={proxy.locked || activeProfileLocked}
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${proxy.checked ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'} ${proxy.locked ? 'cursor-not-allowed opacity-70' : ''}`}
              role="switch"
              aria-checked={proxy.checked}
              aria-label="API 代理"
            >
              <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${proxy.checked ? 'translate-x-[14px]' : 'translate-x-[2px]'}`} />
            </button>
          </div>
          <div data-selectable-text className="text-xs text-gray-500 dark:text-gray-500">
            {proxy.locked ? '部署端已锁定代理开启，请求经服务器转发到上游 API，上方 URL 设置将失效。' : '开启后请求经服务器转发到上游 API，可绕过浏览器跨域限制，上方 URL 设置将失效。'}
          </div>
        </div>
      )}

      <div className="block">
        <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">API Key</span>
        <div className="relative">
          <input
            value={activeProfile.apiKey}
            onChange={(e) => updateActiveProfile({ apiKey: e.target.value })}
            onBlur={(e) => updateActiveProfile({ apiKey: e.target.value }, true)}
            type={showApiKey ? 'text' : 'password'}
            placeholder={defaults.apiKeyPlaceholder ?? 'sk-...'}
            className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 pr-10 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
          />
          <button
            type="button"
            onClick={() => setShowApiKey(!showApiKey)}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600 transition-colors"
            tabIndex={-1}
          >
            {showApiKey ? (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                <line x1="1" y1="1" x2="23" y2="23" />
              </svg>
            )}
          </button>
        </div>
        <div data-selectable-text className="mt-1.5 text-xs leading-6 text-gray-500 dark:text-gray-500">
          支持通过链接参数导入：<code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">?apiKey=</code>
        </div>
      </div>

      {features.apiModes.includes('responses') && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">API 接口</span>
          <Select
            value={activeProfile.apiMode ?? DEFAULT_SETTINGS.apiMode}
            onChange={(value) => {
              const apiMode = value as AppSettings['apiMode']
              updateActiveProfile({ apiMode }, true)
            }}
            options={[
              { label: 'Images API (/v1/images)', value: 'images' },
              { label: 'Responses API (/v1/responses)', value: 'responses' },
            ]}
            disabled={activeProfileLocked}
            className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
          />
        <div data-selectable-text className="mt-1.5 text-xs leading-6 text-gray-500 dark:text-gray-500">
            Images API 直接请求图像模型；Responses API 由文本模型调用图像生成工具。{activeProfile.provider === 'new-api' ? '此选项用于 GPT Image，Gemini、Grok 和 Seedream 直接调用各自的原生图像接口。' : ''}支持通过链接参数导入：<code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">?apiMode=images</code> 或 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">?apiMode=responses</code>。
          </div>
        </div>
      )}

      <div className="block">
        <div className="mb-1.5 flex items-center justify-between gap-3 text-sm text-gray-600 dark:text-gray-300">
          <span>{isResponsesProfile && activeProfile.provider !== 'new-api' ? '文本模型 ID' : '模型 ID'}</span>
          {features.modelList && (
            <button type="button" disabled={activeProfileLocked} onClick={(event) => {
              event.currentTarget.focus()
              onOpenModelList()
            }}
              className="text-xs text-blue-500 hover:text-blue-600 disabled:opacity-50">获取模型列表</button>
          )}
        </div>
        <ModelIdInput
          key={`${activeProfile.id}-model`}
          aria-label={isResponsesProfile && activeProfile.provider !== 'new-api' ? '文本模型 ID' : '模型 ID'}
          value={activeProfile.model}
          onChange={(value) => updateActiveProfile({ model: value })}
          onBlur={(value) => updateActiveProfile({ model: value }, true)}
          disabled={activeProfileLocked}
          placeholder={defaultModel}
        />
        <div data-selectable-text className="mt-1.5 text-xs leading-6 text-gray-500 dark:text-gray-500">
          {activeProfile.provider === 'fal' ? (
            <MarkdownRenderer
              content="支持 [GPT Image](https://fal.ai/explore/search?q=gpt-image)、[Gemini（Nano Banana）](https://fal.ai/explore/search?q=nano-banana)、[Grok](https://fal.ai/explore/search?q=grok-imagine-image) 和 [Seedream 5.5](https://fal.ai/explore/search?q=seedream)，点击模型名称查看相关模型 ID，添加参考图后自动使用编辑接口。"
              className="!text-xs !leading-6"
            />
          ) : activeProfile.provider === 'new-api' && isResponsesProfile ? (
            <>填写用于调用图像工具的文本模型（如 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">{DEFAULT_RESPONSES_MODEL}</code>），也可同时填入 GPT Image、Gemini、Grok 和 Seedream 5.5 图像模型。</>
          ) : !features.openAICompatible ? (
            <>图像模型，例如 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">{defaultModel}</code>。</>
          ) : activeCustomProvider ? (
            <>当前使用 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">{activeCustomProvider.name}</code>。</>
          ) : isResponsesProfile ? (
            <>填写用于调用图像工具的文本模型，例如 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">{DEFAULT_RESPONSES_MODEL}</code>。</>
          ) : (
            <>支持 GPT Image、Gemini、Grok 和 Seedream 5.5 图像模型。</>
          )}
          多个模型以逗号分隔，可在首页的模型参数中切换。
          {features.apiModes.includes('responses') && (
            <>支持通过链接参数导入：<code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">?model=</code>。</>
          )}
        </div>
      </div>

      {isResponsesProfile && (
        <div className="block">
          <div className="mb-1.5 flex items-center justify-between gap-3">
            <span className="block text-sm text-gray-600 dark:text-gray-300">推理强度</span>
            <div className="w-28 shrink-0">
              <Select
                value={activeProfile.reasoningEffort ?? ''}
                onChange={(value) => updateActiveProfile({ reasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                options={[
                  { label: '默认', value: '' },
                  ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                ]}
                disabled={activeProfileLocked}
                className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
              />
            </div>
          </div>
          <div data-selectable-text className="mt-1.5 text-xs leading-6 text-gray-500 dark:text-gray-500">
            文本模型的思考深度，档位越高耗时越长，有助于 Agent 模式完成复杂任务。并非所有模型都支持全部档位，调用图像生成工具时不支持 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">minimal</code>。支持通过链接参数导入：<code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">?reasoningEffort=</code>。
          </div>
        </div>
      )}

      {isResponsesProfile && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">图像模型 ID</span>
          <input
            aria-label="图像模型 ID"
            value={activeProfile.imageGenerationModel ?? ''}
            onChange={(e) => updateActiveProfile({ imageGenerationModel: e.target.value })}
            onBlur={(e) => updateActiveProfile({ imageGenerationModel: e.target.value }, true)}
            type="text"
            disabled={activeProfileLocked}
            placeholder="留空使用接口默认值"
            className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-6 text-gray-500 dark:text-gray-500">
            <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">image_generation</code> 工具实际出图的 GPT Image 模型，复杂度和输出格式由此模型决定。留空使用接口默认模型，例如 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">{DEFAULT_IMAGES_MODEL}</code>。支持通过链接参数导入：<code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">?imageGenerationModel=</code>。
          </div>
        </div>
      )}

      {showSvgModel && (
        <div className="space-y-3">
          <div className="block">
            <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">SVG 编写模型 ID</span>
            <input
              aria-label="SVG 编写模型 ID"
              value={activeProfile.svgModel ?? ''}
              onChange={(e) => updateActiveProfile({ svgModel: e.target.value })}
              onBlur={(e) => updateActiveProfile({ svgModel: e.target.value.trim() || undefined }, true)}
              type="text"
              disabled={activeProfileLocked}
              placeholder={!features.supportsSvgOptions ? '留空使用接口默认模型' : isResponsesProfile ? '留空使用 Responses 模型' : DEFAULT_SVG_MODEL}
              className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
            />
            <div data-selectable-text className="mt-1.5 text-xs leading-6 text-gray-500 dark:text-gray-500">
              {!features.supportsSvgOptions
                ? '输出 SVG 时，图像模型先生成位图，再由文本模型转换为矢量图。'
                : <>输出 SVG 时，图像模型先生成位图，再由该文本模型编写 SVG，其 token 用量另行计费。{isResponsesProfile
                  ? '留空时不指定 SVG 编写模型，由接口使用 Responses 模型或默认编写模型。'
                  : <>留空时使用 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">{DEFAULT_SVG_MODEL}</code>。</>}</>}
            </div>
          </div>
          {features.supportsSvgOptions && (
            <div className="block">
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="block text-sm text-gray-600 dark:text-gray-300">SVG 推理强度</span>
                <div className="w-28 shrink-0">
                  <Select
                    value={activeProfile.svgReasoningEffort ?? ''}
                    onChange={(value) => updateActiveProfile({ svgReasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                    options={[
                      { label: '默认', value: '' },
                      ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                    ]}
                    disabled={activeProfileLocked}
                    className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
                  />
                </div>
              </div>
              <div data-selectable-text className="text-xs leading-6 text-gray-500 dark:text-gray-500">
                SVG 编写模型的思考深度，档位越高耗时越长，有助于完成复杂任务。并非所有模型都支持全部档位，默认使用模型自身设置。
              </div>
            </div>
          )}
        </div>
      )}

      {features.streaming && !activeImageFamily && (
        <div className="block space-y-3">
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <span className="block text-sm text-gray-600 dark:text-gray-300">流式传输</span>
              <button
                type="button"
                onClick={() => updateActiveProfile({ streamImages: !activeProfile.streamImages }, true)}
                disabled={activeProfileLocked}
                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${activeProfile.streamImages ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}`}
                role="switch"
                aria-checked={!!activeProfile.streamImages}
                aria-label="流式传输"
              >
                <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${activeProfile.streamImages ? 'translate-x-[14px]' : 'translate-x-[2px]'}`} />
              </button>
            </div>
            <div data-selectable-text className="text-xs text-gray-500 dark:text-gray-500">
              开启后请求以流式传输，仅 Responses API 默认开启，手动设置后不随地址变化。并非所有服务商和网关都支持此功能。官方接口在流式模式下不发送心跳，Images API 需要配合请求中间步骤图像来维持连接，避免超时断开，且仅支持单图流式传输，因此数量大于 1 时会将多图生成拆分为并发单图。GIF 仅在 Responses API 下流式返回任务状态和最终结果，不请求中间图；SVG 不启用流式。
            </div>
          </div>
          <div className={`block ${activeProfile.streamImages ? '' : 'opacity-60'}`}>
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <span className="block text-sm text-gray-600 dark:text-gray-300">请求中间步骤图像数</span>
              <div className="w-28 shrink-0">
                <Select
                  value={normalizeStreamPartialImages(activeProfile.streamPartialImages)}
                  onChange={(value) => updateActiveProfile({ streamPartialImages: normalizeStreamPartialImages(value) }, true)}
                  disabled={!activeProfile.streamImages || activeProfileLocked}
                  options={[
                    { label: '0，不请求', value: 0 },
                    { label: '1 张', value: 1 },
                    { label: '2 张', value: 2 },
                    { label: '3 张', value: 3 },
                  ]}
                  className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
                />
              </div>
            </div>
            <div data-selectable-text className="text-xs leading-6 text-gray-500 dark:text-gray-500">
              对应 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">partial_images</code> 参数（0-3）。建议设为 2 或 3 以避免长时间生成时连接超时断开。实际返回的每张中间图像会产生少量额外计费。设为 0 时不请求中间步骤图像，连接可能因无数据传输而被断开。
            </div>
          </div>
        </div>
      )}

      <div className="block">
        <div className="mb-1.5 flex items-center justify-between gap-3">
          <span className="block text-sm text-gray-600 dark:text-gray-300">透明背景实现方式</span>
          <div className="w-28 shrink-0">
            <Select
              value={resolvedActiveProfile.transparentBackgroundMethod}
              onChange={(value) => updateActiveProfile({ transparentBackgroundMethod: value as ApiProfile['transparentBackgroundMethod'] }, true)}
              options={[
                { label: 'API 原生', value: 'api' },
                { label: '本地后处理', value: 'local' },
              ]}
              disabled={activeProfileLocked || !supportsNativeTransparent}
              className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
            />
          </div>
        </div>
        <div data-selectable-text className="text-xs leading-6 text-gray-500 dark:text-gray-500">
          {supportsNativeTransparent
            ? `API 原生会请求接口直接生成透明背景，需当前接口支持；本地后处理会生成纯色背景并在${isTauri ? '本地' : '浏览器中'}去除。`
            : activeImageFamily ? '当前图像模型使用本地后处理生成透明背景。' : <>当前自定义服务商 Manifest 未映射 <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-white/[0.06]">$params.background</code>，无法使用 API 原生透明背景。</>}
        </div>
      </div>

      {features.responseFormatB64Json && !(activeProfile.provider === 'new-api' && (activeImageFamily === 'gemini' || resolvedActiveProfile.apiMode === 'responses')) && (
        <div className="block">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="block text-sm text-gray-600 dark:text-gray-300">返回 Base64 图片数据</span>
            <button
              type="button"
              onClick={() => updateActiveProfile({ responseFormatB64Json: !shouldReturnBase64(activeProfile) }, true)}
              disabled={activeProfileLocked}
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${shouldReturnBase64(activeProfile) ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}`}
              role="switch"
              aria-checked={shouldReturnBase64(activeProfile)}
              aria-label="返回 Base64 图片数据"
            >
              <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${shouldReturnBase64(activeProfile) ? 'translate-x-[14px]' : 'translate-x-[2px]'}`} />
            </button>
          </div>
          <div data-selectable-text className="text-xs leading-6 text-gray-500 dark:text-gray-500">
            开启后在请求体中追加 <code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">response_format: b64_json</code>，使接口直接返回 Base64 编码的图片数据而非 URL。{!isTauri && '由于跨域限制，网页版使用 xAI、字节跳动官方 API URL 时默认开启，手动设置后不随地址变化。'}并非所有服务商和网关都支持此功能。
          </div>
        </div>
      )}

      {features.codexCli && !activeImageFamily && (
        <div className="block">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="block text-sm text-gray-600 dark:text-gray-300">Codex CLI 兼容模式</span>
            <button
              type="button"
              onClick={() => updateActiveProfile({ codexCli: !activeProfile.codexCli }, true)}
              disabled={activeProfileLocked}
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${activeProfile.codexCli ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}`}
              role="switch"
              aria-checked={activeProfile.codexCli}
              aria-label="Codex CLI 兼容模式"
            >
              <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${activeProfile.codexCli ? 'translate-x-[14px]' : 'translate-x-[2px]'}`} />
            </button>
          </div>
          <div data-selectable-text className="text-xs leading-6 text-gray-500 dark:text-gray-500">
            开启后应用 Codex CLI 实际支持的参数。支持通过链接参数导入：<code className="bg-gray-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">codexCli=true</code>。
          </div>
        </div>
      )}

      {!features.optionalBaseUrl && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-gray-600 dark:text-gray-300">请求超时 (秒)</span>
          <input
            aria-label="请求超时 (秒)"
            value={timeoutInput}
            onChange={(e) => setTimeoutInput(e.target.value)}
            onBlur={commitTimeout}
            type="number"
            disabled={activeProfileLocked}
            min={10}
            max={600}
            className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
          />
        </div>
      )}
    </div>
  )
}
