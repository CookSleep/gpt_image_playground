import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Trans } from 'react-i18next'
import type { ApiProfile, CustomProviderDefinition } from '../../types'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { getProfileImportBaseUrl, handledImportLinks } from '../../lib/importLink'
import { isTauri } from '../../lib/platform'
import { getApiProfileDisplayName } from '../../lib/profileDisplay'
import { createProfileImportUrl } from '../../lib/profileImportUrl'
import { useStore } from '../../store'
import { Checkbox } from '../Checkbox'
import { CloseIcon, CopyIcon } from '../icons'
import { i18n, t, useLanguage } from '../../lib/i18n'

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
  useLanguage()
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
      const url = createProfileImportUrl(pageUrl, profile, customProvider, { ...options, includeApiKey })
      await copyTextToClipboard(url)
      // 客户端切回窗口时会检查剪贴板，本机刚复制的链接不再提示导入
      handledImportLinks.add(url)
      const message = includeApiKey ? t('profileImportUrlModal.importUrlCopiedWithApiKey') : t('profileImportUrlModal.importUrlCopied')
      showToast(isTauri ? t('profileImportUrlModal.toImportOnAnotherDeviceCopyThis', { message }) : message, 'success')
      onClose()
    } catch (err) {
      showToast(getClipboardFailureMessage(t('profileImportUrlModal.couldNotCopyImportUrl'), err), 'error')
    }
  }

  const layer = useDialogLayer(onClose)
  return createPortal(
    <div
      data-no-drag-select
      className="modal-shell"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div
        className="relative modal-panel max-w-sm w-full p-6 z-10 animate-confirm-in"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="modal-close absolute right-4 top-4 shrink-0 p-1.5"
          aria-label={t('common.close')}
        >
          <CloseIcon className="h-5 w-5" />
        </button>

        <h3 className="mb-3 pr-8 flex items-start gap-2.5 text-base font-bold text-fg leading-snug">
          <CopyIcon className="h-5 w-5 shrink-0 text-blue-500 mt-0.5" />
          <span>{t('profileImportUrlModal.copyImportUrlTitle', { name: getApiProfileDisplayName(profile) })}</span>
        </h3>
        <div className="text-sm text-fg-muted mb-5 leading-relaxed">
          {t('profileImportUrlModal.includeTheApiKeyIfYouExclude')}
        </div>

        <div className="mb-6 rounded-2xl bg-fill-subtle p-4 ring-1 ring-edge">
          <div className="text-sm font-medium text-fg mb-3.5">{t('profileImportUrlModal.newApiVariables')}</div>
          <div className="space-y-3">
            <Checkbox
              checked={options.useNewApiAddress}
              onChange={(checked) => onOptionsChange({ useNewApiAddress: checked })}
              label={(
                <Trans
                  i18n={i18n}
                  i18nKey="profileImportUrlModal.useAddressVariable"
                  components={{ code: <code className="inline-code mx-0.5 px-1.5 text-[0.85em]" /> }}
                />
              )}
            />
            <Checkbox
              checked={options.useNewApiKey}
              onChange={(checked) => onOptionsChange({ useNewApiKey: checked })}
              label={(
                <Trans
                  i18n={i18n}
                  i18nKey="profileImportUrlModal.useVariable"
                  values={{ variable: '{key}' }}
                  components={{ code: <code className="inline-code mx-0.5 px-1.5 text-[0.85em]" /> }}
                />
              )}
            />
            <Checkbox
              checked={options.useNewApiModel}
              onChange={(checked) => onOptionsChange({ useNewApiModel: checked })}
              label={(
                <Trans
                  i18n={i18n}
                  i18nKey="profileImportUrlModal.useVariable"
                  values={{ variable: '{model}' }}
                  components={{ code: <code className="inline-code mx-0.5 px-1.5 text-[0.85em]" /> }}
                />
              )}
            />
          </div>
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => onCopy(false)}
            className="btn-secondary flex-1 py-2 rounded-xl text-sm"
          >
            {t('profileImportUrlModal.excludeApiKey')}
          </button>
          <button
            onClick={() => onCopy(true)}
            className="flex-1 py-2 rounded-xl btn-primary text-sm font-medium transition shadow-sm shadow-blue-500/20"
          >
            {t('profileImportUrlModal.includeApiKey')}
          </button>
        </div>
      </div>
    </div>,
    layer,
  )
}
