import type { AppSettings } from '../../types'
import { setLanguage, t, useLanguage } from '../../lib/i18n'
import Select from '../Select'
import FontSettingField from './FontSettingField'
import { SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'

interface AppearanceSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AppearanceSettingsTab({ draft, commitSettings }: AppearanceSettingsTabProps) {
  const language = useLanguage()
  const languageLabel = t('appearanceSettingsTab.language')

  return (
    <div className="space-y-8">
      <SettingRow
        label={languageLabel}
        control={(
          <div className="w-36 shrink-0">
            <select
              aria-label={languageLabel}
              value={language}
              onChange={(event) => setLanguage(event.currentTarget.value === 'en' ? 'en' : 'zh-CN')}
              className={SETTING_SELECT_SM_CLASS}
            >
              <option value="zh-CN" lang="zh-CN">{t('appearanceSettingsTab.simplifiedChinese')}</option>
              <option value="en" lang="en">{t('appearanceSettingsTab.english')}</option>
            </select>
          </div>
        )}
      />
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.color')}</h4>
        <SettingRow
          label={t('appearanceSettingsTab.colorMode')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.colorMode}
                onChange={(val) => commitSettings({ ...draft, colorMode: val as AppSettings['colorMode'] })}
                options={[
                  { label: t('common.followSystem'), value: 'system' },
                  { label: t('appearanceSettingsTab.light'), value: 'light' },
                  { label: t('appearanceSettingsTab.dark'), value: 'dark' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('appearanceSettingsTab.followSystemSwitchesAutomaticallyWithYourDevice')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.fonts')}</h4>
        <FontSettingField
          slot="ui"
          label={t('appearanceSettingsTab.interfaceFont')}
          description={t('appearanceSettingsTab.theBuiltInFontIsHarmonyosSans')}
          mode={draft.uiFont}
          name={draft.uiFontName}
          onChange={(mode, name) => commitSettings({ ...draft, uiFont: mode, uiFontName: name })}
        />
        <FontSettingField
          slot="mono"
          label={t('appearanceSettingsTab.codeFont')}
          description={t('appearanceSettingsTab.codeBlocksUseMapleMonoNfCn')}
          mode={draft.monoFont}
          name={draft.monoFontName}
          onChange={(mode, name) => commitSettings({ ...draft, monoFont: mode, monoFontName: name })}
        />
      </section>
    </div>
  )
}
