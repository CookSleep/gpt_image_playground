import type { ReactNode } from 'react'
import type { TaskParams, TaskRecord } from '../../types'
import { IMAGE_PARAMETER_SCHEMA as schema, formatParameterOptionLabel, getImageModelFamily, getImageModelFields, supportsOutputCompression } from '../../domain/image'
import { getImageActualParams } from '../../lib/imageActualParams'
import { DetailParamValue, supportsTaskParam } from '../../lib/paramDisplay'
import type { getTaskOutputSlots } from '../../lib/taskState'
import { getApiProviderLabel } from '../../providers/profileConfig'
import { useStore } from '../../store'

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
  const settings = useStore((s) => s.settings)
  const params = task.params
  const family = getImageModelFamily({ provider: task.apiProvider ?? 'openai', apiMode: task.apiMode ?? 'images', model: task.apiModel ?? '' })
  const fields = getImageModelFields(family)
  const snapshot = slot?.imageId ? task.actualParamsByImage?.[slot.imageId] ?? task.actualParams
    : slot?.remoteOutput ? slot.remoteOutput.actualParams ?? {} : task.actualParams
  const actual = getImageActualParams(task, imageSize, snapshot)
  const hasRatio = Boolean(params.aspect_ratio && params.aspect_ratio !== 'custom')
  const hasBackground = fields.background && supportsTaskParam(task, 'background')
  const transparent = Boolean(params.transparent_output || task.transparentOutput)
  const background = params.background ?? (transparent ? 'transparent' : 'auto')
  const backgroundText = formatParameterOptionLabel('background', schema.background.choices?.includes(background) ? background : 'auto')
  const failed = slot?.imageId && task.transparentOutput && task.transparentOriginalImages?.[slot.outputImageIndex] === ''
  const search = [
    fields.google_search && params.google_search && schema.google_search.label,
    fields.image_search && params.image_search && schema.image_search.label,
  ].filter(Boolean).join(', ')
  const gif = fields.gif && params.output_format === 'gif'
  const showSourceInfo = Boolean(task.apiProvider || task.apiProfileName || task.apiModel)

  const responseValue = (key: keyof TaskParams, tooltip?: string) => (
    <DetailParamValue task={task} paramKey={key} actualParams={actual} className="font-medium" tooltip={tooltip} />
  )
  const textValue = (value: ReactNode) => <span className="font-medium text-gray-700 dark:text-gray-300">{value}</span>
  const cards: ParamCard[] = [
    { label: schema.aspect_ratio.label, visible: hasRatio, value: responseValue('aspect_ratio', '图片实际值') },
    { label: schema.resolution.label, visible: Boolean(params.resolution), value: responseValue('resolution', '图片实际值') },
    { label: schema.size.label, visible: !hasRatio && (supportsTaskParam(task, 'size') || Boolean(actual.size)), value: responseValue('size', '图片实际值') },
    {
      label: schema.quality.label,
      visible: fields.quality && fields.supportsQuality?.(task.apiModel ?? '') !== false && (supportsTaskParam(task, 'quality') || actual.quality !== undefined),
      value: responseValue('quality'),
    },
    {
      label: schema.thinking_level.label,
      visible: fields.thinking_level && (task.paramSupport?.thinking ?? Boolean(params.thinking_level)),
      value: textValue(params.thinking_level ?? 'auto'),
    },
    { label: '搜索', visible: Boolean(search), value: search, layout: 'wrap' },
    {
      label: schema.complexity.label,
      visible: fields.complexity && (task.paramSupport?.complexity ?? params.complexity !== 'auto'),
      value: textValue(params.complexity),
    },
    { label: '格式', visible: fields.output_format, value: responseValue('output_format') },
    {
      label: schema.watermark.label, visible: fields.watermark && supportsTaskParam(task, 'watermark'),
      value: textValue(String(params.watermark ?? false)), layout: 'inline',
    },
    {
      label: hasBackground ? schema.background.label : schema.transparent_output.label,
      visible: hasBackground || (!fields.background && params.output_format !== 'jpeg') || transparent,
      value: <>
        {textValue(hasBackground ? backgroundText : String(transparent))}
        {failed && (
          <span className="ml-1.5 rounded bg-red-50 px-1 py-0.5 text-[10px] font-medium uppercase leading-none text-red-600 dark:bg-red-500/10 dark:text-red-400">
            failed
          </span>
        )}
      </>,
    },
    { label: schema.frame_count.label, visible: gif && supportsTaskParam(task, 'frame_count'), value: textValue(params.frame_count) },
    { label: schema.frame_duration_ms.label, visible: gif && supportsTaskParam(task, 'frame_duration_ms'), value: textValue(<>{params.frame_duration_ms} ms</>) },
    {
      label: schema.output_compression.label,
      visible: fields.output_compression && task.apiProvider !== 'fal' && supportsOutputCompression(params.output_format) &&
        (supportsTaskParam(task, 'output_compression') || actual.output_compression != null),
      value: responseValue('output_compression'),
    },
    {
      label: '审核', visible: fields.moderation && task.apiProvider !== 'fal' && (supportsTaskParam(task, 'moderation') || actual.moderation !== undefined),
      value: responseValue('moderation'),
    },
    {
      label: schema.n.label, visible: !isAgentTask,
      value: <DetailParamValue task={task} paramKey="n" className="font-medium" />,
    },
  ]

  return (
    <>
      <h3 className="text-xs font-medium text-gray-400 dark:text-gray-500 uppercase tracking-wider mb-2">
        参数配置
      </h3>
      {showSourceInfo && (
        <div className="mb-2 min-w-0 overflow-hidden rounded-lg bg-gray-50 px-3 py-2 text-xs dark:bg-white/[0.03]">
          <span className="text-gray-400 dark:text-gray-500">来源</span>
          <br />
          <div className="mt-0.5 overflow-x-auto hide-scrollbar whitespace-nowrap mask-edge-r pr-2">
            <span className="font-medium text-gray-700 dark:text-gray-200">{task.apiProvider ? getApiProviderLabel(settings, task.apiProvider) : '未知'}</span>
            <span className="text-gray-400 dark:text-gray-500"> · {task.apiProfileName || '未知'} · {task.apiModel || '未知'}</span>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 text-xs mb-4 min-w-0">
        {cards.filter((card) => card.visible).map((card) => (
          <div key={card.label} className="bg-gray-50 dark:bg-white/[0.03] rounded-lg px-3 py-2 min-w-0 overflow-hidden">
            <span className="text-gray-400 dark:text-gray-500">{card.label}</span>
            <br />
            {card.layout === 'inline' ? card.value : (
              <div className={card.layout === 'wrap' ? 'mt-0.5 font-medium text-gray-700 dark:text-gray-300' : 'mt-0.5 overflow-x-auto hide-scrollbar whitespace-nowrap mask-edge-r pr-2'}>
                {card.value}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  )
}
