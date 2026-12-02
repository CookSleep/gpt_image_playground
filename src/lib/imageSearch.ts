import type { ImageSearchGrounding, TaskParams } from '../types'

export function getImageSearchPreferences(params: Pick<TaskParams, 'google_search' | 'image_search'>) {
  return { google_search: params.google_search === true, image_search: params.image_search === true }
}

export function parseImageSearchGrounding(value: unknown): ImageSearchGrounding | undefined {
  if (!value || typeof value !== 'object') return undefined
  const metadata = value as Record<string, unknown>
  const entry = (metadata.searchEntryPoint ?? metadata.search_entry_point) as { renderedContent?: unknown; rendered_content?: unknown } | undefined
  const content = entry?.renderedContent ?? entry?.rendered_content
  const renderedContent = typeof content === 'string' ? content : undefined
  const sources: ImageSearchGrounding['sources'] = []
  const chunks = metadata.groundingChunks ?? metadata.grounding_chunks
  for (const item of Array.isArray(chunks) ? chunks : []) {
    const source = item?.image ?? item?.web
    const uri = source?.sourceUri ?? source?.source_uri ?? source?.uri
    if (typeof uri !== 'string' || !/^https?:\/\//i.test(uri) || sources.some((item) => item.uri === uri)) continue
    // 只保留 https 图片，避免 https 页面加载 http 资源被拦截
    const image = source.imageUri ?? source.image_uri
    const imageUri = typeof image === 'string' && /^https:\/\//i.test(image) ? image : undefined
    const domain = typeof source.domain === 'string' && source.domain ? source.domain : undefined
    sources.push({
      uri,
      title: typeof source.title === 'string' && source.title ? source.title : uri,
      ...(imageUri ? { imageUri } : {}),
      ...(domain ? { domain } : {}),
    })
  }
  return renderedContent || sources.length ? { renderedContent, sources } : undefined
}
