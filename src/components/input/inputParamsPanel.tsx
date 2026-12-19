import { useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { t, translateMessage, useLanguage } from '../../lib/i18n'
import { formatBackgroundLabel } from '../../lib/paramDisplay'
import type { ApiProfile, BatchPromptMode, TaskParams } from '../../types'
import { stopBatchPrompts, useStore } from '../../store'
import { DEFAULT_BATCH_PROMPT_CONCURRENCY } from '../../lib/batchPrompts'
import { isTauri } from '../../lib/platform'
import { getImageParameterPatch, supportsResponsesApi, type resolveImageSpec } from '../../domain/image'
import type { ApiProfileModelGroup } from '../../providers/profileConfig'
import { useHintTooltip } from '../../hooks/useHintTooltip'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import { BoundedNumberInput } from '../BoundedNumberInput'
import Select from '../Select'
import { Switch } from '../Switch'
import ModelPicker from './ModelPicker'
import ButtonTooltip from './buttonTooltip'
import ParamPopoverChip, { CHIP_BASE_CLASS, CHIP_IDLE_CLASS } from './paramPopoverChip'
import NumberParamInput, { useNumberParam } from './NumberParamInput'

const CHIP_CLASS = `${CHIP_BASE_CLASS} ${CHIP_IDLE_CLASS}`
const CHIP_DISABLED_CLASS = 'h-8 px-3.5 rounded-full bg-fill-subtle opacity-50 cursor-not-allowed text-xs text-fg-body'
// 与下拉框同高，开关行和下拉框行的间距保持一致
const ROW_CLASS = 'relative flex min-h-[30px] items-center justify-between gap-3'
const ROW_LABEL_CLASS = 'text-fg-muted'
const CONTROL_DISABLED_CLASS = 'px-3 py-1.5 rounded-xl border border-transparent bg-fill opacity-50 cursor-not-allowed text-xs transition-all duration-200'

const SELECT_CLASS = 'px-3 py-1.5 rounded-xl border border-transparent bg-fill hover:bg-fill-hover text-xs transition-all duration-200'

function HintBox({
  hint,
  className,
  focusable = false,
  clickToShow = true,
  children,
}: {
  hint?: string
  className: string
  focusable?: boolean
  clickToShow?: boolean
  children: ReactNode | ((onMenuOpenChange: (open: boolean) => void) => ReactNode)
}) {
  const tooltip = useHintTooltip({ enabled: () => Boolean(hint) })
  const onMenuOpenChange = useCallback((open: boolean) => {
    if (open) tooltip.hide()
  }, [tooltip.hide])
  useEffect(() => {
    if (!hint) tooltip.hide()
  }, [hint, tooltip.hide])
  const content = typeof children === 'function' ? children(onMenuOpenChange) : children
  if (!hint) return <div className={className}>{content}</div>
  return (
    <div
      className={className}
      onMouseEnter={tooltip.show}
      onMouseLeave={tooltip.hide}
      onTouchStart={tooltip.startTouch}
      onTouchEnd={tooltip.clearTimer}
      onTouchCancel={tooltip.hide}
      onClick={clickToShow ? tooltip.show : undefined}
      onFocus={focusable ? tooltip.show : undefined}
      onBlur={focusable ? tooltip.hide : undefined}
      tabIndex={focusable ? 0 : undefined}
    >
      {content}
      <ButtonTooltip visible={tooltip.visible} text={hint} />
    </div>
  )
}

function ParameterSelect({ disabledReason, ...props }: ComponentProps<typeof Select> & { disabledReason?: string }) {
  return (
    <HintBox hint={disabledReason && translateMessage(disabledReason)} focusable={Boolean(disabledReason)} clickToShow={Boolean(disabledReason)} className="relative max-sm:flex-auto sm:shrink-0">
      <Select {...props} disabled={Boolean(disabledReason)} className={disabledReason ? CHIP_DISABLED_CLASS : CHIP_CLASS} />
    </HintBox>
  )
}

function ImageSearchToggle({ label, hint: hintText, checked, reason, onToggle }: { label: string; hint: string; checked: boolean; reason?: string; onToggle: () => void }) {
  return (
    <HintBox hint={reason == null ? hintText : translateMessage(reason)} focusable={Boolean(reason)} clickToShow={Boolean(reason)} className={ROW_CLASS}>
      <span className={ROW_LABEL_CLASS}>{label}</span>
      <Switch label={label} checked={checked} disabled={Boolean(reason)} onChange={() => onToggle()} />
    </HintBox>
  )
}

function FrameInput({ label, field, spec }: {
  label: string
  field: 'frame_count' | 'frame_duration_ms'
  spec: ReturnType<typeof resolveImageSpec>
}) {
  const param = useNumberParam(spec, field)
  const [focused, setFocused] = useState(false)
  const reason = param.input.trim() ? param.reason : undefined
  return (
    <>
      <NumberParamInput
        param={param}
        label={label}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        blurOnEnter
        className="input-field w-28 px-3 py-1.5 text-xs transition-all duration-200"
      />
      <ButtonTooltip visible={focused && Boolean(reason)} text={reason && translateMessage(reason)} />
    </>
  )
}

interface Props {
  spec: ReturnType<typeof resolveImageSpec>
  activeProfile: ApiProfile
  modelGroups: ApiProfileModelGroup[]
  getModelUnsupportedReason?: (profileId: string, model: string) => string | null
  canSwitchProfile: boolean
  onModelChange: (profileId: string, model: string) => void
  onOpenSettings: () => void
  autoSizeReason?: string
  onOpenSizePicker: () => void
  showBatch: boolean
  batchEnabled: boolean
  batchPromptCount: number
}

export default function InputParamsPanel({
  spec, activeProfile, modelGroups, getModelUnsupportedReason, canSwitchProfile, onModelChange, onOpenSettings,
  autoSizeReason, onOpenSizePicker, showBatch, batchEnabled, batchPromptCount,
}: Props) {
  useLanguage()
  const params = spec.params
  const parameterControls = spec.controls
  const valueReason = spec.output.valueReason
  const setParams = useStore((s) => s.setParams)
  const agentAutoImageCount = useStore((s) => s.appMode === 'agent')
  const batchMode = useStore((s) => s.settings.batchPromptMode)
  const batchConcurrencyLimited = useStore((s) => s.settings.batchPromptConcurrencyLimited)
  const batchConcurrency = useStore((s) => s.settings.batchPromptConcurrency)
  const batchProgress = useStore((s) => s.batchProgress)
  const onBatchChange = useStore((s) => s.setSettings)

  const count = useNumberParam(spec, 'n', agentAutoImageCount)
  const compression = useNumberParam(spec, 'output_compression')
  const compressionReason = compression.control.disabledReason ?? compression.reason
    ?? (compression.control.allowedValues ? t('inputParamsPanel.availableCompressionValues', { allowedValues: compression.control.allowedValues.join(t('common.separator')) }) : undefined)
  const streamConcurrentByN = !agentAutoImageCount && supportsResponsesApi(activeProfile.provider) && activeProfile.streamImages === true
    && Number(count.input) > 1 && spec.output.canSplit
  const countReason = count.control.disabledReason ?? count.reason
  const nLimitHintText = countReason != null ? translateMessage(countReason)
    : count.control.allowedValues ? t('inputParamsPanel.availableImageCounts', { allowedValues: count.control.allowedValues.join(t('common.separator')) })
    : t('inputParamsPanel.maximumImageCount', { value: count.control.max ?? spec.output.limit })
  const hasCountHint = Boolean(count.control.disabledReason || count.control.allowedValues)
  const nLimitHint = useHintTooltip({ autoHideMs: 2000 })
  const streamConcurrentHint = useHintTooltip({ enabled: () => streamConcurrentByN })
  const compressionHint = useHintTooltip()

  // 折叠时也展示弹层内每一项的当前值，不支持的参数不显示
  const thinkingReason = parameterControls.thinking_level.disabledReason
  const complexityReason = parameterControls.complexity.disabledReason
  const qualityDisabled = Boolean(parameterControls.quality.disabledReason)
  const formatDisabled = Boolean(parameterControls.output_format.disabledReason)
  const moderationDisabled = Boolean(parameterControls.moderation.disabledReason)
  const safetyToleranceDisabled = Boolean(parameterControls.safety_tolerance.disabledReason)
  const safetyToleranceValue = params.safety_tolerance ?? '4'
  const safetyToleranceHintText = translateMessage(parameterControls.safety_tolerance.disabledReason ?? parameterControls.safety_tolerance.hint ?? '')
  const sizeReason = parameterControls.size.disabledReason ?? autoSizeReason
  const sizeHintText = sizeReason != null ? translateMessage(sizeReason)
    : activeProfile.codexCli ? t('inputParamsPanel.codexCliHasNoSizeParameterThe') : undefined
  const thinkingValue = params.thinking_level ?? 'auto'
  const background = params.background ?? 'auto'
  const backgroundHintText = translateMessage(parameterControls.background.disabledReason ?? parameterControls.background.hint ?? '')
  const backgroundProps = {
    value: background,
    disabled: Boolean(parameterControls.background.disabledReason),
    options: parameterControls.background.options?.map((option) => ({ ...option, label: formatBackgroundLabel(String(option.value)) })) ?? [],
    onChange: (val: string) => setParams(getImageParameterPatch(params, { background: val as TaskParams['background'] })),
  }
  const backgroundLabel = backgroundProps.options.find((option) => option.value === background)?.label ?? formatBackgroundLabel('auto')
  const transparentControl = parameterControls.transparent_output
  const transparentHintText = translateMessage(transparentControl.disabledReason ?? transparentControl.hint ?? '')
  const transparentProps = {
    value: String(params.transparent_output),
    onChange: (value: string) => setParams({ transparent_output: value === 'true' }),
    options: transparentControl.options ?? [],
    disabled: Boolean(transparentControl.disabledReason),
  }
  const inlineFormat = spec.output.family === 'seedream'
  const inlineTransparent = spec.output.family === 'grok'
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
    safetyTolerance: parameterControls.safety_tolerance.visible,
  }
  const moreSummary = [
    more.thinking && !thinkingReason && t('inputParamsPanel.thinking', { thinkingValue }),
    more.googleSearch && params.google_search && !parameterControls.google_search.disabledReason && 'Google Search',
    more.imageSearch && params.image_search && !parameterControls.image_search.disabledReason && 'Image Search',
    more.transparent && t('inputParamsPanel.transparent', { value: Boolean(params.transparent_output) }),
    more.complexity && !complexityReason && t('inputParamsPanel.complexity', { complexity: params.complexity }),
    more.format && params.output_format.toUpperCase(),
    more.frameCount && t('inputParamsPanel.frames', { value: params.frame_count }),
    more.background && !parameterControls.background.disabledReason && t('inputParamsPanel.background', { backgroundLabel }),
    more.compression && !parameterControls.output_compression.disabledReason && t('inputParamsPanel.compression', { value: compression.input || t('common.default') }),
    more.moderation && !moderationDisabled && t('inputParamsPanel.moderation', { moderation: params.moderation }),
    more.safetyTolerance && !safetyToleranceDisabled && t('inputParamsPanel.safetyTolerance', { safetyToleranceValue }),
  ].filter(Boolean).join(' · ')
  const settingsSummary = [
    activeProfile.model,
    spec.sizePolicy.mode === 'aspect-ratio' ? `${params.aspect_ratio ?? 'auto'} ${params.resolution ?? 'auto'}` : params.size,
    parameterControls.quality.visible && `${t('common.quality')} ${params.quality}`,
    `${t('common.count')} ${count.input || '1'}`,
    moreSummary,
  ].filter(Boolean).join(' · ')
  const prefix = (text: string) => <span className="mr-1.5 text-fg-faint">{text}</span>

  const batchSummary = batchProgress
    ? `${batchProgress.finished}/${batchProgress.total}`
    : batchEnabled ? t('inputParamsPanel.prompts', { batchPromptCount }) : undefined

  return (
    <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0 text-xs">
      <ParamPopoverChip mobileMenu label={t('common.settings')} summary={settingsSummary}>
        <div className="min-w-0 max-w-full max-sm:flex-auto">
          <ModelPicker
            value={activeProfile.model}
            groups={modelGroups}
            activeProfileId={activeProfile.id}
            canSwitchProfile={canSwitchProfile}
            getUnsupportedReason={getModelUnsupportedReason}
            onChange={onModelChange}
            onOpenSettings={onOpenSettings}
          />
        </div>
        {spec.sizePolicy.mode === 'aspect-ratio' && (
          <>
            <ParameterSelect
              value={params.aspect_ratio ?? 'auto'}
              onChange={(value) => setParams({ aspect_ratio: String(value) })}
              options={parameterControls.aspect_ratio.options ?? []}
              disabledReason={parameterControls.aspect_ratio.disabledReason}
              prefix={prefix(t('common.aspectRatio'))}
              menuClassName="min-w-max"
            />
            <ParameterSelect
              value={params.resolution ?? 'auto'}
              onChange={(value) => setParams({ resolution: String(value) })}
              options={parameterControls.resolution.options ?? []}
              disabledReason={parameterControls.resolution.disabledReason}
              prefix={prefix(t('common.resolution'))}
              menuClassName="min-w-max"
            />
          </>
        )}
        {spec.sizePolicy.mode !== 'aspect-ratio' && (
          <HintBox hint={sizeHintText} className="relative max-sm:flex-auto sm:shrink-0">
            <button
              type="button"
              onClick={() => {
                dismissAllTooltips()
                onOpenSizePicker()
              }}
              disabled={Boolean(parameterControls.size.disabledReason)}
              className={`flex w-full items-center ${parameterControls.size.disabledReason ? CHIP_DISABLED_CLASS : CHIP_CLASS}`}
            >
              {prefix(t('common.size'))}
              <span className="font-mono">{params.size}</span>
            </button>
          </HintBox>
        )}
        {parameterControls.quality.visible && (
          <HintBox hint={translateMessage(parameterControls.quality.disabledReason ?? '')} className="relative max-sm:flex-auto sm:shrink-0">
            <Select
              value={params.quality}
              onChange={(value) => setParams({ quality: value as TaskParams['quality'] })}
              options={parameterControls.quality.options ?? []}
              disabled={qualityDisabled}
              prefix={prefix(t('common.quality'))}
              menuClassName="min-w-max"
              className={qualityDisabled ? CHIP_DISABLED_CLASS : CHIP_CLASS}
            />
          </HintBox>
        )}
        <label
          className={`relative flex items-center max-sm:flex-auto sm:shrink-0 ${parameterControls.n.disabledReason ? CHIP_DISABLED_CLASS : `${CHIP_CLASS} cursor-text`}`}
          onMouseEnter={() => {
            if (hasCountHint) nLimitHint.show()
            streamConcurrentHint.show()
          }}
          onMouseLeave={() => {
            nLimitHint.hide()
            streamConcurrentHint.hide()
          }}
          onTouchStart={() => {
            if (hasCountHint) nLimitHint.startTouch()
            streamConcurrentHint.startTouch()
          }}
          onTouchEnd={() => {
            nLimitHint.clearTimer()
            streamConcurrentHint.clearTimer()
          }}
          onTouchCancel={() => {
            nLimitHint.clearTimer()
            nLimitHint.hide()
            streamConcurrentHint.hide()
          }}
          onClick={() => {
            if (hasCountHint) nLimitHint.show()
            streamConcurrentHint.show()
          }}
        >
          {prefix(t('common.count'))}
          <NumberParamInput
            param={count}
            fitWidth
            onEdit={(invalid) => invalid ? nLimitHint.show() : nLimitHint.hide()}
            onFocus={() => { if (hasCountHint) nLimitHint.show() }}
            onBlur={nLimitHint.hide}
            onLimit={nLimitHint.show}
            className="bg-transparent text-xs focus:outline-none disabled:cursor-not-allowed [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <ButtonTooltip visible={nLimitHint.visible} text={nLimitHintText} />
          <ButtonTooltip visible={streamConcurrentByN && streamConcurrentHint.visible && !nLimitHint.visible} text={t('inputParamsPanel.multipleImagesAreRequestedIndividuallyInParallel')} />
        </label>

        {inlineFormat && parameterControls.output_format.visible && (
          <ParameterSelect
            value={params.output_format}
            disabledReason={parameterControls.output_format.disabledReason}
            onChange={(val) => setParams(getImageParameterPatch(params, { output_format: val as TaskParams['output_format'] }))}
            options={parameterControls.output_format.options ?? []}
            prefix={prefix(t('common.format'))}
          />
        )}
        {inlineFormat && parameterControls.background.visible && (
          <HintBox hint={backgroundHintText} className="relative max-sm:flex-auto sm:shrink-0">
            {(onOpenChange) => (
              <Select {...backgroundProps} onOpenChange={onOpenChange} prefix={prefix(t('common.background'))} className={backgroundProps.disabled ? CHIP_DISABLED_CLASS : CHIP_CLASS} />
            )}
          </HintBox>
        )}
        {parameterControls.watermark.visible && (
          <ParameterSelect
            value={String(params.watermark ?? false)}
            onChange={(val) => setParams({ watermark: val === 'true' })}
            options={parameterControls.watermark.options ?? []}
            disabledReason={parameterControls.watermark.disabledReason}
            prefix={prefix(t('common.watermark'))}
          />
        )}
        {inlineTransparent && transparentControl.visible && (
          <HintBox hint={transparentHintText} className="relative max-sm:flex-auto sm:shrink-0">
            {(onOpenChange) => (
              <Select {...transparentProps} onOpenChange={onOpenChange} prefix={prefix(t('common.transparentBackground'))} menuClassName="min-w-max" className={transparentProps.disabled ? CHIP_DISABLED_CLASS : CHIP_CLASS} />
            )}
          </HintBox>
        )}
        {Object.values(more).some(Boolean) && (
          // 按 5rem 参与换行判断，再伸展到摘要全宽：空间不足时先截断摘要，连 5rem 都放不下才换行
          <ParamPopoverChip label={t('inputParamsPanel.more')} summary={moreSummary} inlineMobile className="sm:basis-20 sm:grow sm:max-w-max">
            {more.thinking && (
              <HintBox hint={thinkingReason && translateMessage(thinkingReason)} className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('common.thinkingLevel')}</span>
                <div className="w-28">
                  <Select
                    value={thinkingValue}
                    onChange={(value) => setParams({ thinking_level: value as TaskParams['thinking_level'] })}
                    options={parameterControls.thinking_level.options ?? []}
                    disabled={Boolean(thinkingReason)}
                    className={thinkingReason ? CONTROL_DISABLED_CLASS : SELECT_CLASS}
                  />
                </div>
              </HintBox>
            )}
            {more.googleSearch && (
              <ImageSearchToggle
                label="Google Search"
                hint={t('inputParamsPanel.searchTheWebForInformationToGuide')}
                checked={Boolean(params.google_search)}
                reason={parameterControls.google_search.disabledReason ?? valueReason('google_search', !params.google_search)}
                onToggle={() => setParams({ google_search: !params.google_search })}
              />
            )}
            {more.imageSearch && (
              <ImageSearchToggle
                label="Image Search"
                hint={t('inputParamsPanel.searchTheWebForVisualReferences')}
                checked={Boolean(params.image_search)}
                reason={parameterControls.image_search.disabledReason ?? valueReason('image_search', !params.image_search)}
                onToggle={() => setParams({ image_search: !params.image_search })}
              />
            )}
            {more.transparent && (
              <HintBox hint={transparentHintText} className={ROW_CLASS}>
                {(onOpenChange) => (
                  <>
                    <span className={ROW_LABEL_CLASS}>{t('common.transparentBackground')}</span>
                    <div className="w-28">
                      <Select {...transparentProps} onOpenChange={onOpenChange} className={transparentProps.disabled ? CONTROL_DISABLED_CLASS : SELECT_CLASS} />
                    </div>
                  </>
                )}
              </HintBox>
            )}
            {more.complexity && (
              <HintBox hint={complexityReason && translateMessage(complexityReason)} className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('common.complexity')}</span>
                <div className="w-28">
                  <Select
                    value={complexityReason ? 'auto' : params.complexity}
                    onChange={(val) => {
                      if (!complexityReason) setParams({ complexity: val as TaskParams['complexity'] })
                    }}
                    options={parameterControls.complexity.options ?? []}
                    disabled={Boolean(complexityReason)}
                    className={complexityReason ? CONTROL_DISABLED_CLASS : SELECT_CLASS}
                  />
                </div>
              </HintBox>
            )}
            {more.format && (
              <HintBox hint={translateMessage(parameterControls.output_format.disabledReason ?? '')} className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('common.format')}</span>
                <div className="w-28">
                  <Select
                    value={params.output_format}
                    onChange={(val) => {
                      if (formatDisabled) return
                      setParams(getImageParameterPatch(params, { output_format: val as TaskParams['output_format'] }))
                    }}
                    options={parameterControls.output_format.options ?? []}
                    disabled={formatDisabled}
                    className={formatDisabled ? CONTROL_DISABLED_CLASS : SELECT_CLASS}
                  />
                </div>
              </HintBox>
            )}
            {more.frameCount && (
              <div className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('common.frameCount')}</span>
                <FrameInput label={t('common.frameCount')} field="frame_count" spec={spec} />
              </div>
            )}
            {more.frameDuration && (
              <div className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('inputParamsPanel.frameDurationMs')}</span>
                <FrameInput label={t('inputParamsPanel.frameDurationMs')} field="frame_duration_ms" spec={spec} />
              </div>
            )}
            {more.background && (
              <HintBox hint={backgroundHintText} className={ROW_CLASS}>
                {(onOpenChange) => (
                  <>
                    <span className={ROW_LABEL_CLASS}>{t('common.background')}</span>
                    <div className="w-28">
                      <Select {...backgroundProps} onOpenChange={onOpenChange} className={backgroundProps.disabled ? CONTROL_DISABLED_CLASS : SELECT_CLASS} />
                    </div>
                  </>
                )}
              </HintBox>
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
                <span className={ROW_LABEL_CLASS}>{t('common.compression')}</span>
                <NumberParamInput
                  label={t('common.compression')}
                  param={compression}
                  onFocus={compressionHint.show}
                  onEdit={compressionHint.show}
                  onBlur={compressionHint.hide}
                  placeholder={parameterControls.output_compression.min !== undefined ? `${parameterControls.output_compression.min}-${parameterControls.output_compression.max}` : undefined}
                  className={`input-field w-28 px-3 py-1.5 text-xs transition-all duration-200 ${
                    parameterControls.output_compression.disabledReason
                      ? 'bg-fill-subtle opacity-50 cursor-not-allowed'
                      : ''
                    }`}
                />
                <ButtonTooltip
                  visible={compressionHint.visible && Boolean(compressionReason)}
                  text={compressionReason && translateMessage(compressionReason)}
                />
              </div>
            )}
            {more.moderation && (
              <HintBox hint={translateMessage(parameterControls.moderation.disabledReason ?? '')} className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('common.moderation')}</span>
                <div className="w-28">
                  <Select
                    value={moderationDisabled ? 'auto' : params.moderation}
                    onChange={(val) => {
                      if (!moderationDisabled) setParams({ moderation: val as TaskParams['moderation'] })
                    }}
                    options={parameterControls.moderation.options ?? []}
                    disabled={moderationDisabled}
                    className={moderationDisabled ? CONTROL_DISABLED_CLASS : SELECT_CLASS}
                  />
                </div>
              </HintBox>
            )}
            {more.safetyTolerance && (
              <HintBox hint={safetyToleranceHintText} focusable={safetyToleranceDisabled} clickToShow={safetyToleranceDisabled} className={ROW_CLASS}>
                {(onOpenChange) => (
                  <>
                    <span className={ROW_LABEL_CLASS}>{t('common.safetyTolerance')}</span>
                    <div className="w-28">
                      <Select
                        value={safetyToleranceDisabled ? '4' : safetyToleranceValue}
                        onChange={(val) => {
                          if (!safetyToleranceDisabled) setParams({ safety_tolerance: val as TaskParams['safety_tolerance'] })
                        }}
                        onOpenChange={onOpenChange}
                        options={parameterControls.safety_tolerance.options ?? []}
                        disabled={safetyToleranceDisabled}
                        className={safetyToleranceDisabled ? CONTROL_DISABLED_CLASS : SELECT_CLASS}
                      />
                    </div>
                  </>
                )}
              </HintBox>
            )}
          </ParamPopoverChip>
        )}
      </ParamPopoverChip>
      {showBatch && (
        <ParamPopoverChip label={t('inputParamsPanel.batch')} summary={batchSummary} active={batchEnabled || Boolean(batchProgress)} className="sm:shrink-0">
          <div className={ROW_CLASS}>
            <span className={ROW_LABEL_CLASS}>{t('inputParamsPanel.submitMultiplePrompts')}</span>
            <Switch
              checked={batchEnabled}
              disabled={Boolean(batchProgress)}
              label={t('inputParamsPanel.submitMultiplePrompts')}
              onChange={(checked) => onBatchChange({ batchPromptEnabled: checked })}
            />
          </div>
          {batchEnabled && (
            <>
              <div className={ROW_CLASS}>
                <span className={ROW_LABEL_CLASS}>{t('inputParamsPanel.runMode')}</span>
                <div className="w-28">
                  <Select
                    value={batchMode}
                    onChange={(val) => onBatchChange({ batchPromptMode: val as BatchPromptMode })}
                    options={[
                      { label: t('inputParamsPanel.queue'), value: 'queue' },
                      { label: t('inputParamsPanel.parallel'), value: 'concurrent' },
                    ]}
                    disabled={Boolean(batchProgress)}
                    className={batchProgress ? CONTROL_DISABLED_CLASS : SELECT_CLASS}
                  />
                </div>
              </div>
              {batchMode === 'concurrent' && (
                <div className={ROW_CLASS}>
                  <span className={ROW_LABEL_CLASS}>{t('inputParamsPanel.limitConcurrency')}</span>
                  <Switch
                    checked={batchConcurrencyLimited}
                    disabled={Boolean(batchProgress)}
                    label={t('inputParamsPanel.limitConcurrency')}
                    onChange={(checked) => onBatchChange({ batchPromptConcurrencyLimited: checked })}
                  />
                </div>
              )}
              {batchMode === 'concurrent' && batchConcurrencyLimited && (
                <div className={ROW_CLASS}>
                  <span className={ROW_LABEL_CLASS}>{t('inputParamsPanel.concurrentRequests')}</span>
                  <BoundedNumberInput
                    label={t('inputParamsPanel.concurrentRequests')}
                    value={batchConcurrency}
                    min={1}
                    disabled={Boolean(batchProgress)}
                    getWarning={(next) => next > DEFAULT_BATCH_PROMPT_CONCURRENCY
                      ? (isTauri
                        ? t('inputParamsPanel.moreThanParallelRequestsMaySlowDown', { value: DEFAULT_BATCH_PROMPT_CONCURRENCY })
                        : t('inputParamsPanel.moreThanParallelRequestsMaySlowDown2', { value: DEFAULT_BATCH_PROMPT_CONCURRENCY }))
                      : undefined}
                    onCommit={(value) => onBatchChange({ batchPromptConcurrency: value })}
                    className={`input-field w-28 px-3 py-1.5 text-xs transition-all duration-200 ${
                      batchProgress ? 'bg-fill-subtle opacity-50 cursor-not-allowed' : ''
                    }`}
                  />
                </div>
              )}
              {batchMode === 'concurrent' && !batchConcurrencyLimited && (
                <p className="rounded-lg bg-amber-500/[0.1] px-2.5 py-2 text-[11px] leading-relaxed text-amber-700 dark:bg-amber-500/[0.14] dark:text-amber-400/90">
                  {isTauri ? t('inputParamsPanel.unlimitedConcurrencyWarningDesktop') : t('inputParamsPanel.unlimitedConcurrencyWarningWeb')}
                </p>
              )}
              <p className="text-[11px] leading-relaxed text-fg-faint">
                {t('inputParamsPanel.batchPromptFormatHint', { count: batchPromptCount })}
              </p>
            </>
          )}
          {batchProgress && (
            <div className={ROW_CLASS}>
              <span className={ROW_LABEL_CLASS}>
                {t('inputParamsPanel.completedProgress', { finished: batchProgress.finished, total: batchProgress.total })}
              </span>
              <button
                type="button"
                onClick={stopBatchPrompts}
                className="btn-danger-soft rounded-xl px-3 py-1.5 text-xs font-medium transition-colors"
              >
                {t('inputParamsPanel.stopBatch')}
              </button>
            </div>
          )}
        </ParamPopoverChip>
      )}
    </div>
  )
}
