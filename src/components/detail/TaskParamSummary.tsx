import type { ReactNode } from 'react'
import type { TaskParams, TaskRecord } from '../../types'
import { IMAGE_PARAMETER_SCHEMA as schema, getImageModelFieldsForProfile, supportsOutputCompression } from '../../domain/image'
import { getImageActualParams } from '../../lib/imageActualParams'
import { DetailParamValue, formatBackgroundLabel, supportsTaskParam } from '../../lib/paramDisplay'
import type { getTaskOutputSlots } from '../../lib/taskState'
import { getApiProfileDisplayName } from '../../lib/profileDisplay'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { useStore } from '../../store'
import { t, useLanguage } from '../../lib/i18n'

interface TaskParamSummaryProps {
  task: TaskRecord
  slot?: ReturnType<typeof getTaskOutputSlots>[number]
  imageSize: string
  isAgentTask: boolean
}

interface ParamCard {
  label: string
  visible: boolean | undefined
  value: ReactNode
  layout?: 'inline' | 'wrap'
}

export default function TaskParamSummary({ task, slot, imageSize, isAgentTask }: TaskParamSummaryProps) {
  useLanguage()
  const settings = useStore((s) => s.settings)
  const params = task.params
  const fields = getImageModelFieldsForProfile({ provider: task.apiProvider ?? 'openai', apiMode: task.apiMode ?? 'images', model: task.apiModel ?? '' })
  const snapshot = slot?.imageId ? task.actualParamsByImage?.[slot.imageId] ?? task.actualParams
    : slot?.remoteOutput ? slot.remoteOutput.actualParams ?? {} : task.actualParams
  const actual = getImageActualParams(task, imageSize, snapshot)
  const hasRatio = Boolean(params.aspect_ratio && params.aspect_ratio !== 'custom')
  const hasBackground = fields.background && supportsTaskParam(task, 'background')
  const transparent = Boolean(params.transparent_output || task.transparentOutput)
  const background = params.background ?? (transparent ? 'transparent' : 'auto')
  const backgroundText = formatBackgroundLabel(schema.background.choices?.includes(background) ? background : 'auto')
  const failed = slot?.imageId && task.transparentOutput && task.transparentOriginalImages?.[slot.outputImageIndex] === ''
  const search = [
    fields.google_search && params.google_search && schema.google_search.label,
    fields.image_search && params.image_search && schema.image_search.label,
  ].filter(Boolean).join(', ')
  const gif = fields.gif && params.output_format === 'gif'
  const profileName = task.apiProfileName && getApiProfileDisplayName({ id: task.apiProfileId ?? '', name: task.apiProfileName })
  const showSourceInfo = Boolean(task.apiProvider || profileName || task.apiModel)

  const responseValue = (key: keyof TaskParams, tooltip?: string) => (
    <DetailParamValue task={task} paramKey={key} actualParams={actual} className="font-medium" tooltip={tooltip} />
  )
  const textValue = (value: ReactNode) => <span className="font-medium text-fg-body">{value}</span>
  const cards: ParamCard[] = [
    { label: t('common.aspectRatio'), visible: hasRatio, value: responseValue('aspect_ratio', t('common.actualImageValue')) },
    { label: t('common.resolution'), visible: Boolean(params.resolution), value: responseValue('resolution', t('common.actualImageValue')) },
    { label: t('common.size'), visible: !hasRatio && (supportsTaskParam(task, 'size') || Boolean(actual.size)), value: responseValue('size', t('common.actualImageValue')) },
    {
      label: t('common.quality'),
      visible: fields.quality && fields.supportsQuality?.(task.apiModel ?? '') !== false && (supportsTaskParam(task, 'quality') || actual.quality !== undefined),
      value: responseValue('quality'),
    },
    {
      label: t('common.thinkingLevel'),
      visible: fields.thinking_level && (task.paramSupport?.thinking ?? Boolean(params.thinking_level)),
      value: textValue(params.thinking_level ?? 'auto'),
    },
    { label: t('common.search'), visible: Boolean(search), value: search, layout: 'wrap' },
    {
      label: t('common.complexity'),
      visible: fields.complexity && (task.paramSupport?.complexity ?? params.complexity !== 'auto'),
      value: textValue(params.complexity),
    },
    { label: t('common.format'), visible: fields.output_format, value: responseValue('output_format') },
    {
      label: t('common.watermark'), visible: fields.watermark && supportsTaskParam(task, 'watermark'),
      value: textValue(String(params.watermark ?? false)), layout: 'inline',
    },
    {
      label: hasBackground ? t('common.background') : t('common.transparentBackground'),
      visible: hasBackground || (!fields.background && params.output_format !== 'jpeg') || transparent,
      value: <>
        {textValue(hasBackground ? backgroundText : String(transparent))}
        {failed && (
          <span className="ml-1.5 rounded bg-tint-red px-1 py-0.5 text-[10px] font-medium uppercase leading-none text-tone-red">
            {t('taskParamSummary.failed')}
          </span>
        )}
      </>,
    },
    { label: t('common.frameCount'), visible: gif && supportsTaskParam(task, 'frame_count'), value: textValue(params.frame_count) },
    { label: t('taskParamSummary.frameDuration'), visible: gif && supportsTaskParam(task, 'frame_duration_ms'), value: textValue(<>{params.frame_duration_ms} ms</>) },
    {
      label: t('common.compression'),
      visible: fields.output_compression && task.apiProvider !== 'fal' && supportsOutputCompression(params.output_format) &&
        (supportsTaskParam(task, 'output_compression') || actual.output_compression != null),
      value: responseValue('output_compression'),
    },
    {
      label: t('common.moderation'), visible: fields.moderation && task.apiProvider !== 'fal' && (supportsTaskParam(task, 'moderation') || actual.moderation !== undefined),
      value: responseValue('moderation'),
    },
    {
      label: t('common.safetyTolerance'),
      visible: Boolean(fields.safety_tolerance) && supportsTaskParam(task, 'safety_tolerance') && Boolean(params.safety_tolerance),
      value: textValue(params.safety_tolerance),
    },
    {
      label: t('common.count'), visible: !isAgentTask,
      value: <DetailParamValue task={task} paramKey="n" className="font-medium" />,
    },
  ]

  return (
    <>
      <h3 className="text-xs font-medium text-fg-faint uppercase tracking-wider mb-2">
        {t('taskParamSummary.parameters')}
      </h3>
      {showSourceInfo && (
        <div className="mb-2 min-w-0 overflow-hidden rounded-lg bg-fill-subtle px-3 py-2 text-xs">
          <span className="text-fg-faint">{t('taskParamSummary.source')}</span>
          <br />
          <div className="mt-0.5 overflow-x-auto hide-scrollbar whitespace-nowrap mask-edge-r pr-2">
            <span className="font-medium text-fg-body">{task.apiProvider ? getApiProviderDisplayLabel(settings, task.apiProvider) : t('taskParamSummary.unknown')}</span>
            <span className="text-fg-faint"> · {profileName || t('taskParamSummary.unknown')} · {task.apiModel || t('taskParamSummary.unknown')}</span>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 text-xs mb-4 min-w-0">
        {cards.filter((card) => card.visible).map((card) => (
          <div key={card.label} className="bg-fill-subtle rounded-lg px-3 py-2 min-w-0 overflow-hidden">
            <span className="text-fg-faint">{card.label}</span>
            <br />
            {card.layout === 'inline' ? card.value : (
              <div className={card.layout === 'wrap' ? 'mt-0.5 font-medium text-fg-body' : 'mt-0.5 overflow-x-auto hide-scrollbar whitespace-nowrap mask-edge-r pr-2'}>
                {card.value}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  )
}
