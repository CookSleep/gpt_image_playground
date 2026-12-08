import {
  DEFAULT_AGENT_MAX_TOOL_ROUNDS,
  type AgentApiConfigMode,
  type ApiProfile,
  type AppSettings,
} from '../../types'
import { getEffectiveImageGenerationModel } from '../../domain/image'
import { isApiProxyAvailable, isApiProxyLocked, readClientDevProxyConfig } from '../../lib/devProxy'
import { getPresetProfileIds, isPresetConfigOnlyEnabled, isPresetAgentFieldLocked } from '../../lib/presetConfig'
import { DEFAULT_RESPONSES_MODEL, getApiProviderLabel, isAgentTextApiProfile } from '../../providers/profileConfig'
import { findProviderAdapter } from '../../providers/registry'
import { resolveAgentProfile } from '../../store/settingsSchema'
import { BoundedNumberInput } from '../BoundedNumberInput'
import Select from '../Select'
import { Switch } from '../Switch'
import { SETTING_NUMBER_SM_CLASS, SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'

interface AgentSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AgentSettingsTab({
  draft,
  commitSettings,
}: AgentSettingsTabProps) {
  const apiProxyConfig = readClientDevProxyConfig()
  const apiProxyAvailable = isApiProxyAvailable(apiProxyConfig)
  const apiProxyLocked = isApiProxyLocked(apiProxyConfig)
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const presetProfileIds = getPresetProfileIds()
  const agentProfiles = draft.profiles
    .filter((profile) => {
      if (presetConfigOnly && !presetProfileIds.has(profile.id)) return false
      if (!profile.apiKey.trim()) return false
      const features = findProviderAdapter(draft, profile.provider)?.features
      if (profile.baseUrl.trim() || features?.optionalBaseUrl) return true
      return apiProxyAvailable && features?.apiProxy && (apiProxyLocked || profile.apiProxy)
    })
  const getTextProfilesForMode = (mode: AgentApiConfigMode) => agentProfiles.filter((profile) => isAgentTextApiProfile(profile, mode))
  const getEffectiveTextModel = (profile: ApiProfile, mode: AgentApiConfigMode) =>
    resolveAgentProfile(draft, profile, 'text', mode).model || DEFAULT_RESPONSES_MODEL
  const getEffectiveImageModel = (profile: ApiProfile) => {
    const resolved = resolveAgentProfile(draft, profile, 'image', 'hybrid')
    return getEffectiveImageGenerationModel(resolved) || resolved.model
  }
  const agentTextProfiles = getTextProfilesForMode(draft.agentApiConfigMode)
  const selectedAgentTextProfile = agentTextProfiles.find((profile) => profile.id === draft.agentTextProfileId)
    ?? null
  const selectedAgentImageProfile = agentProfiles.find((profile) => profile.id === draft.agentImageProfileId)
    ?? null
  const agentTextProfileOptions = agentTextProfiles.map((profile) => ({
    label: `${profile.name} · ${getApiProviderLabel(draft, profile.provider)} · ${getEffectiveTextModel(profile, draft.agentApiConfigMode)}`,
    value: profile.id,
  }))
  const agentImageProfileOptions = agentProfiles.map((profile) => ({
    label: `${profile.name} · ${getApiProviderLabel(draft, profile.provider)} · ${getEffectiveImageModel(profile)}`,
    value: profile.id,
  }))

  const updateAgentApiConfigMode = (mode: AgentApiConfigMode) => {
    const nextTextProfiles = getTextProfilesForMode(mode)
    const currentTextProfile = nextTextProfiles.find((profile) => profile.id === draft.agentTextProfileId)
    commitSettings({
      ...draft,
      agentApiConfigMode: mode,
      agentTextProfileId: mode !== 'off'
        ? currentTextProfile?.id
          ?? nextTextProfiles.find((profile) => profile.id === draft.activeProfileId)?.id
          ?? nextTextProfiles[0]?.id
          ?? null
        : draft.agentTextProfileId,
      agentImageProfileId: mode === 'hybrid'
        ? selectedAgentImageProfile?.id
          ?? agentProfiles.find((profile) => profile.id === draft.activeProfileId)?.id
          ?? agentProfiles[0]?.id
          ?? null
        : draft.agentImageProfileId,
    })
  }

  return (
    <div className="space-y-4">
      <SettingRow
        label="使用独立的 API 配置"
        control={(
          <div className="w-20 shrink-0">
            <Select
              value={draft.agentApiConfigMode}
              disabled={isPresetAgentFieldLocked('apiConfigMode')}
              onChange={(value) => updateAgentApiConfigMode(value as AgentApiConfigMode)}
              options={[
                { label: '关闭', value: 'off' },
                { label: '原生', value: 'native' },
                { label: '混合', value: 'hybrid' },
              ]}
              className={SETTING_SELECT_SM_CLASS}
            />
          </div>
        )}
        description={(
          <div className="space-y-1">
            {(['apiConfigMode', 'textProfileId', 'imageProfileId'] as const).some(isPresetAgentFieldLocked) && (
              <div>部分选项由部署配置锁定。</div>
            )}
            <div>当前配置不支持原生 Agent 时，可切换为「混合」模式，由文本模型驱动任意图像模型。</div>
            <div>原生：使用 Responses API 配置，通过 <code className="inline-code text-[10px]">image_generation</code> 工具生成图片。</div>
            <div>混合：文本模型与图像模型分开配置，文本模型通过自定义工具调用任意图像模型。</div>
          </div>
        )}
      />

      {draft.agentApiConfigMode !== 'off' && (
        <>
          <SettingRow
            label="文本模型 API 配置"
            control={(
              <div className="w-40 shrink-0">
                {agentTextProfileOptions.length > 0 ? (
                  <Select
                    value={selectedAgentTextProfile?.id ?? '请选择配置'}
                    disabled={isPresetAgentFieldLocked('textProfileId')}
                    onChange={(value) => commitSettings({ ...draft, agentTextProfileId: String(value) })}
                    options={agentTextProfileOptions}
                    showValueTooltips
                    className={SETTING_SELECT_SM_CLASS}
                  />
                ) : (
                  <div className="w-full rounded-xl border border-transparent bg-fill px-3 py-1.5 text-center text-xs text-fg-body transition-all duration-200">
                    没有可用配置
                  </div>
                )}
              </div>
            )}
            description={draft.agentApiConfigMode === 'hybrid'
              ? '用于对话和调用工具，支持 Responses API、Google 或 New API 的文本模型配置。'
              : '用于对话和调用工具，仅支持 Responses API 配置。'}
          />

          {draft.agentApiConfigMode === 'hybrid' && (
            <SettingRow
              label="图像模型 API 配置"
              control={(
                <div className="w-40 shrink-0">
                  {agentImageProfileOptions.length > 0 ? (
                    <Select
                      value={selectedAgentImageProfile?.id ?? '请选择配置'}
                      disabled={isPresetAgentFieldLocked('imageProfileId')}
                      onChange={(value) => commitSettings({ ...draft, agentImageProfileId: String(value) })}
                      options={agentImageProfileOptions}
                      showValueTooltips
                      className={SETTING_SELECT_SM_CLASS}
                    />
                  ) : (
                    <div className="w-full rounded-xl border border-transparent bg-fill px-3 py-1.5 text-center text-xs text-fg-body transition-all duration-200">
                      没有可用配置
                    </div>
                  )}
                </div>
              )}
              description="用于生成图像，支持所有类型的 API 配置。"
            />
          )}
        </>
      )}

      <SettingRow
        label="最大工具调用轮数"
        control={(
          <div className="w-20 shrink-0">
            <BoundedNumberInput
              label="最大工具调用轮数"
              value={draft.agentMaxToolRounds}
              min={1}
              max={50}
              emptyValue={DEFAULT_AGENT_MAX_TOOL_ROUNDS}
              onCommit={(agentMaxToolRounds) => commitSettings({ ...draft, agentMaxToolRounds })}
              className={SETTING_NUMBER_SM_CLASS}
            />
          </div>
        )}
        description={`默认 ${DEFAULT_AGENT_MAX_TOOL_ROUNDS}。用于限制 Agent 连续调用工具时的最大轮数，防止无限循环。`}
      />

      <SettingRow
        label="网络搜索"
        control={(
          <Switch
            checked={draft.agentWebSearch}
            onChange={(checked) => commitSettings({ ...draft, agentWebSearch: checked })}
            label="网络搜索"
          />
        )}
        description="允许 Agent 搜索互联网或读取网页内容（需所用模型和接口支持）；可能产生额外计费。"
      />
    </div>
  )
}
