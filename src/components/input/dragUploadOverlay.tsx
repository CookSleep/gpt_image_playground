import { t } from '../../lib/i18n'
import { ImageIcon } from '../icons'

export default function DragUploadOverlay({ visible, maxImages }: { visible: boolean; maxImages: number }) {
  if (!visible) return null

  return (
    <div className="fixed inset-0 z-[100] bg-white/60 dark:bg-gray-900/60 backdrop-blur-md flex flex-col items-center justify-center pointer-events-none">
      <div className="flex flex-col items-center gap-4 p-8 rounded-3xl">
        <div className="w-20 h-20 rounded-full border-2 border-dashed flex items-center justify-center bg-tint-blue border-blue-400">
          <ImageIcon className="w-10 h-10 text-blue-500" />
        </div>
        <div className="text-center">
          <p className="text-lg font-semibold text-fg-body">{t('dragUploadOverlay.dropToUploadImages')}</p>
          <p className="text-sm text-fg-faint mt-1">{t('dragUploadOverlay.perRequestLimitForThisModel')}{maxImages}{t('dragUploadOverlay.extraImagesRemainListedButAreDisabled')}</p>
        </div>
      </div>
    </div>
  )
}
