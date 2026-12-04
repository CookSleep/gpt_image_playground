import type { AppSettings } from '../../types'
import Select from '../Select'
import FontSettingField from './FontSettingField'
import { SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'

interface AppearanceSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AppearanceSettingsTab({ draft, commitSettings }: AppearanceSettingsTabProps) {
  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">颜色</h4>
        <SettingRow
          label="颜色模式"
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.colorMode}
                onChange={(val) => commitSettings({ ...draft, colorMode: val as AppSettings['colorMode'] })}
                options={[
                  { label: '跟随系统', value: 'system' },
                  { label: '浅色', value: 'light' },
                  { label: '深色', value: 'dark' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description="选择“跟随系统”时，随系统的浅色或深色设置自动切换。"
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">字体</h4>
        <FontSettingField
          slot="ui"
          label="界面字体"
          description="内置字体为 HarmonyOS Sans SC；选择“系统字体”时使用系统默认的字体。"
          mode={draft.uiFont}
          name={draft.uiFontName}
          onChange={(mode, name) => commitSettings({ ...draft, uiFont: mode, uiFontName: name })}
        />
        <FontSettingField
          slot="mono"
          label="代码字体"
          description="内置字体为 Maple Mono NF CN，用于代码块。"
          mode={draft.monoFont}
          name={draft.monoFontName}
          onChange={(mode, name) => commitSettings({ ...draft, monoFont: mode, monoFontName: name })}
        />
      </section>
    </div>
  )
}
