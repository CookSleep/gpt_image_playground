import type { AppSettings, LanguageMode } from '../../types'
import { t, useLanguage } from '../../lib/i18n'
import Select from '../Select'
import FontSettingField from './FontSettingField'
import { SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS, SettingRow } from './settingFields'

interface AppearanceSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AppearanceSettingsTab({ draft, commitSettings }: AppearanceSettingsTabProps) {
  useLanguage()

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.language')}</h4>
        <SettingRow
          label={t('appearanceSettingsTab.interfaceLanguage')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.language}
                onChange={(val) => commitSettings({ ...draft, language: val as LanguageMode })}
                options={[
                  { label: t('common.followSystem'), value: 'auto' },
                  { label: '简体中文', value: 'zh-CN' },
                  { label: 'English', value: 'en' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('appearanceSettingsTab.followSystemMatchesBrowserLanguage')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.color')}</h4>
        <SettingRow
          label={t('appearanceSettingsTab.colorMode')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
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
