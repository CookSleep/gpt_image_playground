import { useEffect, useState } from 'react'
import { getCachedProxySetting, getProxySetting, setProxySetting, type ProxyMode, type ProxySetting } from '../../lib/networkProxy'
import { PasswordInput } from '../PasswordInput'
import Select from '../Select'
import { SETTING_INPUT_CLASS, SETTING_SELECT_SM_CLASS } from './settingFields'

/** 仅客户端：API 请求和应用内更新使用的网络代理 */
export default function ProxySettingsSection() {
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
        setError(typeof err === 'string' ? err : '读取代理设置失败')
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
      setError(typeof err === 'string' ? err : '保存代理设置失败')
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
      <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">网络</h4>
      <div className="block">
        <div className="mb-1 flex items-center justify-between gap-3">
          <span className="block text-sm text-gray-600 dark:text-gray-300">网络代理</span>
          <div className="w-28 shrink-0">
            <Select
              value={mode}
              onChange={handleModeChange}
              disabled={!saved}
              options={[
                { label: '跟随系统', value: 'system' },
                { label: '不使用代理', value: 'none' },
                { label: '自定义', value: 'custom' },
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
              showLabel="显示代理地址"
              hideLabel="隐藏代理地址"
              spellCheck={false}
              placeholder="http://127.0.0.1:7890"
              aria-label="代理地址"
              className={SETTING_INPUT_CLASS}
            />
          </div>
        )}
        {error && <div data-selectable-text className="mb-1 text-xs text-red-500 dark:text-red-400">{error}</div>}
        <div data-selectable-text className="text-xs text-gray-500 dark:text-gray-500">
          {showInput
            ? '只支持 HTTP 代理，可带用户名和密码。本机地址始终直连。'
            : mode === 'none'
              ? 'API 请求和应用内更新不经过代理。'
              : 'API 请求和应用内更新使用的代理，修改后立即生效。系统使用自动配置脚本（PAC）时，请改为自定义并填写代理地址。'}
        </div>
      </div>
    </section>
  )
}
