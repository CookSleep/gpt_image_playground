import type { S3SyncConfig } from '../types'
import { apiFetch } from './platform'
import { normalizeSyncPrefix } from './syncConfig'
import { bytesToHex, hmacSha256, sha256Hex, sha256HexAsync } from './syncCrypto'
import {
  formatHttpError,
  formatNetworkError,
  normalizeRemoteKey,
  normalizeRemotePrefix,
  SyncStorageError,
  withSyncRetry,
  type SyncStorage,
} from './syncStorage'

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeUriPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/')
}

function formatAmzDate(date: Date) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  }
}

function buildS3Url(config: S3SyncConfig, objectKey: string): { url: URL; hostHeader: string } {
  const base = new URL(config.endpoint.trim())
  const basePath = base.pathname.replace(/\/+$/, '')
  const bucket = config.bucket.trim()
  const keyPath = objectKey ? `/${encodeUriPath(objectKey)}` : ''

  if (config.forcePathStyle) {
    const fullPath = `${basePath}/${encodeRfc3986(bucket)}${keyPath || '/'}`
    const url = new URL(`${base.origin}${fullPath}`)
    return { url, hostHeader: url.host }
  }

  const host = `${bucket}.${base.hostname}${base.port ? `:${base.port}` : ''}`
  const fullPath = `${basePath}${keyPath || '/'}`
  const url = new URL(`${base.protocol}//${host}${fullPath}`)
  return { url, hostHeader: url.host }
}

const compareCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function signS3Request(params: {
  method: string
  url: URL
  hostHeader: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  query?: Array<[string, string]>
  payloadHash: string
  contentType?: string
  date?: Date
}) {
  const { amzDate, dateStamp } = formatAmzDate(params.date ?? new Date())
  const sortedQuery = [...(params.query ?? [])].sort((a, b) => (a[0] === b[0] ? compareCodeUnits(a[1], b[1]) : compareCodeUnits(a[0], b[0])))
  const canonicalQuery = sortedQuery.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&')

  const headerEntries: Array<[string, string]> = [
    ['host', params.hostHeader.toLowerCase()],
    ['x-amz-content-sha256', params.payloadHash],
    ['x-amz-date', amzDate],
  ]
  if (params.contentType) {
    headerEntries.push(['content-type', params.contentType])
  }
  headerEntries.sort((a, b) => compareCodeUnits(a[0], b[0]))

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v.trim()}\n`).join('')
  const signedHeaders = headerEntries.map(([k]) => k).join(';')
  const canonicalRequest = [
    params.method.toUpperCase(),
    params.url.pathname || '/',
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, params.region)
  const kService = hmacSha256(kRegion, 's3')
  const kSigning = hmacSha256(kService, 'aws4_request')
  const signature = bytesToHex(hmacSha256(kSigning, stringToSign))

  const requestUrl = canonicalQuery ? `${params.url.origin}${params.url.pathname}?${canonicalQuery}` : `${params.url.origin}${params.url.pathname}`
  const headers: Record<string, string> = {
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  }
  if (params.contentType) headers['Content-Type'] = params.contentType

  return { requestUrl, headers }
}

function parseListObjectsXml(xmlText: string) {
  const parser = new DOMParser()
  const doc = parser.parseFromString(xmlText, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new SyncStorageError('解析 S3 目录列表失败，服务器返回了无效的 XML。')
  }
  const contents = Array.from(doc.getElementsByTagNameNS('*', 'Contents'))
  const keys: string[] = []
  for (const node of contents) {
    const keyNode = node.getElementsByTagNameNS('*', 'Key')[0]
    const key = keyNode?.textContent?.trim()
    if (key) keys.push(key)
  }
  const truncatedText = doc.getElementsByTagNameNS('*', 'IsTruncated')[0]?.textContent?.trim().toLowerCase()
  const isTruncated = truncatedText === 'true'
  const nextToken = doc.getElementsByTagNameNS('*', 'NextContinuationToken')[0]?.textContent?.trim() || ''
  return { keys, isTruncated, nextToken }
}

export function createS3Storage(config: S3SyncConfig): SyncStorage {
  const basePrefix = normalizeSyncPrefix(config.prefix)
  const region = config.region.trim() || 'auto'

  const toFullKey = (key: string) => {
    const clean = normalizeRemoteKey(key)
    return basePrefix ? `${basePrefix}/${clean}` : clean
  }

  const toFullPrefix = (prefix: string) => {
    const clean = normalizeRemotePrefix(prefix)
    const combined = [basePrefix, clean].filter(Boolean).join('/')
    return combined ? `${combined}/` : ''
  }

  const send = async (opts: {
    method: string
    objectKey: string
    query?: Array<[string, string]>
    body?: Uint8Array
    contentType?: string
    signal?: AbortSignal
  }) => {
    const { url, hostHeader } = buildS3Url(config, opts.objectKey)
    const payloadHash = opts.body && opts.body.byteLength > 0 ? await sha256HexAsync(opts.body) : EMPTY_SHA256
    const signed = signS3Request({
      method: opts.method,
      url,
      hostHeader,
      region,
      accessKeyId: config.accessKeyId.trim(),
      secretAccessKey: config.secretAccessKey,
      query: opts.query,
      payloadHash,
      contentType: opts.contentType,
    })

    try {
      return await apiFetch(signed.requestUrl, {
        method: opts.method,
        headers: signed.headers,
        body: opts.body ? (opts.body as BodyInit) : undefined,
        signal: opts.signal,
      })
    } catch (err) {
      if (opts.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err
      throw formatNetworkError('s3', err)
    }
  }

  return {
    protocol: 's3',

    async testConnection(signal) {
      await withSyncRetry(async () => {
        const res = await send({
          method: 'GET',
          objectKey: '',
          query: [
            ['list-type', '2'],
            ['max-keys', '1'],
            ...(basePrefix ? [['prefix', `${basePrefix}/`] as [string, string]] : []),
          ],
          signal,
        })
        if (!res.ok) throw formatHttpError('s3', res.status, '连接测试')
        parseListObjectsXml(await res.text())
      }, signal)
    },

    async get(key, signal) {
      const fullKey = toFullKey(key)
      return withSyncRetry(async () => {
        const res = await send({ method: 'GET', objectKey: fullKey, signal })
        if (res.status === 404) {
          void res.body?.cancel()
          return null
        }
        if (!res.ok) {
          void res.body?.cancel()
          throw formatHttpError('s3', res.status, '下载文件')
        }
        return new Uint8Array(await res.arrayBuffer())
      }, signal)
    },

    async put(key, data, contentType = 'application/octet-stream', signal) {
      const fullKey = toFullKey(key)
      await withSyncRetry(async () => {
        const res = await send({
          method: 'PUT',
          objectKey: fullKey,
          body: data,
          contentType,
          signal,
        })
        void res.body?.cancel()
        if (!res.ok) throw formatHttpError('s3', res.status, '上传文件')
      }, signal)
    },

    async head(key, signal) {
      const fullKey = toFullKey(key)
      return withSyncRetry(async () => {
        const res = await send({ method: 'HEAD', objectKey: fullKey, signal })
        void res.body?.cancel()
        if (res.status === 404) return false
        if (!res.ok) throw formatHttpError('s3', res.status, '检查文件')
        return true
      }, signal)
    },

    async delete(key, signal) {
      const fullKey = toFullKey(key)
      await withSyncRetry(async () => {
        const res = await send({ method: 'DELETE', objectKey: fullKey, signal })
        void res.body?.cancel()
        if (res.status === 404) return
        if (!res.ok) throw formatHttpError('s3', res.status, '删除文件')
      }, signal)
    },

    async list(prefix, signal) {
      const fullPrefix = toFullPrefix(prefix)
      const stripBase = basePrefix ? `${basePrefix}/` : ''
      const results: string[] = []
      let continuationToken = ''

      for (;;) {
        const page = await withSyncRetry(async () => {
          const query: Array<[string, string]> = [['list-type', '2']]
          if (fullPrefix) query.push(['prefix', fullPrefix])
          if (continuationToken) query.push(['continuation-token', continuationToken])
          const res = await send({ method: 'GET', objectKey: '', query, signal })
          if (!res.ok) throw formatHttpError('s3', res.status, '列举文件')
          return parseListObjectsXml(await res.text())
        }, signal)

        for (const key of page.keys) {
          if (key.endsWith('/')) continue
          const relative = stripBase && key.startsWith(stripBase) ? key.slice(stripBase.length) : key
          if (relative) results.push(relative)
        }
        if (!page.isTruncated || !page.nextToken) break
        continuationToken = page.nextToken
      }
      return results
    },

    async listRecursive(prefix, signal) {
      return this.list(prefix, signal)
    },
  }
}
