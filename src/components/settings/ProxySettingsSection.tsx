import { useEffect, useState } from 'react'
import { getCachedProxySetting, getProxySetting, setProxySetting, type ProxyMode, type ProxySetting } from '../../lib/networkProxy'
import { PasswordInput } from '../PasswordInput'
import Select from '../Select'
import { SETTING_INPUT_CLASS, SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS } from './settingFields'
import { t, useLanguage } from '../../lib/i18n'

/** 仅客户端：API 请求和应用内更新使用的网络代理 */
export default function ProxySettingsSection() {
  useLanguage()
  // 启动时已预先读取，通常首次渲染就有值
  const [saved, setSaved] = useState(getCachedProxySetting)
  // 选择“自定义”后先显示地址输入框，填写有效地址后才保存并生效
  const [mode, setMode] = useState<ProxyMode>(() => saved?.mode ?? 'system')
  const [url, setUrl] = useState(() => saved?.url ?? '')
  const [error, setError] = useState('')
  // 自定义地址保存失败时下拉框回到生效中的模式，地址输入框仍保留以便修改
  const [editing, setEditing] = useState(false)
  const showInput = mode === 'custom' || editing
  // 地址中带用户名和密码时默认隐藏
  const hasAuth = url.includes('@')

  useEffect(() => {
    if (saved) return
    getProxySetting()
      .then((setting) => {
        setSaved(setting)
        setMode(setting.mode)
        setUrl(setting.url)
      })
      .catch((err) => {
        console.error('读取代理设置失败：', err)
        setError(typeof err === 'string' ? err : t('proxySettingsSection.couldNotReadProxySettings'))
      })
  }, [])

  const apply = async (next: ProxySetting) => {
    if (saved && next.mode === saved.mode && next.url.trim() === saved.url) return
    try {
      const setting = await setProxySetting(next)
      setSaved(setting)
      setUrl(setting.url)
      setError('')
      setEditing(false)
    } catch (err) {
      console.warn('保存代理设置失败：', err)
      setError(typeof err === 'string' ? err : t('proxySettingsSection.couldNotSaveProxySettings'))
      if (!saved || next.mode !== 'custom') return
      setMode(saved.mode)
      setEditing(true)
    }
  }

  const handleModeChange = (val: ProxyMode) => {
    setMode(val)
    setError('')
    setEditing(false)
    if (val === 'custom' && !url.trim()) return
    void apply({ mode: val, url })
  }

  return (
    <section className="space-y-4">
      <h4 className="text-sm font-bold text-fg">{t('proxySettingsSection.network')}</h4>
      <div className="block">
        <div className="mb-1 flex items-center justify-between gap-3">
          <span className="block min-w-0 text-sm text-fg-secondary">{t('proxySettingsSection.networkProxy')}</span>
          <div className={SETTING_SELECT_WRAPPER_CLASS}>
            <Select
              fitOptions
              value={mode}
              onChange={handleModeChange}
              disabled={!saved}
              options={[
                { label: t('common.followSystem'), value: 'system' },
                { label: t('proxySettingsSection.noProxy'), value: 'none' },
                { label: t('common.custom'), value: 'custom' },
              ]}
              className={SETTING_SELECT_SM_CLASS}
            />
          </div>
        </div>
        {showInput && (
          <div className="mt-2 mb-1">
            <PasswordInput
              value={url}
              onChange={(e) => {
                setUrl(e.target.value)
                setError('')
              }}
              onBlur={() => void apply({ mode: 'custom', url })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void apply({ mode: 'custom', url })
              }}
              maskable={hasAuth}
              showLabel={t('proxySettingsSection.showProxyUrl')}
              hideLabel={t('proxySettingsSection.hideProxyUrl')}
              spellCheck={false}
              placeholder="http://127.0.0.1:7890"
              aria-label={t('proxySettingsSection.proxyUrl')}
              className={SETTING_INPUT_CLASS}
            />
          </div>
        )}
        {error && <div data-selectable-text className="mb-1 text-xs text-tone-red">{error}</div>}
        <div data-selectable-text className="text-xs leading-relaxed text-fg-muted">
          {showInput
            ? t('proxySettingsSection.supportsHttpProxiesWithOptionalUsernameAnd')
            : mode === 'none'
              ? t('proxySettingsSection.apiRequestsAndInAppUpdatesConnect')
              : t('proxySettingsSection.proxyForApiRequestsAndInApp')}
        </div>
      </div>
    </section>
  )
}
