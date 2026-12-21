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
import { t, useLanguage } from '../../lib/i18n'
import { translateSettingsMessage } from '../../lib/settingsMessages'

interface Props {
  customProvider?: CustomProviderDefinition | null
  profile: ApiProfile
  onClose: () => void
  onSave: (models: string[]) => void
}

export default function ModelListModal({ profile, customProvider, onClose, onSave }: Props) {
  useLanguage()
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
    fetchProviderModels(profile, controller.signal, customProvider).then((models) => {
      if (closed) return
      const { supported } = partitionSupportedModels(profile, models, { role: modelRole, customProvider })
      setCatalog(models)
      setDraft(supported.join('\n'))
    }).catch((err) => {
      if (closed) return
      const reason = controller.signal.reason ?? err
      console.warn('获取模型列表失败', reason)
      setError(reason instanceof Error ? reason.message : t('modelListModal.couldNotFetchTheModelList'))
    }).finally(() => clearTimeout(timer))
    return () => {
      closed = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [profile, customProvider, attempt, modelRole])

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
      title: t('modelListModal.containsUnsupportedModels'),
      message: t('modelListModal.theseModelsAreUnsupportedInTheCurrent'),
      content: (
        <ul className="space-y-1.5 text-xs text-fg-secondary">
          {unsupported.map((item) => (
            <li key={item.model} className="rounded-xl bg-fill px-3 py-2 break-all">
              <div className="font-mono font-medium text-fg">{item.model}</div>
              <div className="mt-0.5 text-fg-muted">{translateSettingsMessage(item.reason)}</div>
            </li>
          ))}
        </ul>
      ),
      buttons: [
        {
          label: t('modelListModal.backToEditing'),
          tone: supported.length ? 'secondary' : 'primary',
          action: () => {},
        },
        ...(supported.length ? [{
          label: t('modelListModal.removeUnsupportedModelsAndSave'),
          tone: 'primary' as const,
          action: () => onSave(supported),
        }] : []),
      ],
    })
  }
  const bulkButton = 'rounded-md px-2 py-1.5 text-xs font-medium text-fg-secondary hover:bg-fill-hover'
  const layer = useDialogLayer(onClose)
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t('common.fetchModelList')} data-no-drag-select
      className="modal-shell"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div onClick={(e) => e.stopPropagation()}
        className="relative z-10 flex max-h-[85dvh] w-full max-w-lg flex-col gap-3 modal-panel p-5 text-fg-body animate-confirm-in">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-fg">{t('common.fetchModelList')}</h3>
          <button aria-label={t('common.close')} onClick={onClose} className="modal-close"><CloseIcon className="h-5 w-5" /></button>
        </div>
        {error ? (
          <div role="alert" className="custom-scrollbar overflow-auto break-words text-sm">
            {translateSettingsMessage(error)} <button className="text-blue-500" onClick={() => setAttempt(attempt + 1)}>{t('common.retry')}</button>
          </div>
        ) : catalog === null ? <p role="status" className="text-sm">{t('modelListModal.fetchingModels')}</p> : (
          <>
            <div className="flex shrink-0 gap-5 border-b border-line">
              {[t('modelListModal.cards'), t('modelListModal.textList')].map((label, i) => (
                <button key={i} aria-pressed={textMode === Boolean(i)} onClick={() => {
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
              <textarea aria-label={t('modelListModal.modelList')} placeholder={t('modelListModal.oneModelIdPerLine')} spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)}
                className="custom-scrollbar ios-rounded-scroll-fix [scrollbar-gutter:stable] h-[22rem] min-h-0 resize-none overflow-y-auto rounded-xl border border-line bg-transparent px-3.5 py-3 font-mono text-xs leading-relaxed focus:border-blue-400 focus:outline-none dark:focus:border-blue-400" />
            ) : (
              <div className="flex h-[22rem] min-h-0 flex-col gap-2.5">
                <div className="flex shrink-0 items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xl bg-fill px-3 focus-within:ring-2 focus-within:ring-blue-500/20">
                    <SearchIcon className="h-4 w-4 shrink-0 text-fg-faint" />
                    <input
                      type="search"
                      aria-label={t('common.searchModels')}
                      placeholder={t('common.searchModels')}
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
                    <button className={bulkButton} onClick={() => changeSelection(visibleSupported, true)}>{t('common.selectAll')}</button>
                    <button className={bulkButton} onClick={() => changeSelection(matched, false)}>{t('common.clear')}</button>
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
                      className="relative cursor-not-allowed"
                      tabIndex={0}
                      {...longPress.bind(() => setHoveredModel(item.model), { onCancel: () => setHoveredModel(null) })}
                      onClick={() => setHoveredModel(item.model)}
                      onMouseEnter={() => setHoveredModel(item.model)}
                      onMouseLeave={() => setHoveredModel(null)}
                      onFocus={() => setHoveredModel(item.model)}
                      onBlur={() => setHoveredModel(null)}
                    >
                      <Checkbox
                        checked={false}
                        disabled
                        onChange={() => {}}
                        className="pointer-events-none min-h-11 break-all rounded-2xl bg-fill px-3.5 py-2 opacity-50"
                        label={item.model}
                      />
                      <ViewportTooltip
                        visible={hoveredModel === item.model}
                        onDismiss={() => setHoveredModel((current) => current === item.model ? null : current)}
                        className="max-w-[300px] break-words whitespace-pre-wrap"
                      >
                        {translateSettingsMessage(item.reason)}
                      </ViewportTooltip>
                    </div>
                  ))}
                  {!matched.length && <p className="px-3 py-6 text-center text-sm text-fg-muted">{query ? t('common.noMatchingModels') : t('modelListModal.theProviderReturnedNoModels')}</p>}
                </div>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-xs text-fg-muted">{t('modelListModal.selected', { size: selected.size })}</span>
              <button disabled={!selected.size} className="rounded-xl btn-primary px-5 py-2 text-sm font-medium disabled:opacity-50"
                onClick={handleSave}>{t('common.save')}</button>
            </div>
          </>
        )}
      </div>
    </div>,
    layer,
  )
}
