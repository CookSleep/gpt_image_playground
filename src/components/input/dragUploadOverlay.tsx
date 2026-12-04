import { ImageIcon } from '../icons'

export default function DragUploadOverlay({ visible, maxImages }: { visible: boolean; maxImages: number }) {
  if (!visible) return null

  return (
    <div className="fixed inset-0 z-[100] bg-white/60 dark:bg-gray-900/60 backdrop-blur-md flex flex-col items-center justify-center pointer-events-none">
      <div className="flex flex-col items-center gap-4 p-8 rounded-3xl">
        <div className="w-20 h-20 rounded-full border-2 border-dashed flex items-center justify-center bg-blue-50 dark:bg-blue-500/10 border-blue-400">
          <ImageIcon className="w-10 h-10 text-blue-500" />
        </div>
        <div className="text-center">
          <p className="text-lg font-semibold text-gray-700 dark:text-gray-200">释放以上传图片</p>
          <p className="text-sm text-gray-400 mt-1">当前模型每次最多使用 {maxImages} 张，超限图片会保留并置灰</p>
        </div>
      </div>
    </div>
  )
}
