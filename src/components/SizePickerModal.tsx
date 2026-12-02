import { useEffect, useRef, useState } from 'react'
import type { TaskParams } from '../types'
import type { SizePolicy } from '../domain/image'
import { SIZE_PATTERN, SIZE_RATIOS, parseRatio } from '../lib/size'
import { usePreventBackgroundScroll } from '../hooks/usePreventBackgroundScroll'
import ViewportTooltip from './ViewportTooltip'

const CLAMPED_SIZE_TEXT = '由于模型限制，原始分辨率已被自动规整'

interface Props {
  currentSize: string
  onSelect: (params: Partial<TaskParams>) => void
  onClose: () => void
  /** 不能使用自动尺寸的原因；设置后“自动”置灰 */
  autoDisabledReason?: string
  resolveSizeSelection: (params: Partial<TaskParams>, selecting?: 'ratio' | 'tier') => { params: Partial<TaskParams>; error?: string }
  sizePolicy: SizePolicy
  currentRatio?: string
  currentResolution?: string
}

type Mode = 'auto' | 'ratio' | 'resolution'

function findPresetForSize(sizePolicy: SizePolicy, size: string) {
  if (sizePolicy.mode !== 'pixels') return null
  const pixels = sizePolicy.normalizePixels(size)
  for (const tier of sizePolicy.resolutions) {
    for (const ratio of sizePolicy.ratios) {
      if (sizePolicy.ratioToPixels(tier, ratio) === pixels) return { tier, ratio }
    }
  }
  return null
}

export default function SizePickerModal({ currentSize, onSelect, onClose, autoDisabledReason, resolveSizeSelection, sizePolicy, currentRatio, currentResolution }: Props) {
  usePreventBackgroundScroll(true)

  const modalRef = useRef<HTMLDivElement>(null)
  const mouseDownTargetRef = useRef<EventTarget | null>(null)

  const handleMouseDown = (e: React.MouseEvent) => {
    mouseDownTargetRef.current = e.target
  }

  const handleMouseUp = (e: React.MouseEvent) => {
    const mouseDownTarget = mouseDownTargetRef.current
    const mouseUpTarget = e.target

    if (
      modalRef.current &&
      mouseDownTarget &&
      !modalRef.current.contains(mouseDownTarget as Node) &&
      mouseUpTarget &&
      !modalRef.current.contains(mouseUpTarget as Node)
    ) {
      onClose()
    }
    mouseDownTargetRef.current = null
  }

  const tieredAuto = sizePolicy.mode === 'seedream'
  const autoTier = tieredAuto && sizePolicy.resolutionChoices.includes(currentSize) ? currentSize : undefined
  const savedRatio = tieredAuto && currentRatio && !['auto', 'custom'].includes(currentRatio) ? currentRatio : undefined
  const currentPreset = findPresetForSize(sizePolicy, currentSize)
  const [mode, setMode] = useState<Mode>(() => {
    if (autoTier) return 'auto'
    if (!currentSize || currentSize === 'auto') return autoDisabledReason ? 'ratio' : 'auto'
    return currentPreset || savedRatio ? 'ratio' : 'resolution'
  })
  const [tier, setTier] = useState(
    currentPreset?.tier ?? (tieredAuto && currentResolution && sizePolicy.resolutionChoices.includes(currentResolution) ? currentResolution : undefined)
    ?? autoTier ?? sizePolicy.defaultResolution ?? '1K',
  )
  // 常用比例直接展示，其他比例可通过自定义输入。
  const presetRatios = sizePolicy.mode === 'pixels' ? sizePolicy.ratios : SIZE_RATIOS.map((item) => item.value)
  const [ratio, setRatio] = useState(savedRatio ? presetRatios.includes(savedRatio) ? savedRatio : 'custom' : currentPreset?.ratio ?? (autoDisabledReason ? '4:3' : '1:1'))
  const [customRatio, setCustomRatio] = useState(savedRatio ?? '16:9')
  const currentPixels = currentSize.match(SIZE_PATTERN)
  const [customW, setCustomW] = useState(currentPixels?.[1] ?? '1024')
  const [customH, setCustomH] = useState(currentPixels?.[2] ?? '1024')

  const [hintVisible, setHintVisible] = useState(false)
  const hintTimerRef = useRef<number | null>(null)
  // 当前显示原因的置灰按钮
  const [disabledHint, setDisabledHint] = useState<string | null>(null)

  useEffect(() => () => {
    if (hintTimerRef.current != null) window.clearTimeout(hintTimerRef.current)
  }, [])

  const activeRatio = ratio === 'custom' ? customRatio : ratio
  const parsedCustomRatio = parseRatio(customRatio)
  const customRatioValid = ratio !== 'custom' || Boolean(parsedCustomRatio)
  const customRatioClamped = Boolean(
    ratio === 'custom' &&
    parsedCustomRatio &&
    Math.max(parsedCustomRatio.width, parsedCustomRatio.height) / Math.min(parsedCustomRatio.width, parsedCustomRatio.height) > sizePolicy.maxAspectRatio,
  )

  const width = parseInt(customW, 10)
  const height = parseInt(customH, 10)
  const customSize = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 ? `${width}x${height}` : ''
  const previewSize = mode === 'auto' ? (tieredAuto ? tier : 'auto')
    : mode === 'ratio' ? sizePolicy.ratioToPixels(tier, activeRatio) : sizePolicy.normalizePixels(customSize)

  function resolveSelection(size: string, aspect?: string, resolution?: string, selecting?: 'ratio' | 'tier') {
    if (!tieredAuto) return resolveSizeSelection({ size })
    if (aspect === 'auto' || aspect && sizePolicy.ratios.includes(aspect)) {
      return resolveSizeSelection({ size, aspect_ratio: aspect, resolution }, selecting)
    }
    return resolveSizeSelection({ size, aspect_ratio: 'custom', resolution: undefined }, selecting)
  }

  function ratioReason(resolution: string, aspect: string, selecting: 'ratio' | 'tier') {
    const size = sizePolicy.ratioToPixels(resolution, aspect)
    return size ? resolveSelection(size, aspect, resolution, selecting).error : '尺寸无效'
  }

  const selection = resolveSelection(previewSize, mode === 'auto' ? 'auto' : mode === 'ratio' ? activeRatio : undefined, tier, mode === 'resolution' ? undefined : 'ratio')
  const previewError = previewSize ? selection.error : undefined

  const isClamped = previewSize && (mode === 'ratio' && ratio === 'custom' && customRatioClamped
    || mode === 'resolution' && customSize !== previewSize)
  const candidateRatios = [...new Set([...presetRatios, customRatio, ...sizePolicy.ratios])]

  const showHint = () => setHintVisible(true)
  const hideHint = () => {
    setHintVisible(false)
    clearHintTimer()
  }
  const clearHintTimer = () => {
    if (hintTimerRef.current != null) {
      window.clearTimeout(hintTimerRef.current)
      hintTimerRef.current = null
    }
  }
  const startHintTouch = () => {
    hintTimerRef.current = window.setTimeout(() => {
      setHintVisible(true)
      hintTimerRef.current = null
    }, 450)
  }

  // 置灰按钮不响应鼠标和点击事件，由外层容器在悬停或轻点时显示原因，移开或点别处时关闭
  const disabledHintHandlers = (key: string, disabled: boolean) => ({
    onMouseEnter: () => {
      if (disabled) setDisabledHint(key)
    },
    onMouseLeave: () => setDisabledHint(null),
    onTouchEnd: () => {
      if (disabled) setDisabledHint(key)
    },
  })

  const applySize = () => {
    if (!previewSize || previewError) return
    onSelect(selection.params)
    onClose()
  }

  const buttonClass = (active: boolean) => {
    return `rounded-xl border px-3 py-2 text-sm transition ${active
      ? 'border-blue-400 bg-blue-50 text-blue-600 dark:border-blue-500/50 dark:bg-blue-500/10 dark:text-blue-300'
      : 'border-transparent bg-black/[0.04] text-gray-600 hover:bg-black/[0.07] dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1]'
    }`
  }

  return (
    <div
      data-no-drag-select
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
    >
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm animate-overlay-in" />
      <div
        ref={modalRef}
        className="relative z-10 w-full max-w-md rounded-3xl border border-white/50 bg-white/95 p-5 shadow-2xl ring-1 ring-black/5 animate-modal-in dark:border-white/[0.08] dark:bg-gray-900/95 dark:ring-white/10"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">设置图像尺寸</h3>
            <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">当前：{currentSize || 'auto'}</p>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-200"
            aria-label="关闭"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-6">
          <div className="flex rounded-xl bg-gray-100/80 p-1 dark:bg-white/[0.04]">
            <div className="relative flex flex-1" {...disabledHintHandlers('auto', Boolean(autoDisabledReason))}>
              <button
                onClick={() => setMode('auto')}
                disabled={Boolean(autoDisabledReason)}
                className={`flex-1 rounded-lg py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${mode === 'auto' ? 'bg-white text-gray-800 shadow-sm dark:bg-gray-700 dark:text-gray-100' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}`}
              >
                {tieredAuto ? '自动比例' : '自动'}
              </button>
              <ViewportTooltip visible={disabledHint === 'auto'} className="w-52 text-center">
                {autoDisabledReason}
              </ViewportTooltip>
            </div>
            <button
              onClick={() => setMode('ratio')}
              className={`flex-1 rounded-lg py-1.5 text-sm font-medium transition ${mode === 'ratio' ? 'bg-white text-gray-800 shadow-sm dark:bg-gray-700 dark:text-gray-100' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}`}
            >
              按比例
            </button>
            <button
              onClick={() => setMode('resolution')}
              className={`flex-1 rounded-lg py-1.5 text-sm font-medium transition ${mode === 'resolution' ? 'bg-white text-gray-800 shadow-sm dark:bg-gray-700 dark:text-gray-100' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}`}
            >
              自定义宽高
            </button>
          </div>

          <div className="h-[380px] max-h-[55vh] overflow-y-auto scrollbar-thin scrollbar-thumb-gray-200 dark:scrollbar-thumb-white/10 pr-1 -mr-1 pb-2">
            {mode === 'auto' && (
              <div className="flex h-full animate-fade-in items-center justify-center pt-8 pb-4 text-center">
                <div>
                  <div className="mb-4 inline-flex h-16 w-16 items-center justify-center rounded-full bg-blue-50 text-blue-500 dark:bg-blue-500/10">
                    <svg className="h-8 w-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  </div>
                  <h4 className="text-sm font-medium text-gray-800 dark:text-gray-200">{tieredAuto ? '自动比例' : '自动尺寸'}</h4>
                  {tieredAuto && (
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      {sizePolicy.resolutionChoices.map((item) => {
                        const reason = resolveSelection(item, 'auto', item, 'tier').error
                        return (
                          <div key={item} className="relative" {...disabledHintHandlers(item, Boolean(reason))}>
                            <button className={`${buttonClass(tier === item)} w-full disabled:cursor-not-allowed disabled:opacity-40`} disabled={Boolean(reason)} onClick={() => setTier(item)}>{item}</button>
                            <ViewportTooltip visible={disabledHint === item} className="w-52 text-center">{reason}</ViewportTooltip>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  <p className="mt-2 text-xs text-gray-400 leading-relaxed dark:text-gray-500">
                    {tieredAuto ? '只指定分辨率档位，比例由模型根据提示词决定' : '不向模型传递具体的分辨率参数'}
                    {!tieredAuto && (
                      <>
                        <br />
                        由模型自己决定生成尺寸
                      </>
                    )}
                  </p>
                </div>
              </div>
            )}

            {mode === 'ratio' && (
              <div className="space-y-5 animate-fade-in">
                <section>
                  <div className="mb-2 text-xs font-medium text-gray-400 dark:text-gray-500">基准分辨率</div>
                  <div className="grid grid-cols-3 gap-2">
                    {sizePolicy.resolutionChoices.map((item) => {
                      const currentReason = ratioReason(item, activeRatio, 'tier')
                      const alternative = currentReason ? candidateRatios.find((aspect) => aspect !== 'auto' && aspect !== activeRatio && !ratioReason(item, aspect, 'tier')) : undefined
                      const reason = sizePolicy.codexCliSize && !sizePolicy.resolutions.includes(item) ? 'Codex CLI 不支持 1K 以上的分辨率' : alternative ? undefined : currentReason
                      const disabled = Boolean(reason)
                      return (
                        <div key={item} className="relative" {...disabledHintHandlers(item, disabled)}>
                          <button
                            className={`${buttonClass(tier === item)} w-full disabled:cursor-not-allowed disabled:opacity-40`}
                            onClick={() => {
                              setTier(item)
                              if (!alternative) return
                              if (presetRatios.includes(alternative)) setRatio(alternative)
                              else {
                                setRatio('custom')
                                setCustomRatio(alternative)
                              }
                            }}
                            disabled={disabled}
                          >
                            {item}
                          </button>
                          <ViewportTooltip visible={disabledHint === item} className="w-52 text-center">
                            {reason}
                          </ViewportTooltip>
                        </div>
                      )
                    })}
                  </div>
                </section>

                <section>
                  <div className="mb-2 text-xs font-medium text-gray-400 dark:text-gray-500">图像比例</div>
                  <div className="grid grid-cols-4 gap-2">
                    {presetRatios.map((aspect) => {
                      const [w, h] = aspect.split(':').map(Number)
                      const isHorizontal = w > h
                      const isSquare = w === h
                      const reason = ratioReason(tier, aspect, 'ratio')
                      return (
                        <div key={aspect} className="relative" {...disabledHintHandlers(aspect, Boolean(reason))}>
                          <button
                            className={`${buttonClass(ratio === aspect)} flex w-full flex-col items-center justify-center gap-1.5 !py-2.5 disabled:cursor-not-allowed disabled:opacity-40`}
                            disabled={Boolean(reason)}
                            onClick={() => setRatio(aspect)}
                          >
                            <div className="flex h-5 w-5 items-center justify-center">
                              <div
                                className="border-[1.5px] border-current rounded-[3px] opacity-60"
                                style={{
                                  width: isHorizontal || isSquare ? '100%' : `${(w / h) * 100}%`,
                                  height: !isHorizontal || isSquare ? '100%' : `${(h / w) * 100}%`,
                                }}
                              />
                            </div>
                            <span className="text-xs">{aspect}</span>
                          </button>
                          <ViewportTooltip visible={disabledHint === aspect} className="w-52 text-center">{reason}</ViewportTooltip>
                        </div>
                      )
                    })}
                    <button className={`${buttonClass(ratio === 'custom')} col-span-4`} onClick={() => setRatio('custom')}>
                      自定义比例
                    </button>
                  </div>
                </section>

                {ratio === 'custom' && (
                  <div className="block animate-fade-in">
                    <span className="mb-2 block text-xs font-medium text-gray-400 dark:text-gray-500">输入自定义比例</span>
                    <input
                      aria-label="输入自定义比例"
                      value={customRatio}
                      onChange={(e) => setCustomRatio(e.target.value)}
                      placeholder="例如 5:4 / 2.39:1"
                      className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${
                        customRatioValid
                          ? 'border-transparent bg-black/[0.04] text-gray-700 focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50'
                          : 'border-red-300 bg-white/60 text-gray-700 focus:border-red-400 dark:border-red-500/40 dark:bg-white/[0.03] dark:text-gray-200'
                      }`}
                    />
                  </div>
                )}
              </div>
            )}

            {mode === 'resolution' && (
              <div className="space-y-5 animate-fade-in">
                <section>
                  <div className="mb-4 text-xs font-medium text-gray-400 dark:text-gray-500">输入具体像素值</div>
                  <div className="flex items-center gap-4">
                    <div className="flex-1">
                      <span className="mb-1.5 block text-xs text-gray-500 dark:text-gray-400">宽度 (Width)</span>
                      <input
                        type="number"
                        aria-label="宽度 (Width)"
                        value={customW}
                        onChange={(e) => setCustomW(e.target.value)}
                        className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
                        placeholder="例如 1024"
                      />
                    </div>
                    <div className="mt-5 text-gray-300 dark:text-gray-600">
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </div>
                    <div className="flex-1">
                      <span className="mb-1.5 block text-xs text-gray-500 dark:text-gray-400">高度 (Height)</span>
                      <input
                        type="number"
                        aria-label="高度 (Height)"
                        value={customH}
                        onChange={(e) => setCustomH(e.target.value)}
                        className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50"
                        placeholder="例如 1024"
                      />
                    </div>
                  </div>
                </section>
                <div className="rounded-xl border border-transparent bg-black/[0.04] p-3 text-xs text-gray-600 dark:bg-white/[0.06] dark:text-gray-400">
                  <div className="flex items-start gap-2">
                    <svg className="mt-[2px] h-4 w-4 flex-shrink-0 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <div className="whitespace-pre-line leading-relaxed">{sizePolicy.limitText}</div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-gray-50 px-4 py-3 dark:bg-white/[0.03]">
            <div className="text-xs text-gray-400 dark:text-gray-500">将使用</div>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-mono text-lg font-semibold text-gray-800 dark:text-gray-100">
                {previewSize ? selection.params.size : '尺寸无效'}
              </span>
              {isClamped && (
                <div
                  className="relative flex items-center"
                  onMouseEnter={showHint}
                  onMouseLeave={hideHint}
                  onTouchStart={startHintTouch}
                  onTouchEnd={clearHintTimer}
                  onTouchCancel={hideHint}
                  onClick={showHint}
                >
                  <svg className="w-5 h-5 text-yellow-500 cursor-pointer" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <ViewportTooltip visible={hintVisible} className="w-56 whitespace-pre-line text-center">
                    {CLAMPED_SIZE_TEXT}
                  </ViewportTooltip>
                </div>
              )}
            </div>
            {previewError && <p className="mt-1 text-xs text-red-500" role="status">{previewError}</p>}
          </div>
        </div>

        <div className="mt-5 flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 rounded-xl bg-gray-100 px-4 py-2.5 text-sm text-gray-600 transition hover:bg-gray-200 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1]"
          >
            取消
          </button>
          <button
            onClick={applySize}
            disabled={!previewSize || Boolean(previewError)}
            className="flex-1 rounded-xl bg-blue-500 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            确定
          </button>
        </div>
      </div>
    </div>
  )
}
