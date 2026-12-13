import type { ResponsesOutputItem } from '../types'
import { t } from '../i18n'
import { isRecord } from './isRecord'
import { applyUrlCitations, escapeMarkdownLinkLabel, type ResponseTextAnnotation } from './responsesOutputState'

export interface MergedGroundingMetadata {
  webSearchQueries: string[]
  groundingChunks: unknown[]
  groundingSupports: unknown[]
}

export interface MergedUrlContextMetadata {
  urlMetadata: Record<string, unknown>[]
}

export interface CandidatePartRange {
  itemId: string
  partIndex: number
  byteOffset: number
  byteLength: number
}

interface GeminiGroundingSource {
  url: string
  title: string
}

interface TextPartRef {
  itemIndex: number
  partIndex: number
  text: string
  byteStart: number
  byteEnd: number
}

export function getStringField(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

export function utf8ByteLength(text: string) {
  return new TextEncoder().encode(text).length
}

function utf8ByteOffsetToCharIndex(text: string, byteOffset: number): number | null {
  if (!Number.isInteger(byteOffset) || byteOffset < 0) return null
  const encoder = new TextEncoder()
  let bytes = 0
  let index = 0
  for (const char of text) {
    if (bytes === byteOffset) return index
    if (bytes > byteOffset) return null
    bytes += encoder.encode(char).length
    index += char.length
  }
  return bytes === byteOffset ? index : null
}

function getGroundingChunkKey(chunk: unknown) {
  if (isRecord(chunk) && isRecord(chunk.web)) {
    const uri = getStringField(chunk.web, 'uri', 'url')
    if (uri) return `web:${uri}`
  }
  try {
    return `json:${JSON.stringify(chunk)}`
  } catch {
    return ''
  }
}

function getGroundingSupportKey(support: unknown) {
  if (!isRecord(support) || !isRecord(support.segment)) return ''
  const rawPartIndex = support.segment.partIndex ?? support.segment.part_index
  const rawStart = support.segment.startIndex ?? support.segment.start_index
  const rawEnd = support.segment.endIndex ?? support.segment.end_index
  const text = getStringField(support.segment, 'text') ?? ''
  const rawIndices = support.groundingChunkIndices ?? support.grounding_chunk_indices
  const indices = Array.isArray(rawIndices) ? rawIndices.join(',') : ''
  return `${rawPartIndex ?? ''}|${rawStart ?? ''}|${rawEnd ?? ''}|${text}|${indices}`
}

export function mergeGroundingMetadata(
  previous: MergedGroundingMetadata | null,
  incoming: Record<string, unknown>,
): MergedGroundingMetadata | null {
  const rawQueries = incoming.webSearchQueries ?? incoming.web_search_queries
  const nextQueries = Array.isArray(rawQueries)
    ? rawQueries.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  const rawChunks = incoming.groundingChunks ?? incoming.grounding_chunks
  const nextChunks = Array.isArray(rawChunks) ? rawChunks : []
  const rawSupports = incoming.groundingSupports ?? incoming.grounding_supports
  const nextSupports = Array.isArray(rawSupports) ? rawSupports : []

  if (!previous && nextQueries.length === 0 && nextChunks.length === 0 && nextSupports.length === 0) {
    return null
  }

  const queries = [...(previous?.webSearchQueries ?? [])]
  for (const query of nextQueries) {
    if (!queries.includes(query)) queries.push(query)
  }

  const chunks = [...(previous?.groundingChunks ?? [])]
  const chunkIndexByKey = new Map<string, number>()
  for (let i = 0; i < chunks.length; i += 1) {
    const key = getGroundingChunkKey(chunks[i])
    if (key && !chunkIndexByKey.has(key)) chunkIndexByKey.set(key, i)
  }

  const incomingIndexMap: number[] = []
  for (const chunk of nextChunks) {
    const key = getGroundingChunkKey(chunk)
    const existingIndex = key ? chunkIndexByKey.get(key) : undefined
    if (existingIndex !== undefined) {
      incomingIndexMap.push(existingIndex)
    } else {
      const nextIndex = chunks.length
      chunks.push(chunk)
      if (key) chunkIndexByKey.set(key, nextIndex)
      incomingIndexMap.push(nextIndex)
    }
  }

  const supports = [...(previous?.groundingSupports ?? [])]
  const seenSupportKeys = new Set<string>()
  for (const support of supports) {
    const key = getGroundingSupportKey(support)
    if (key) seenSupportKeys.add(key)
  }

  for (const support of nextSupports) {
    let normalized = support
    if (nextChunks.length > 0 && isRecord(support)) {
      const rawIndices = support.groundingChunkIndices ?? support.grounding_chunk_indices
      if (Array.isArray(rawIndices)) {
        const remapped = rawIndices.map((idx) =>
          typeof idx === 'number' && idx >= 0 && idx < incomingIndexMap.length ? incomingIndexMap[idx] : idx)
        normalized = { ...support, groundingChunkIndices: remapped }
        if ('grounding_chunk_indices' in normalized) {
          delete (normalized as Record<string, unknown>).grounding_chunk_indices
        }
      }
    }
    const key = getGroundingSupportKey(normalized)
    if (key && seenSupportKeys.has(key)) continue
    if (key) seenSupportKeys.add(key)
    supports.push(normalized)
  }

  return {
    webSearchQueries: queries,
    groundingChunks: chunks,
    groundingSupports: supports,
  }
}

export function mergeUrlContextMetadata(
  previous: MergedUrlContextMetadata | null,
  incoming: Record<string, unknown>,
): MergedUrlContextMetadata | null {
  const rawList = incoming.urlMetadata ?? incoming.url_metadata
  const nextEntries = Array.isArray(rawList) ? rawList.filter(isRecord) : []
  if (nextEntries.length === 0) return previous

  const merged = [...(previous?.urlMetadata ?? [])]
  for (const entry of nextEntries) {
    const url = getStringField(entry, 'retrievedUrl', 'retrieved_url')
    const index = url ? merged.findIndex((item) => getStringField(item, 'retrievedUrl', 'retrieved_url') === url) : -1
    if (index >= 0) merged[index] = entry
    else merged.push(entry)
  }
  return { urlMetadata: merged }
}

export function extractGroundingChunkSources(groundingMetadata: MergedGroundingMetadata): Array<GeminiGroundingSource | null> {
  return groundingMetadata.groundingChunks.map((chunk) => {
    if (!isRecord(chunk) || !isRecord(chunk.web)) return null
    const url = getStringField(chunk.web, 'uri', 'url')
    if (!url || !/^https?:\/\//i.test(url)) return null
    const title = getStringField(chunk.web, 'title') ?? url
    return { url, title }
  })
}

export function extractUrlContextSources(urlContextMetadata: MergedUrlContextMetadata): GeminiGroundingSource[] {
  const sources: GeminiGroundingSource[] = []
  for (const entry of urlContextMetadata.urlMetadata) {
    const status = getStringField(entry, 'urlRetrievalStatus', 'url_retrieval_status')
    if (status && !/SUCCESS/i.test(status)) continue
    const url = getStringField(entry, 'retrievedUrl', 'retrieved_url')
    if (!url || !/^https?:\/\//i.test(url)) continue
    sources.push({ url, title: url })
  }
  return sources
}

function collectMessageTextPartRefs(outputItems: ResponsesOutputItem[]): TextPartRef[] {
  const refs: TextPartRef[] = []
  let byteCursor = 0
  for (let itemIndex = 0; itemIndex < outputItems.length; itemIndex += 1) {
    const item = outputItems[itemIndex]
    if (item.type !== 'message' || !item.content?.length) continue
    for (let partIndex = 0; partIndex < item.content.length; partIndex += 1) {
      const part = item.content[partIndex]
      if (typeof part.text !== 'string' || !part.text.length) continue
      const length = utf8ByteLength(part.text)
      refs.push({ itemIndex, partIndex, text: part.text, byteStart: byteCursor, byteEnd: byteCursor + length })
      byteCursor += length
    }
  }
  return refs
}

export function applyGroundingCitationsToOutputItems(
  outputItems: ResponsesOutputItem[],
  groundingMetadata: MergedGroundingMetadata | null,
  urlContextMetadata: MergedUrlContextMetadata | null,
  candidatePartRanges?: Map<number, CandidatePartRange>,
): { changed: boolean; appendedSuffix: string } {
  const partRefs = collectMessageTextPartRefs(outputItems)
  if (partRefs.length === 0) return { changed: false, appendedSuffix: '' }

  const chunkSources = groundingMetadata ? extractGroundingChunkSources(groundingMetadata) : []
  const partCitations = new Map<TextPartRef, ResponseTextAnnotation[]>()
  const addPartCitation = (ref: TextPartRef, citation: ResponseTextAnnotation) => {
    const list = partCitations.get(ref) ?? []
    list.push(citation)
    partCitations.set(ref, list)
  }

  const lastToolOutputIndex = outputItems.reduce((last, item, idx) => (
    item.type === 'gemini_tool_call' || item.type === 'gemini_tool_response' || item.type === 'web_search_call'
      ? idx
      : last
  ), -1)
  const postToolRefs = lastToolOutputIndex >= 0
    ? partRefs.filter((ref) => ref.itemIndex > lastToolOutputIndex)
    : []
  const postToolByteOffset = postToolRefs.length > 0 ? postToolRefs[0].byteStart : 0

  // 先按 groundingSupports 精准定位到对应文本 part（protobuf3 会省略 startIndex: 0）
  if (groundingMetadata) {
    for (const support of groundingMetadata.groundingSupports) {
      if (!isRecord(support) || !isRecord(support.segment)) continue
      const indices = support.groundingChunkIndices ?? support.grounding_chunk_indices
      if (!Array.isArray(indices) || indices.length === 0) continue
      const firstIndex = indices.find((idx): idx is number =>
        typeof idx === 'number' && idx >= 0 && idx < chunkSources.length && Boolean(chunkSources[idx]))
      if (firstIndex === undefined) continue
      const source = chunkSources[firstIndex]!

      const rawPartIndex = support.segment.partIndex ?? support.segment.part_index
      const rawStart = support.segment.startIndex ?? support.segment.start_index
      const rawEnd = support.segment.endIndex ?? support.segment.end_index
      const segmentText = getStringField(support.segment, 'text')

      const tryMatchInRef = (ref: TextPartRef, startByte: number, endByte: number, offsetBase: number): 'matched' | 'already_has_url' | 'miss' => {
        const localStart = utf8ByteOffsetToCharIndex(ref.text, startByte - offsetBase)
        const localEnd = utf8ByteOffsetToCharIndex(ref.text, endByte - offsetBase)
        if (localStart === null || localEnd === null || localEnd <= localStart) return 'miss'
        if (segmentText && ref.text.slice(localStart, localEnd) !== segmentText) return 'miss'
        if (ref.text.includes(source.url)) return 'already_has_url'
        addPartCitation(ref, {
          type: 'url_citation',
          start_index: localStart,
          end_index: localEnd,
          url: source.url,
          title: source.title,
        })
        return 'matched'
      }

      let status: 'matched' | 'already_has_url' | 'miss' = 'miss'
      if (typeof rawEnd === 'number') {
        const startByte = typeof rawStart === 'number' ? rawStart : 0
        if (rawEnd > startByte) {
          if (typeof rawPartIndex === 'number' && candidatePartRanges) {
            const range = candidatePartRanges.get(rawPartIndex)
            const explicitRef = range
              ? partRefs.find((ref) => outputItems[ref.itemIndex]?.id === range.itemId && ref.partIndex === range.partIndex)
              : undefined
            if (range && explicitRef && rawEnd <= range.byteLength) {
              status = tryMatchInRef(explicitRef, startByte + range.byteOffset, rawEnd + range.byteOffset, 0)
            }
          }
          if (status === 'miss' && postToolRefs.length > 0) {
            const postRef = postToolRefs.find((ref) =>
              startByte >= ref.byteStart - postToolByteOffset && rawEnd <= ref.byteEnd - postToolByteOffset)
            if (postRef) status = tryMatchInRef(postRef, startByte, rawEnd, postRef.byteStart - postToolByteOffset)
          }
          if (status === 'miss') {
            const globalRef = partRefs.find((ref) => startByte >= ref.byteStart && rawEnd <= ref.byteEnd)
            if (globalRef && (lastToolOutputIndex < 0 || globalRef.itemIndex > lastToolOutputIndex || Boolean(segmentText))) {
              status = tryMatchInRef(globalRef, startByte, rawEnd, globalRef.byteStart)
            }
          }
        }
      }

      if (status === 'already_has_url') continue

      if (status === 'miss' && segmentText) {
        const targetRef = [...partRefs].reverse().find((ref) => ref.text.includes(segmentText))
        if (targetRef && !targetRef.text.includes(source.url) && !partRefs.some((ref) => ref.text.includes(source.url))) {
          const start = targetRef.text.indexOf(segmentText)
          addPartCitation(targetRef, {
            type: 'url_citation',
            start_index: start,
            end_index: start + segmentText.length,
            url: source.url,
            title: source.title,
          })
        }
      }
    }
  }

  let changed = false
  for (const [ref, citations] of partCitations.entries()) {
    const item = outputItems[ref.itemIndex]
    const nextContent = [...(item.content ?? [])]
    const part = nextContent[ref.partIndex]
    const linkedText = applyUrlCitations(ref.text, citations)
    nextContent[ref.partIndex] = { ...part, text: linkedText, annotations: citations }
    outputItems[ref.itemIndex] = { ...item, content: nextContent }
    ref.text = linkedText
    changed = true
  }

  // 汇总仍未出现在回复正文中的来源，追加到末尾消息使 UI 可直接点击展示
  const fullText = partRefs.map((ref) => ref.text).join('')
  const fallbackSources: GeminiGroundingSource[] = []
  const seenUrls = new Set<string>()
  for (const source of [
    ...chunkSources.filter((item): item is GeminiGroundingSource => Boolean(item)),
    ...(urlContextMetadata ? extractUrlContextSources(urlContextMetadata) : []),
  ]) {
    if (seenUrls.has(source.url) || fullText.includes(source.url)) continue
    seenUrls.add(source.url)
    fallbackSources.push(source)
  }

  let appendedSuffix = ''
  if (fallbackSources.length > 0) {
    const lastRef = partRefs[partRefs.length - 1]
    const links = fallbackSources.map((source) => `[${escapeMarkdownLinkLabel(source.title)}](${source.url})`).join(' · ')
    appendedSuffix = `\n\n${t('runtimeErrors.sourcesPrefix')}${links}`
    const item = outputItems[lastRef.itemIndex]
    const nextContent = [...(item.content ?? [])]
    const part = nextContent[lastRef.partIndex]
    const nextAnnotations: ResponseTextAnnotation[] = [
      ...(part.annotations ?? []),
      ...fallbackSources.map((source) => ({ type: 'url_citation', url: source.url, title: source.title })),
    ]
    nextContent[lastRef.partIndex] = {
      ...part,
      text: `${part.text ?? ''}${appendedSuffix}`,
      annotations: nextAnnotations,
    }
    outputItems[lastRef.itemIndex] = { ...item, content: nextContent }
    changed = true
  }

  return { changed, appendedSuffix }
}
