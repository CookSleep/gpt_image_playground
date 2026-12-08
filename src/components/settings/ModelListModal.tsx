import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { useLongPress } from '../../hooks/useLongPress'
import type { ApiProfile, CustomProviderDefinition } from '../../types'
import { getUnsupportedModelReason, partitionSupportedModels } from '../../domain/image'
import { getProfileModelListCheckRole } from '../../lib/modelSupportHelpers'
import { splitModelList } from '../../providers/profileConfig'
import { createRequestTimeoutError } from '../../providers/imagePipeline'
import { fetchProviderModels } from '../../providers/registry'
import { useStore } from '../../store'
import { Checkbox } from '../Checkbox'
import { CloseIcon, SearchIcon } from '../icons'
import ViewportTooltip from '../ViewportTooltip'

interface Props {
  customProvider?: CustomProviderDefinition | null
  mapping?: CustomProviderDefinition['modelList']
  profile: ApiProfile
  onClose: () => void
  onSave: (models: string[]) => void
}

export default function ModelListModal({ profile, customProvider, mapping, onClose, onSave }: Props) {
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const [catalog, setCatalog] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [textMode, setTextMode] = useState(false)
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [hoveredModel, setHoveredModel] = useState<string | null>(null)
  const longPress = useLongPress()
  const modelRole = getProfileModelListCheckRole(profile)

  useEffect(() => {
    const controller = new AbortController()
    let closed = false
    const timer = setTimeout(() => controller.abort(createRequestTimeoutError(profile.timeout)), profile.timeout * 1000)
    setError('')
    fetchProviderModels(profile, profile.apiProxy, controller.signal, mapping).then((models) => {
      if (closed) return
      const { supported } = partitionSupportedModels(profile, models, { role: modelRole, customProvider })
      setCatalog(models)
      setDraft(supported.join('\n'))
    }).catch((err) => {
      if (closed) return
      const reason = controller.signal.reason ?? err
      console.warn('获取模型列表失败', reason)
      setError(reason instanceof Error ? reason.message : '获取模型列表失败')
    }).finally(() => clearTimeout(timer))
    return () => {
      closed = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [profile, customProvider, mapping, attempt, modelRole])

  useEffect(() => {
    setHoveredModel(null)
    longPress.cancel()
  }, [textMode, longPress.cancel])

  const selected = new Set(splitModelList(draft.replace(/[\r\n]+/g, ',')))
  const keyword = query.trim().toLowerCase()
  const matched = (catalog ?? []).filter((model) => model.toLowerCase().includes(keyword))
  // 不支持的模型统一排在所有受支持模型下方，各自保持原有相对顺序
  const { supported: visibleSupported, unsupported: visibleUnsupported } = partitionSupportedModels(profile, matched, { role: modelRole, customProvider })
  const changeSelection = (models: string[], checked: boolean) => {
    for (const model of models) {
      if (checked) {
        if (!getUnsupportedModelReason(profile, model, { role: modelRole, customProvider })) selected.add(model)
      } else {
        selected.delete(model)
      }
    }
    setDraft([...selected].join('\n'))
  }
  const handleSave = () => {
    const { supported, unsupported } = partitionSupportedModels(profile, [...selected], { role: modelRole, customProvider })
    if (!unsupported.length) {
      onSave(supported)
      return
    }
    setConfirmDialog({
      title: '包含不支持的模型',
      message: '以下模型在当前配置下不受支持，无法直接保存。',
      content: (
        <ul className="space-y-1.5 text-xs text-fg-secondary">
          {unsupported.map((item) => (
            <li key={item.model} className="rounded-xl bg-fill px-3 py-2 break-all">
              <div className="font-mono font-medium text-fg">{item.model}</div>
              <div className="mt-0.5 text-fg-muted">{item.reason}</div>
            </li>
          ))}
        </ul>
      ),
      buttons: [
        {
          label: '返回修改',
          tone: supported.length ? 'secondary' : 'primary',
          action: () => {},
        },
        ...(supported.length ? [{
          label: '移除不支持的模型并保存',
          tone: 'primary' as const,
          action: () => onSave(supported),
        }] : []),
      ],
    })
  }
  const bulkButton = 'rounded-md px-2 py-1.5 text-xs font-medium text-fg-secondary hover:bg-fill-hover'
  const layer = useDialogLayer(onClose)
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="获取模型列表" data-no-drag-select
      className="modal-shell"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div onClick={(e) => e.stopPropagation()}
        className="relative z-10 flex max-h-[85dvh] w-full max-w-lg flex-col gap-3 modal-panel p-5 text-fg-body animate-confirm-in">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-fg">获取模型列表</h3>
          <button aria-label="关闭" onClick={onClose} className="modal-close"><CloseIcon className="h-5 w-5" /></button>
        </div>
        {error ? (
          <div role="alert" className="custom-scrollbar overflow-auto break-words text-sm">
            {error} <button className="text-blue-500" onClick={() => setAttempt(attempt + 1)}>重试</button>
          </div>
        ) : catalog === null ? <p role="status" className="text-sm">正在获取模型列表…</p> : (
          <>
            <div className="flex shrink-0 gap-5 border-b border-line">
              {['卡片列表', '文本列表'].map((label, i) => (
                <button key={label} aria-pressed={textMode === Boolean(i)} onClick={() => {
                  if (textMode && i === 0) {
                    const models = [...selected]
                    setCatalog([...new Set([...catalog, ...models])])
                    setDraft(partitionSupportedModels(profile, models, { role: modelRole, customProvider }).supported.join('\n'))
                  }
                  setTextMode(i === 1)
                }}
                  className="-mb-px border-b-2 border-transparent pb-2 text-sm font-medium text-fg-muted hover:text-fg aria-pressed:border-blue-500 aria-pressed:text-tone-blue">{label}</button>
              ))}
            </div>
            {textMode ? (
              <textarea aria-label="模型列表" placeholder="每行一个模型 ID" spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)}
                className="custom-scrollbar ios-rounded-scroll-fix [scrollbar-gutter:stable] h-[22rem] min-h-0 resize-none overflow-y-auto rounded-xl border border-line bg-transparent px-3.5 py-3 font-mono text-xs leading-relaxed focus:border-blue-400 focus:outline-none dark:focus:border-blue-400" />
            ) : (
              <div className="flex h-[22rem] min-h-0 flex-col gap-2.5">
                <div className="flex shrink-0 items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xl bg-fill px-3 focus-within:ring-2 focus-within:ring-blue-500/20">
                    <SearchIcon className="h-4 w-4 shrink-0 text-fg-faint" />
                    <input
                      type="search"
                      aria-label="搜索模型"
                      placeholder="搜索模型"
                      value={query}
                      onChange={(e) => {
                        setHoveredModel(null)
                        longPress.cancel()
                        setQuery(e.target.value)
                      }}
                      className="min-w-0 flex-1 bg-transparent py-2 text-sm placeholder:text-fg-faint focus:outline-none"
                    />
                  </label>
                  <div className="flex shrink-0">
                    <button className={bulkButton} onClick={() => changeSelection(visibleSupported, true)}>全选</button>
                    <button className={bulkButton} onClick={() => changeSelection(matched, false)}>清除</button>
                  </div>
                </div>
                <div className="custom-scrollbar [scrollbar-gutter:stable] min-h-0 flex-1 space-y-2 overflow-y-auto">
                  {visibleSupported.map((model) => (
                    <Checkbox
                      key={model}
                      checked={selected.has(model)}
                      onChange={(checked) => changeSelection([model], checked)}
                      className="min-h-11 break-all rounded-2xl bg-fill px-3.5 py-2 transition-colors hover:bg-fill-hover has-[:checked]:bg-tint-blue"
                      label={model}
                    />
                  ))}
                  {visibleUnsupported.map((item) => (
                    <div
                      key={item.model}
                      className="relative"
                      {...longPress.bind(() => setHoveredModel(item.model), { onCancel: () => setHoveredModel(null) })}
                      onMouseEnter={() => setHoveredModel(item.model)}
                      onMouseLeave={() => setHoveredModel(null)}
                    >
                      <Checkbox
                        checked={false}
                        disabled
                        onChange={() => {}}
                        className="min-h-11 break-all rounded-2xl bg-fill px-3.5 py-2 opacity-50 cursor-not-allowed"
                        label={item.model}
                      />
                      <ViewportTooltip
                        visible={hoveredModel === item.model}
                        onDismiss={() => setHoveredModel((current) => current === item.model ? null : current)}
                        className="max-w-[300px] break-words whitespace-pre-wrap"
                      >
                        {item.reason}
                      </ViewportTooltip>
                    </div>
                  ))}
                  {!matched.length && <p className="px-3 py-6 text-center text-sm text-fg-muted">{query ? '没有匹配的模型' : '供应商未返回模型'}</p>}
                </div>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-xs text-fg-muted">已选 {selected.size} 个模型</span>
              <button disabled={!selected.size} className="rounded-xl btn-primary px-5 py-2 text-sm font-medium disabled:opacity-50"
                onClick={handleSave}>保存</button>
            </div>
          </>
        )}
      </div>
    </div>,
    layer,
  )
}
