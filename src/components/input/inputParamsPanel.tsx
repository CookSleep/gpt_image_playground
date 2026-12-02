import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { type ApiProfile, type AppSettings, type BatchProgress, type BatchPromptMode, type ImageParameterControl, type ParamDisabledReasons, type TaskParams } from '../../types'
import { DEFAULT_BATCH_PROMPT_CONCURRENCY, normalizeBatchPromptConcurrency } from '../../lib/batchPrompts'
import { isTauri } from '../../lib/platform'
import { getImageParameterPatch } from '../../lib/paramCompatibility'
import type { getImageParameterControls } from '../../lib/imageParameterControls'
import type { ApiProfileModelGroup } from '../../lib/apiProfiles'
import { useHintTooltip } from '../../hooks/useHintTooltip'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import Select from '../Select'
import ModelPicker from './ModelPicker'
import ButtonTooltip from './buttonTooltip'
import ParamPopoverChip, { CHIP_BASE_CLASS, CHIP_IDLE_CLASS } from './paramPopoverChip'

const CHIP_CLASS = `${CHIP_BASE_CLASS} ${CHIP_IDLE_CLASS}`
const CHIP_DISABLED_CLASS = 'h-8 px-3.5 rounded-full bg-black/[0.03] dark:bg-white/[0.04] opacity-50 cursor-not-allowed text-xs text-gray-700 dark:text-gray-200'
// 与下拉框同高，开关行和下拉框行的间距保持一致
const ROW_CLASS = 'relative flex min-h-[30px] items-center justify-between gap-3'
const ROW_LABEL_CLASS = 'text-gray-500 dark:text-gray-400'
const CONTROL_DISABLED_CLASS = 'px-3 py-1.5 rounded-xl border border-transparent bg-black/[0.04] dark:bg-white/[0.04] opacity-50 cursor-not-allowed text-xs transition-all duration-200'

type BatchSettingsPatch = Partial<Pick<AppSettings, 'batchPromptEnabled' | 'batchPromptMode' | 'batchPromptConcurrencyLimited' | 'batchPromptConcurrency'>>

function ParameterSelect({ disabledReason, ...props }: ComponentProps<typeof Select> & { disabledReason?: string }) {
  const hint = useHintTooltip({ enabled: () => Boolean(disabledReason) })
  return (
    <div
      className="relative max-sm:flex-auto sm:shrink-0"
      onMouseEnter={hint.show}
      onMouseLeave={hint.hide}
      onTouchStart={hint.startTouch}
      onTouchEnd={hint.clearTimer}
      onTouchCancel={hint.hide}
      onClick={disabledReason ? hint.show : undefined}
      onFocus={hint.show}
      onBlur={hint.hide}
      tabIndex={disabledReason ? 0 : undefined}
    >
      <Select {...props} disabled={Boolean(disabledReason)} className={disabledReason ? CHIP_DISABLED_CLASS : CHIP_CLASS} />
      <ButtonTooltip visible={hint.visible} text={disabledReason} />
    </div>
  )
}

function ImageSearchToggle({ label, hint: hintText, checked, reason, onToggle }: { label: string; hint: string; checked: boolean; reason?: string; onToggle: () => void }) {
  const hint = useHintTooltip()
  return (
    <div
      className={ROW_CLASS}
      onMouseEnter={hint.show}
      onMouseLeave={hint.hide}
      onTouchStart={hint.startTouch}
      onTouchEnd={hint.clearTimer}
      onTouchCancel={hint.hide}
      onClick={reason ? hint.show : undefined}
      onFocus={hint.show}
      onBlur={hint.hide}
      tabIndex={reason ? 0 : undefined}
    >
      <span className={ROW_LABEL_CLASS}>{label}</span>
      <Switch label={label} checked={checked} disabled={Boolean(reason)} onToggle={onToggle} />
      <ButtonTooltip
        visible={hint.visible}
        text={reason ?? hintText}
      />
    </div>
  )
}

function Switch({ checked, disabled, label, onToggle }: { checked: boolean; disabled?: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      className={`relative inline-flex h-4 w-7 flex-shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${checked ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
    >
      <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[14px]' : 'translate-x-[2px]'}`} />
    </button>
  )
}

/** 输入为空或无效时保留原值 */
function parseConcurrency(input: string, fallback: number) {
  const parsed = Number(input)
  return input.trim() && Number.isFinite(parsed) ? normalizeBatchPromptConcurrency(parsed) : fallback
}

/** 并发数输入框：随弹层挂载，打开时从已保存的值初始化，聚焦输入时实时提示过高的并发数 */
function ConcurrencyInput({ value, disabled, onCommit }: { value: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [input, setInput] = useState(String(value))
  const [focused, setFocused] = useState(false)
  const latestRef = useRef({ input, value, onCommit })
  latestRef.current = { input, value, onCommit }

  // 直接关闭弹层时输入框被卸载而不会触发 blur，卸载时补一次提交
  useEffect(() => () => {
    const latest = latestRef.current
    const next = parseConcurrency(latest.input, latest.value)
    if (next !== latest.value) latest.onCommit(next)
  }, [])

  const commit = () => {
    const next = parseConcurrency(input, value)
    setInput(String(next))
    if (next !== value) onCommit(next)
  }

  return (
    <>
      <input
        aria-label="并发数"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          commit()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        disabled={disabled}
        type="number"
        min={1}
        className={`w-28 px-3 py-1.5 rounded-xl border border-transparent focus:border-blue-300 dark:focus:border-blue-500/50 focus:outline-none text-xs transition-all duration-200 ${
          disabled ? 'bg-black/[0.03] dark:bg-white/[0.04] opacity-50 cursor-not-allowed' : 'bg-black/[0.04] dark:bg-white/[0.06]'
        }`}
      />
      <ButtonTooltip
        visible={focused && Number(input) > DEFAULT_BATCH_PROMPT_CONCURRENCY}
        text={`并发数超过 ${DEFAULT_BATCH_PROMPT_CONCURRENCY} 可能导致${isTauri ? '客户端' : '浏览器'}卡顿或触发服务商限流`}
      />
    </>
  )
}

function GifParamInput({ label, value, control, getReason, onCommit }: {
  label: string
  value: number
  control: ImageParameterControl
  getReason: (value: number) => string | undefined
  onCommit: (value: number) => void
}) {
  const [input, setInput] = useState(String(value))
  const [focused, setFocused] = useState(false)
  const parsed = Number(input)
  const reason = input.trim() && (getReason(parsed) ?? (!Number.isInteger(parsed) ? `${label}须为整数` : undefined))
  const next = input.trim() && !reason ? parsed : value
  const latestRef = useRef({ next, value, onCommit })
  latestRef.current = { next, value, onCommit }

  // 直接关闭弹层时输入框被卸载而不会触发 blur，卸载时补一次提交
  useEffect(() => () => {
    const latest = latestRef.current
    if (latest.next !== latest.value) latest.onCommit(latest.next)
  }, [])

  return (
    <>
      <input
        onFocus={() => setFocused(true)}
        aria-label={label}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onBlur={() => {
          setFocused(false)
          setInput(String(next))
          if (next !== value) onCommit(next)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        type="number"
        disabled={Boolean(control.disabledReason)}
        min={control.min}
        max={control.max}
        className="w-28 px-3 py-1.5 rounded-xl border border-transparent bg-black/[0.04] dark:bg-white/[0.06] focus:border-blue-300 dark:focus:border-blue-500/50 focus:outline-none text-xs transition-all duration-200"
      />
      <ButtonTooltip visible={focused} text={reason || undefined} />
    </>
  )
}

interface HintTooltipState {
  visible: boolean
  show: () => void
  hide: () => void
  clearTimer: () => void
  startTouch: () => void
}

export default function InputParamsPanel({
  params,
  setParams,
  activeProfile,
  family,
  sizeMode,
  modelGroups,
  activeProfileId,
  canSwitchProfile,
  onModelChange,
  onOpenSettings,
  displaySize,
  parameterControls,
  valueReason,
  compressionReason,
  selectClass,
  transparentOutputHint,
  onTransparentOutputMenuOpenChange,
  compressionHint,
  outputCompressionInput,
  setOutputCompressionInput,
  commitOutputCompression,
  moderationHint,
  moderationDisabled,
  complexityHint,
  disabledReasons,
  agentAutoImageCount,
  nInput,
  setNInputFocused,
  commitN,
  handleNInputChange,
  handleNLimitIncreaseAttempt,
  showCountHint,
  hideNLimitHint,
  startCountHintTouch,
  clearCountHintTouchTimer,
  nLimitHint,
  nLimitHintText,
  streamConcurrentByN,
  streamConcurrentHint,
  sizeHint,
  qualityHint,
  onOpenSizePicker,
  showBatch,
  batchEnabled,
  batchMode,
  batchConcurrencyLimited,
  batchConcurrency,
  batchPromptCount,
  batchProgress,
  onBatchChange,
  onStopBatch,
}: {
  params: TaskParams
  setParams: (patch: Partial<TaskParams>) => void
  activeProfile: ApiProfile
  family: ReturnType<typeof getImageParameterControls>['output']['family']
  sizeMode: ReturnType<typeof getImageParameterControls>['sizeMode']
  modelGroups: ApiProfileModelGroup[]
  activeProfileId: string
  canSwitchProfile: boolean
  onModelChange: (profileId: string, model: string) => void
  onOpenSettings: () => void
  displaySize: string
  parameterControls: Record<keyof TaskParams, ImageParameterControl>
  valueReason: ReturnType<typeof getImageParameterControls>['output']['valueReason']
  compressionReason?: string
  selectClass: string
  transparentOutputHint: HintTooltipState
  onTransparentOutputMenuOpenChange: (open: boolean) => void
  compressionHint: HintTooltipState
  outputCompressionInput: string
  setOutputCompressionInput: (value: string) => void
  commitOutputCompression: () => void
  moderationHint: HintTooltipState
  moderationDisabled: boolean
  complexityHint: HintTooltipState
  disabledReasons: ParamDisabledReasons
  agentAutoImageCount: boolean
  nInput: string
  setNInputFocused: (focused: boolean) => void
  commitN: () => void
  handleNInputChange: (value: string) => void
  handleNLimitIncreaseAttempt: (preventDefault: () => void) => void
  showCountHint: () => void
  hideNLimitHint: () => void
  startCountHintTouch: () => void
  clearCountHintTouchTimer: () => void
  nLimitHint: HintTooltipState
  nLimitHintText: string
  streamConcurrentByN: boolean
  streamConcurrentHint: HintTooltipState
  sizeHint: HintTooltipState
  qualityHint: HintTooltipState
  onOpenSizePicker: () => void
  showBatch: boolean
  batchEnabled: boolean
  batchMode: BatchPromptMode
  batchConcurrencyLimited: boolean
  batchConcurrency: number
  batchPromptCount: number
  batchProgress: BatchProgress | null
  onBatchChange: (patch: BatchSettingsPatch) => void
  onStopBatch: () => void
}) {
  // 折叠时也展示弹层内每一项的当前值，不支持的参数不显示
  const thinkingReason = parameterControls.thinking_level.disabledReason
  const thinkingHint = useHintTooltip({ enabled: () => Boolean(thinkingReason) })
  const qualityDisabled = Boolean(parameterControls.quality.disabledReason)
  const formatDisabled = Boolean(parameterControls.output_format.disabledReason)
  const formatHint = useHintTooltip({ enabled: () => formatDisabled })
  const thinkingValue = params.thinking_level ?? 'auto'
  const background = params.background ?? 'auto'
  const backgroundProps = {
    value: background,
    disabled: Boolean(parameterControls.background.disabledReason),
    options: parameterControls.background.options ?? [],
    onChange: (val: string) => setParams(getImageParameterPatch(params, { background: val as TaskParams['background'] })),
    onOpenChange: onTransparentOutputMenuOpenChange,
  }
  const backgroundHintEvents = {
    onMouseEnter: transparentOutputHint.show,
    onMouseLeave: transparentOutputHint.hide,
    onTouchStart: transparentOutputHint.startTouch,
    onTouchEnd: transparentOutputHint.clearTimer,
    onTouchCancel: transparentOutputHint.hide,
    onClick: transparentOutputHint.show,
  }
  const transparentControl = parameterControls.transparent_output
  const transparentProps = {
    value: String(params.transparent_output),
    onChange: (value: string) => setParams({ transparent_output: value === 'true' }),
    options: transparentControl.options ?? [],
    disabled: Boolean(transparentControl.disabledReason),
    onOpenChange: onTransparentOutputMenuOpenChange,
  }
  const backgroundHint = <ButtonTooltip visible={transparentOutputHint.visible} text={parameterControls.background.disabledReason ?? parameterControls.background.hint} />
  const inlineFormat = family === 'seedream'
  const inlineTransparent = family === 'grok'
  const more = {
    thinking: parameterControls.thinking_level.visible,
    googleSearch: parameterControls.google_search.visible,
    imageSearch: parameterControls.image_search.visible,
    transparent: !inlineTransparent && transparentControl.visible,
    complexity: parameterControls.complexity.visible,
    format: !inlineFormat && parameterControls.output_format.visible,
    frameCount: parameterControls.frame_count.visible,
    frameDuration: parameterControls.frame_duration_ms.visible,
    background: !inlineFormat && parameterControls.background.visible,
    compression: parameterControls.output_compression.visible,
    moderation: parameterControls.moderation.visible,
  }
  const moreSummary = [
    more.thinking && !thinkingReason && `思考等级 ${thinkingValue}`,
    more.googleSearch && params.google_search && !parameterControls.google_search.disabledReason && 'Google Search',
    more.imageSearch && params.image_search && !parameterControls.image_search.disabledReason && 'Image Search',
    more.transparent && `透明 ${Boolean(params.transparent_output)}`,
    more.complexity && !disabledReasons.complexity && `复杂度 ${params.complexity}`,
    more.format && params.output_format.toUpperCase(),
    more.frameCount && `${params.frame_count} 帧`,
    more.background && `背景 ${backgroundProps.options.find((option) => option.value === background)?.label ?? '自动'}`,
    more.compression && !parameterControls.output_compression.disabledReason && `压缩 ${outputCompressionInput || '默认'}`,
    more.moderation && !moderationDisabled && `审核 ${params.moderation}`,
  ].filter(Boolean).join(' · ')
  const prefix = (text: string) => <span className="mr-1.5 text-gray-400 dark:text-gray-500">{text}</span>

  const batchSummary = batchProgress
    ? `${batchProgress.finished}/${batchProgress.total}`
    : batchEnabled ? `${batchPromptCount} 条` : undefined

  return (
    <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0 text-xs">
      <div className="min-w-0 max-w-full max-sm:flex-auto">
        <ModelPicker
          value={activeProfile.model}
          groups={modelGroups}
          activeProfileId={activeProfileId}
          canSwitchProfile={canSwitchProfile}
          onChange={onModelChange}
          onOpenSettings={onOpenSettings}
        />
      </div>
      {sizeMode === 'aspect-ratio' && (
        <>
          <ParameterSelect
            value={params.aspect_ratio ?? 'auto'}
            onChange={(value) => setParams({ aspect_ratio: String(value) })}
            options={parameterControls.aspect_ratio.options ?? []}
            disabledReason={parameterControls.aspect_ratio.disabledReason}
            prefix={prefix('比例')}
            menuClassName="min-w-max"
          />
          <ParameterSelect
            value={params.resolution ?? 'auto'}
            onChange={(value) => setParams({ resolution: String(value) })}
            options={parameterControls.resolution.options ?? []}
            disabledReason={parameterControls.resolution.disabledReason}
            prefix={prefix('分辨率')}
            menuClassName="min-w-max"
          />
        </>
      )}
      {sizeMode !== 'aspect-ratio' && (
        <div
          className="relative max-sm:flex-auto sm:shrink-0"
          onMouseEnter={sizeHint.show}
          onMouseLeave={sizeHint.hide}
          onTouchStart={sizeHint.startTouch}
          onTouchEnd={sizeHint.clearTimer}
          onTouchCancel={sizeHint.hide}
          onClick={sizeHint.show}
        >
          <button
            type="button"
            onClick={() => { dismissAllTooltips(); onOpenSizePicker() }}
            disabled={Boolean(parameterControls.size.disabledReason)}
            className={`flex w-full items-center ${parameterControls.size.disabledReason ? CHIP_DISABLED_CLASS : CHIP_CLASS}`}
          >
            {prefix('尺寸')}
            <span className="font-mono">{displaySize}</span>
          </button>
          <ButtonTooltip
            visible={sizeHint.visible}
            text={parameterControls.size.disabledReason ?? disabledReasons.autoSize ?? 'Codex CLI 不支持尺寸参数，此处设置仅基于提示词工程'}
          />
        </div>
      )}
      {parameterControls.quality.visible && (
        <div
          className="relative max-sm:flex-auto sm:shrink-0"
          onMouseEnter={qualityHint.show}
          onMouseLeave={qualityHint.hide}
          onTouchStart={qualityHint.startTouch}
          onTouchEnd={qualityHint.clearTimer}
          onTouchCancel={qualityHint.hide}
          onClick={qualityHint.show}
        >
          <Select
            value={params.quality}
            onChange={(value) => setParams({ quality: value as TaskParams['quality'] })}
            options={parameterControls.quality.options ?? []}
            disabled={qualityDisabled}
            prefix={prefix('质量')}
            menuClassName="min-w-max"
            className={qualityDisabled ? CHIP_DISABLED_CLASS : CHIP_CLASS}
          />
          <ButtonTooltip
            visible={qualityDisabled && qualityHint.visible}
            text={parameterControls.quality.disabledReason}
          />
        </div>
      )}
      <label
        className={`relative flex items-center max-sm:flex-auto sm:shrink-0 ${parameterControls.n.disabledReason ? CHIP_DISABLED_CLASS : `${CHIP_CLASS} cursor-text`}`}
        onMouseEnter={() => { showCountHint(); streamConcurrentHint.show() }}
        onMouseLeave={() => { hideNLimitHint(); streamConcurrentHint.hide() }}
        onTouchStart={() => { startCountHintTouch(); streamConcurrentHint.startTouch() }}
        onTouchEnd={() => { clearCountHintTouchTimer(); streamConcurrentHint.clearTimer() }}
        onTouchCancel={() => {
          clearCountHintTouchTimer()
          hideNLimitHint()
          streamConcurrentHint.hide()
        }}
        onClick={() => { showCountHint(); streamConcurrentHint.show() }}
      >
        {prefix('数量')}
        <input
          value={nInput}
          onChange={(e) => handleNInputChange(e.target.value)}
          onFocus={() => { setNInputFocused(true); showCountHint() }}
          onBlur={() => {
            setNInputFocused(false)
            commitN()
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              handleNLimitIncreaseAttempt(() => e.preventDefault())
            }
          }}
          onWheel={(e) => {
            if (e.deltaY < 0) {
              handleNLimitIncreaseAttempt(() => e.preventDefault())
            }
          }}
          disabled={Boolean(parameterControls.n.disabledReason)}
          type={agentAutoImageCount ? 'text' : 'number'}
          min={agentAutoImageCount ? undefined : parameterControls.n.min}
          max={agentAutoImageCount ? undefined : parameterControls.n.max}
          style={{ width: `${Math.max(1, nInput.length)}ch` }}
          className="bg-transparent text-xs focus:outline-none disabled:cursor-not-allowed [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <ButtonTooltip visible={nLimitHint.visible} text={nLimitHintText} />
        <ButtonTooltip visible={streamConcurrentByN && streamConcurrentHint.visible && !nLimitHint.visible} text="数量大于 1 时会将多图生成拆分为并发单图" />
      </label>

      {inlineFormat && parameterControls.output_format.visible && (
        <ParameterSelect
          value={params.output_format}
          disabledReason={parameterControls.output_format.disabledReason}
          onChange={(val) => setParams(getImageParameterPatch(params, { output_format: val as TaskParams['output_format'] }))}
          options={parameterControls.output_format.options ?? []}
          prefix={prefix('格式')}
        />
      )}
      {inlineFormat && parameterControls.background.visible && (
        <div className="relative max-sm:flex-auto sm:shrink-0" {...backgroundHintEvents}>
          <Select {...backgroundProps} prefix={prefix('背景')} className={CHIP_CLASS} />
          {backgroundHint}
        </div>
      )}
      {parameterControls.watermark.visible && (
        <ParameterSelect
          value={String(params.watermark ?? false)}
          onChange={(val) => setParams({ watermark: val === 'true' })}
          options={parameterControls.watermark.options ?? []}
          disabledReason={parameterControls.watermark.disabledReason}
          prefix={prefix('水印')}
        />
      )}
      {inlineTransparent && transparentControl.visible && (
        <div
          className="relative max-sm:flex-auto sm:shrink-0"
          onMouseEnter={transparentOutputHint.show}
          onMouseLeave={transparentOutputHint.hide}
          onTouchStart={transparentOutputHint.startTouch}
          onTouchEnd={transparentOutputHint.clearTimer}
          onTouchCancel={transparentOutputHint.hide}
          onClick={transparentOutputHint.show}
        >
          <Select {...transparentProps} prefix={prefix('透明背景')} menuClassName="min-w-max" className={transparentProps.disabled ? CHIP_DISABLED_CLASS : CHIP_CLASS} />
          <ButtonTooltip visible={transparentOutputHint.visible} text={transparentControl.disabledReason ?? transparentControl.hint} />
        </div>
      )}
      {Object.values(more).some(Boolean) && (
        // 按 5rem 参与换行判断，再伸展到摘要全宽：空间不足时先截断摘要，连 5rem 都放不下才换行
        <ParamPopoverChip label="更多" summary={moreSummary} className="sm:basis-20 sm:grow sm:max-w-max">
          {more.thinking && (
            <div
              className={ROW_CLASS}
              onMouseEnter={thinkingHint.show}
              onMouseLeave={thinkingHint.hide}
              onTouchStart={thinkingHint.startTouch}
              onTouchEnd={thinkingHint.clearTimer}
              onTouchCancel={thinkingHint.hide}
              onClick={thinkingHint.show}
            >
              <span className={ROW_LABEL_CLASS}>思考等级</span>
              <div className="w-28">
                <Select
                  value={thinkingValue}
                  onChange={(value) => setParams({ thinking_level: value as TaskParams['thinking_level'] })}
                  options={parameterControls.thinking_level.options ?? []}
                  disabled={Boolean(thinkingReason)}
                  className={thinkingReason ? CONTROL_DISABLED_CLASS : selectClass}
                />
              </div>
              <ButtonTooltip visible={Boolean(thinkingReason) && thinkingHint.visible} text={thinkingReason} />
            </div>
          )}
          {more.googleSearch && (
            <ImageSearchToggle
              label="Google Search"
              hint="搜索网页信息，为图像生成提供参考"
              checked={Boolean(params.google_search)}
              reason={parameterControls.google_search.disabledReason ?? valueReason('google_search', !params.google_search)}
              onToggle={() => setParams({ google_search: !params.google_search })}
            />
          )}
          {more.imageSearch && (
            <ImageSearchToggle
              label="Image Search"
              hint="搜索网络图片，为图像生成提供视觉参考"
              checked={Boolean(params.image_search)}
              reason={parameterControls.image_search.disabledReason ?? valueReason('image_search', !params.image_search)}
              onToggle={() => setParams({ image_search: !params.image_search })}
            />
          )}
          {more.transparent && (
            <div
              className={ROW_CLASS}
              onMouseEnter={transparentOutputHint.show}
              onMouseLeave={transparentOutputHint.hide}
              onTouchStart={transparentOutputHint.startTouch}
              onTouchEnd={transparentOutputHint.clearTimer}
              onTouchCancel={transparentOutputHint.hide}
              onClick={transparentOutputHint.show}
            >
              <span className={ROW_LABEL_CLASS}>透明背景</span>
              <div className="w-28">
                <Select {...transparentProps} className={transparentProps.disabled ? CONTROL_DISABLED_CLASS : selectClass} />
              </div>
              <ButtonTooltip
                visible={transparentOutputHint.visible}
                text={transparentControl.disabledReason ?? transparentControl.hint}
              />
            </div>
          )}
          {more.complexity && (
            <div
              className={ROW_CLASS}
              onMouseEnter={complexityHint.show}
              onMouseLeave={complexityHint.hide}
              onTouchStart={complexityHint.startTouch}
              onTouchEnd={complexityHint.clearTimer}
              onTouchCancel={complexityHint.hide}
              onClick={complexityHint.show}
            >
              <span className={ROW_LABEL_CLASS}>复杂度</span>
              <div className="w-28">
                <Select
                  value={disabledReasons.complexity ? 'auto' : params.complexity}
                  onChange={(val) => {
                    if (!disabledReasons.complexity) setParams({ complexity: val as TaskParams['complexity'] })
                  }}
                  options={parameterControls.complexity.options ?? []}
                  disabled={Boolean(disabledReasons.complexity)}
                  className={disabledReasons.complexity ? CONTROL_DISABLED_CLASS : selectClass}
                />
              </div>
              <ButtonTooltip
                visible={Boolean(disabledReasons.complexity) && complexityHint.visible}
                text={disabledReasons.complexity}
              />
            </div>
          )}
          {more.format && (
            <div
              className={ROW_CLASS}
              onMouseEnter={formatHint.show}
              onMouseLeave={formatHint.hide}
              onTouchStart={formatHint.startTouch}
              onTouchEnd={formatHint.clearTimer}
              onTouchCancel={formatHint.hide}
              onClick={formatHint.show}
            >
              <span className={ROW_LABEL_CLASS}>格式</span>
              <div className="w-28">
                <Select
                  value={params.output_format}
                  onChange={(val) => {
                    if (formatDisabled) return
                    setParams(getImageParameterPatch(params, { output_format: val as TaskParams['output_format'] }))
                  }}
                  options={parameterControls.output_format.options ?? []}
                  disabled={formatDisabled}
                  className={formatDisabled ? CONTROL_DISABLED_CLASS : selectClass}
                />
              </div>
              <ButtonTooltip visible={formatDisabled && formatHint.visible} text={parameterControls.output_format.disabledReason} />
            </div>
          )}
          {more.frameCount && (
            <div className={ROW_CLASS}>
              <span className={ROW_LABEL_CLASS}>帧数</span>
              <GifParamInput
                label="帧数"
                value={params.frame_count}
                control={parameterControls.frame_count}
                getReason={(value) => valueReason('frame_count', value)}
                onCommit={(frame_count) => setParams({ frame_count })}
              />
            </div>
          )}
          {more.frameDuration && (
            <div className={ROW_CLASS}>
              <span className={ROW_LABEL_CLASS}>每帧时长（ms）</span>
              <GifParamInput
                label="每帧时长（ms）"
                value={params.frame_duration_ms}
                control={parameterControls.frame_duration_ms}
                getReason={(value) => valueReason('frame_duration_ms', value)}
                onCommit={(frame_duration_ms) => setParams({ frame_duration_ms })}
              />
            </div>
          )}
          {more.background && (
            <div className={ROW_CLASS} {...backgroundHintEvents}>
              <span className={ROW_LABEL_CLASS}>背景</span>
              <div className="w-28">
                <Select {...backgroundProps} className={selectClass} />
              </div>
              {backgroundHint}
            </div>
          )}
          {more.compression && (
            <div
              className={ROW_CLASS}
              onMouseEnter={compressionHint.show}
              onMouseLeave={(e) => {
                if (!e.currentTarget.contains(document.activeElement)) compressionHint.hide()
              }}
              onTouchStart={compressionHint.startTouch}
              onTouchEnd={compressionHint.clearTimer}
              onTouchCancel={compressionHint.hide}
              onClick={compressionHint.show}
            >
              <span className={ROW_LABEL_CLASS}>压缩率</span>
              <input
                aria-label="压缩率"
                value={outputCompressionInput}
                onFocus={compressionHint.show}
                onChange={(e) => {
                  setOutputCompressionInput(e.target.value)
                  compressionHint.show()
                }}
                onBlur={() => {
                  compressionHint.hide()
                  commitOutputCompression()
                }}
                disabled={Boolean(parameterControls.output_compression.disabledReason)}
                type="number"
                min={parameterControls.output_compression.min}
                max={parameterControls.output_compression.max}
                placeholder={parameterControls.output_compression.min !== undefined ? `${parameterControls.output_compression.min}-${parameterControls.output_compression.max}` : undefined}
                className={`w-28 px-3 py-1.5 rounded-xl border border-transparent focus:border-blue-300 dark:focus:border-blue-500/50 focus:outline-none text-xs transition-all duration-200 ${
                  parameterControls.output_compression.disabledReason
                    ? 'bg-black/[0.03] dark:bg-white/[0.04] opacity-50 cursor-not-allowed'
                    : 'bg-black/[0.04] dark:bg-white/[0.06]'
                  }`}
              />
              <ButtonTooltip
                visible={compressionHint.visible && Boolean(compressionReason)}
                text={compressionReason}
              />
            </div>
          )}
          {more.moderation && (
            <div
              className={ROW_CLASS}
              onMouseEnter={moderationHint.show}
              onMouseLeave={moderationHint.hide}
              onTouchStart={moderationHint.startTouch}
              onTouchEnd={moderationHint.clearTimer}
              onTouchCancel={moderationHint.hide}
              onClick={moderationHint.show}
            >
              <span className={ROW_LABEL_CLASS}>审核</span>
              <div className="w-28">
                <Select
                  value={moderationDisabled ? 'auto' : params.moderation}
                  onChange={(val) => {
                    if (!moderationDisabled) setParams({ moderation: val as TaskParams['moderation'] })
                  }}
                  options={parameterControls.moderation.options ?? []}
                  disabled={moderationDisabled}
                  className={moderationDisabled ? CONTROL_DISABLED_CLASS : selectClass}
                />
              </div>
              <ButtonTooltip
                visible={moderationDisabled && moderationHint.visible}
                text={parameterControls.moderation.disabledReason}
              />
            </div>
          )}
        </ParamPopoverChip>
      )}
      {showBatch && (
        <ParamPopoverChip label="批量" summary={batchSummary} active={batchEnabled || Boolean(batchProgress)} className="sm:shrink-0">
          <div className={ROW_CLASS}>
            <span className={ROW_LABEL_CLASS}>多提示词批量提交</span>
            <Switch
              checked={batchEnabled}
              disabled={Boolean(batchProgress)}
              label="多提示词批量提交"
              onToggle={() => onBatchChange({ batchPromptEnabled: !batchEnabled })}
            />
          </div>
          {batchEnabled && (
            <>
              <div className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>执行方式</span>
                <div className="w-28">
                  <Select
                    value={batchMode}
                    onChange={(val) => onBatchChange({ batchPromptMode: val as BatchPromptMode })}
                    options={[
                      { label: '排队', value: 'queue' },
                      { label: '并发', value: 'concurrent' },
                    ]}
                    disabled={Boolean(batchProgress)}
                    className={batchProgress ? CONTROL_DISABLED_CLASS : selectClass}
                  />
                </div>
              </div>
              {batchMode === 'concurrent' && (
                <div className={ROW_CLASS}>
                  <span className={ROW_LABEL_CLASS}>限制并发数</span>
                  <Switch
                    checked={batchConcurrencyLimited}
                    disabled={Boolean(batchProgress)}
                    label="限制并发数"
                    onToggle={() => onBatchChange({ batchPromptConcurrencyLimited: !batchConcurrencyLimited })}
                  />
                </div>
              )}
              {batchMode === 'concurrent' && batchConcurrencyLimited && (
                <div className={ROW_CLASS}>
                  <span className={ROW_LABEL_CLASS}>并发数</span>
                  <ConcurrencyInput
                    value={batchConcurrency}
                    disabled={Boolean(batchProgress)}
                    onCommit={(value) => onBatchChange({ batchPromptConcurrency: value })}
                  />
                </div>
              )}
              {batchMode === 'concurrent' && !batchConcurrencyLimited && (
                <p className="rounded-lg bg-amber-500/[0.1] px-2.5 py-2 text-[11px] leading-relaxed text-amber-700 dark:bg-amber-500/[0.14] dark:text-amber-400/90">
                  不限制并发时会同时发出全部请求，提示词较多时可能导致{isTauri ? '客户端' : '浏览器'}卡顿甚至崩溃，也容易触发服务商限流。
                </p>
              )}
              <p className="text-[11px] leading-relaxed text-gray-400 dark:text-gray-500">
                提示词之间空两行分隔，当前共 {batchPromptCount} 条；参考图和参数对每条提示词都生效。
              </p>
            </>
          )}
          {batchProgress && (
            <div className={ROW_CLASS}>
              <span className={ROW_LABEL_CLASS}>
                已完成 {batchProgress.finished} / {batchProgress.total}
              </span>
              <button
                type="button"
                onClick={onStopBatch}
                className="rounded-xl bg-red-500/[0.12] px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/[0.18] dark:bg-red-500/[0.18] dark:text-red-400/90 dark:hover:bg-red-500/[0.25]"
              >
                停止批量
              </button>
            </div>
          )}
        </ParamPopoverChip>
      )}
    </div>
  )
}
