import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ApiProfile, CustomProviderDefinition } from '../../types'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { getProfileImportBaseUrl, handledImportLinks } from '../../lib/importLink'
import { isTauri } from '../../lib/platform'
import { createCustomProfileImportUrl, createOpenAIProfileImportUrl } from '../../lib/profileImportUrl'
import { useStore } from '../../store'
import { Checkbox } from '../Checkbox'
import { CloseIcon, CopyIcon } from '../icons'

interface CopyImportUrlOptions {
  useNewApiAddress: boolean
  useNewApiKey: boolean
  useNewApiModel: boolean
}

const COPY_IMPORT_URL_OPTIONS_STORAGE_KEY = 'gpt-image-playground.copy-import-url-options'

const DEFAULT_COPY_IMPORT_URL_OPTIONS = {
  useNewApiAddress: false,
  useNewApiKey: true,
  useNewApiModel: false,
}

function readCopyImportUrlOptions(): CopyImportUrlOptions {
  if (typeof window === 'undefined') return DEFAULT_COPY_IMPORT_URL_OPTIONS

  try {
    const saved = window.localStorage.getItem(COPY_IMPORT_URL_OPTIONS_STORAGE_KEY)
    if (!saved) return DEFAULT_COPY_IMPORT_URL_OPTIONS

    const parsed = JSON.parse(saved) as Partial<CopyImportUrlOptions> | null
    if (!parsed || typeof parsed !== 'object') return DEFAULT_COPY_IMPORT_URL_OPTIONS

    return {
      useNewApiAddress: Boolean(parsed.useNewApiAddress),
      useNewApiKey: parsed.useNewApiKey === undefined ? true : Boolean(parsed.useNewApiKey),
      useNewApiModel: Boolean(parsed.useNewApiModel),
    }
  } catch {
    return DEFAULT_COPY_IMPORT_URL_OPTIONS
  }
}

interface ProfileImportUrlModalProps {
  profile: ApiProfile
  customProvider?: CustomProviderDefinition
  onClose: () => void
}

export default function ProfileImportUrlModal({ profile, customProvider, onClose }: ProfileImportUrlModalProps) {
  const showToast = useStore((s) => s.showToast)
  const [options, setOptions] = useState<CopyImportUrlOptions>(readCopyImportUrlOptions)
  const onOptionsChange = (patch: Partial<CopyImportUrlOptions>) => {
    const next = { ...options, ...patch }
    setOptions(next)
    try {
      window.localStorage.setItem(COPY_IMPORT_URL_OPTIONS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // localStorage 不可用时只保留当前会话状态。
    }
  }

  const onCopy = async (includeApiKey: boolean) => {
    try {
      const pageUrl = getProfileImportBaseUrl(isTauri, window.location.href)
      const urlOptions = { ...options, includeApiKey }
      const url = profile.provider === 'openai'
        ? createOpenAIProfileImportUrl(pageUrl, profile, urlOptions)
        : createCustomProfileImportUrl(pageUrl, profile, customProvider, urlOptions)
      await copyTextToClipboard(url)
      // 客户端切回窗口时会检查剪贴板，本机刚复制的链接不再提示导入
      handledImportLinks.add(url)
      const message = includeApiKey ? '导入 URL 已复制（包含 API Key）' : '导入 URL 已复制'
      showToast(isTauri ? `${message}，在其他设备的客户端中复制此链接后切回客户端即可导入` : message, 'success')
      onClose()
    } catch (err) {
      showToast(getClipboardFailureMessage('复制导入 URL 失败', err), 'error')
    }
  }

  const layer = useDialogLayer(onClose)
  return createPortal(
    <div
      data-no-drag-select
      className="fixed inset-0 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/20 dark:bg-black/40 backdrop-blur-md animate-overlay-in" />
      <div
        className="relative bg-white/90 dark:bg-gray-900/90 backdrop-blur-xl border border-white/50 dark:border-white/[0.08] rounded-3xl shadow-[0_8px_40px_rgb(0,0,0,0.12)] dark:shadow-[0_8px_40px_rgb(0,0,0,0.4)] max-w-sm w-full p-6 z-10 ring-1 ring-black/5 dark:ring-white/10 animate-confirm-in"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 shrink-0 rounded-full p-1.5 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-200"
          aria-label="关闭"
        >
          <CloseIcon className="h-5 w-5" />
        </button>

        <h3 className="mb-3 pr-8 flex items-start gap-2.5 text-base font-bold text-gray-800 dark:text-gray-100 leading-snug">
          <CopyIcon className="h-5 w-5 shrink-0 text-blue-500 mt-0.5" />
          <span>复制导入配置「{profile.name}」的 URL</span>
        </h3>
        <div className="text-[13px] text-gray-500 dark:text-gray-400 mb-5 leading-relaxed">
          是否包含 API Key？如果选择「不包含」，可额外配置是否使用 New API 变量。
        </div>

        <div className="mb-6 rounded-2xl bg-gray-50/80 p-4 dark:bg-white/[0.03] ring-1 ring-black/5 dark:ring-white/5">
          <div className="text-[13px] font-bold text-gray-700 dark:text-gray-300 mb-3.5">New API 变量配置</div>
          <div className="space-y-3">
            <Checkbox
              checked={options.useNewApiAddress}
              onChange={(checked) => onOptionsChange({ useNewApiAddress: checked })}
              label={<>使用 <code className="mx-0.5 rounded bg-gray-100 px-1.5 py-0.5 text-[0.85em] font-mono text-gray-700 dark:bg-white/[0.08] dark:text-gray-200">{'{address}'}</code> (不含 /v1)</>}
            />
            <Checkbox
              checked={options.useNewApiKey}
              onChange={(checked) => onOptionsChange({ useNewApiKey: checked })}
              label={<>使用 <code className="mx-0.5 rounded bg-gray-100 px-1.5 py-0.5 text-[0.85em] font-mono text-gray-700 dark:bg-white/[0.08] dark:text-gray-200">{'{key}'}</code></>}
            />
            <Checkbox
              checked={options.useNewApiModel}
              onChange={(checked) => onOptionsChange({ useNewApiModel: checked })}
              label={<>使用 <code className="mx-0.5 rounded bg-gray-100 px-1.5 py-0.5 text-[0.85em] font-mono text-gray-700 dark:bg-white/[0.08] dark:text-gray-200">{'{model}'}</code></>}
            />
          </div>
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => onCopy(false)}
            className="flex-1 py-2 rounded-xl border border-transparent dark:bg-white/[0.06] text-sm text-gray-600 dark:text-gray-400 hover:bg-black/[0.07] dark:hover:bg-white/[0.1] transition"
          >
            不包含
          </button>
          <button
            onClick={() => onCopy(true)}
            className="flex-1 py-2 rounded-xl bg-blue-500 text-white text-sm font-medium hover:bg-blue-600 transition shadow-sm shadow-blue-500/20"
          >
            包含 API Key
          </button>
        </div>
      </div>
    </div>,
    layer,
  )
}
