import type { S3SyncConfig, SyncConfig, SyncProtocol, WebDavSyncConfig } from '../types'
import { isRecord } from './isRecord'

export const DEFAULT_SYNC_PREFIX = 'gpt-image-playground'
export const DEFAULT_SYNC_CONCURRENCY = 4
export const MIN_SYNC_CONCURRENCY = 1
export const MAX_SYNC_CONCURRENCY = 16

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  enabled: false,
  protocol: 's3',
  autoSyncOnStartup: false,
  syncTasks: true,
  syncSettings: false,
  concurrency: DEFAULT_SYNC_CONCURRENCY,
  webdav: {
    url: '',
    username: '',
    password: '',
  },
  s3: {
    endpoint: '',
    region: 'auto',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    prefix: DEFAULT_SYNC_PREFIX,
    forcePathStyle: true,
  },
}

function normalizeProtocol(value: unknown): SyncProtocol {
  return value === 'webdav' ? 'webdav' : 's3'
}

function normalizeWebDavConfig(input: unknown): WebDavSyncConfig {
  const record = isRecord(input) ? input : {}
  return {
    url: typeof record.url === 'string' ? record.url : '',
    username: typeof record.username === 'string' ? record.username : '',
    password: typeof record.password === 'string' ? record.password : '',
  }
}

export function normalizeSyncPrefix(prefix: string): string {
  const segments = prefix
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
  if (segments.some((part) => part === '.' || part === '..')) return ''
  return segments.join('/')
}

function normalizeS3Config(input: unknown): S3SyncConfig {
  const record = isRecord(input) ? input : {}
  return {
    endpoint: typeof record.endpoint === 'string' ? record.endpoint : '',
    region: typeof record.region === 'string' ? record.region : 'auto',
    bucket: typeof record.bucket === 'string' ? record.bucket : '',
    accessKeyId: typeof record.accessKeyId === 'string' ? record.accessKeyId : '',
    secretAccessKey: typeof record.secretAccessKey === 'string' ? record.secretAccessKey : '',
    prefix: typeof record.prefix === 'string' ? record.prefix : DEFAULT_SYNC_PREFIX,
    forcePathStyle: typeof record.forcePathStyle === 'boolean' ? record.forcePathStyle : true,
  }
}

export function normalizeSyncConcurrency(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return DEFAULT_SYNC_CONCURRENCY
  return Math.min(MAX_SYNC_CONCURRENCY, Math.max(MIN_SYNC_CONCURRENCY, Math.trunc(numeric)))
}

export function normalizeSyncConfig(input: unknown): SyncConfig {
  const record = isRecord(input) ? input : {}
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : false,
    protocol: normalizeProtocol(record.protocol),
    autoSyncOnStartup: typeof record.autoSyncOnStartup === 'boolean' ? record.autoSyncOnStartup : false,
    syncTasks: typeof record.syncTasks === 'boolean' ? record.syncTasks : true,
    syncSettings: typeof record.syncSettings === 'boolean' ? record.syncSettings : false,
    concurrency: normalizeSyncConcurrency(record.concurrency),
    webdav: normalizeWebDavConfig(record.webdav),
    s3: normalizeS3Config(record.s3),
  }
}

export function validateHttpEndpointUrl(raw: string, label: string): string | null {
  const value = raw.trim()
  if (!value) return `请填写${label}`
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return `${label}格式不正确`
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `${label}仅支持 http 或 https 协议`
  }
  if (parsed.username || parsed.password) {
    return `${label}不要在地址中包含用户名或密码`
  }
  if (parsed.search || parsed.hash) {
    return `${label}不要包含查询参数或片段`
  }
  return null
}

export function validateSyncConnectionConfig(config: SyncConfig): string | null {
  if (config.protocol === 'webdav') {
    const urlErr = validateHttpEndpointUrl(config.webdav.url, 'WebDAV 地址')
    if (urlErr) return urlErr
    return null
  }
  const endpointErr = validateHttpEndpointUrl(config.s3.endpoint, 'S3 服务端点')
  if (endpointErr) return endpointErr
  if (!config.s3.bucket.trim()) return '请填写存储桶名称'
  if (/[/\\]/.test(config.s3.bucket.trim())) return '存储桶名称不能包含斜杠'
  if (!config.s3.region.trim()) return '请填写区域（如 auto、us-east-1）'
  if (!config.s3.accessKeyId.trim()) return '请填写 Access Key ID'
  if (!config.s3.secretAccessKey) return '请填写 Secret Access Key'
  const rawPrefix = config.s3.prefix.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (rawPrefix && !normalizeSyncPrefix(rawPrefix)) {
    return '同步目录前缀不能包含 . 或 ..'
  }
  return null
}

export function hasSyncContentSelected(config: SyncConfig, presetConfigOnly = false): boolean {
  const syncSettings = !presetConfigOnly && config.syncSettings
  return config.syncTasks || syncSettings
}

function normalizeScopeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return trimmed
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return trimmed
  }
}

/** 标识远端同步目标，切换地址、账号、存储桶或前缀时据此重置本地远端游标 */
export function getSyncScopeKey(config: SyncConfig): string {
  if (config.protocol === 'webdav') {
    const url = normalizeScopeUrl(config.webdav.url)
    const username = config.webdav.username.trim()
    return `webdav:${url}|${encodeURIComponent(username)}`
  }
  const endpoint = normalizeScopeUrl(config.s3.endpoint)
  const bucket = config.s3.bucket.trim()
  const prefix = normalizeSyncPrefix(config.s3.prefix)
  return `s3:${endpoint}|${bucket}|${prefix}`
}

/** 识别旧格式（不含 WebDAV 用户名或未规范化 URL）的本地 scopeKey，供同步时结合 vaultId 原地升级 */
export function isLegacySyncScopeKey(storedScopeKey: string, config: SyncConfig): boolean {
  if (!storedScopeKey || storedScopeKey === getSyncScopeKey(config)) return false
  if (config.protocol === 'webdav') {
    if (!storedScopeKey.startsWith('webdav:')) return false
    const targetUrl = normalizeScopeUrl(config.webdav.url)
    if (!targetUrl) return false
    return normalizeScopeUrl(storedScopeKey.slice('webdav:'.length)) === targetUrl
  }
  if (!storedScopeKey.startsWith('s3:')) return false
  const targetEndpoint = normalizeScopeUrl(config.s3.endpoint)
  if (!targetEndpoint) return false
  const parts = storedScopeKey.slice('s3:'.length).split('|')
  if (parts.length !== 3) return false
  const [storedEndpoint, storedBucket, storedPrefix] = parts
  return normalizeScopeUrl(storedEndpoint) === targetEndpoint
    && storedBucket === config.s3.bucket.trim()
    && storedPrefix === normalizeSyncPrefix(config.s3.prefix)
}
