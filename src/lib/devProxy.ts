import type { ApiProfile } from '../types'
import { isTauri } from './platform'
import { readRuntimeEnv } from './runtimeEnv'

export interface DevProxyConfig {
  enabled: boolean
  prefix: string
  target: string
  newApiRoot: string
  changeOrigin: boolean
  secure: boolean
}

const DEFAULT_PROXY_PREFIX = '/api-proxy'

export function normalizeBaseUrl(baseUrl: string, apiVersion = 'v1'): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) return ''

  const input = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  try {
    const url = new URL(input)
    if (trimmed.endsWith('/')) return `${url.origin}${url.pathname.replace(/\/+$/, '/')}`

    const pathSegments = url.pathname.split('/').filter(Boolean)
    const versionIndex = pathSegments.indexOf(apiVersion)
    const normalizedSegments = versionIndex >= 0
      ? pathSegments.slice(0, versionIndex + 1)
      : pathSegments.length
        ? [...pathSegments, apiVersion]
        : []
    const pathname = normalizedSegments.length ? `/${normalizedSegments.join('/')}` : ''
    return `${url.origin}${pathname}`
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

function getNewApiProxyRoot(baseUrl: string): string {
  const base = baseUrl.trim()
  if (!base) throw new Error('请先填写 API URL')
  try {
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(base) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(base)
    const input = hasScheme ? base : `https://${base}`
    if (!/^https?:\/\/[^/?#\s\\]/i.test(input) || base.includes('\\')) throw new Error()
    const url = new URL(input)
    return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/(?:api\/v3|v1(?:beta)?)$/, '')
  } catch {
    throw new Error('API URL 格式无效')
  }
}

export function normalizeNewApiBaseUrl(baseUrl: string): string {
  try {
    return getNewApiProxyRoot(baseUrl)
  } catch {
    // 编辑中的地址可以暂存，发送请求时再报告格式错误。
    return baseUrl.trim()
  }
}

export function buildProfileApiUrl(
  profile: Pick<ApiProfile, 'provider' | 'baseUrl'>, path: string, proxy: DevProxyConfig | null, useProxy: boolean, version = 'v1',
) {
  if (profile.provider !== 'new-api') return buildApiUrl(profile.baseUrl, path, proxy, useProxy, version)
  const base = useProxy ? `${proxy?.prefix ?? DEFAULT_PROXY_PREFIX}/new-api/${version}` : `${getNewApiProxyRoot(profile.baseUrl)}/${version}`
  return `${base}/${path.replace(/^\/+/, '')}`
}

export function normalizeDevProxyConfig(input: unknown): DevProxyConfig | null {
  if (!input || typeof input !== 'object') return null

  const record = input as Record<string, unknown>
  const target = typeof record.target === 'string' ? record.target.trim() : ''
  if (!target) return null

  const rawPrefix = typeof record.prefix === 'string' ? record.prefix : DEFAULT_PROXY_PREFIX
  const trimmedPrefix = rawPrefix.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  const prefix = trimmedPrefix ? `/${trimmedPrefix}` : DEFAULT_PROXY_PREFIX

  return {
    enabled: Boolean(record.enabled),
    prefix,
    target: normalizeBaseUrl(target),
    newApiRoot: getNewApiProxyRoot(target),
    changeOrigin: record.changeOrigin !== false,
    secure: Boolean(record.secure),
  }
}

export function buildApiUrl(
  baseUrl: string,
  path: string,
  proxyConfig?: DevProxyConfig | null,
  useApiProxy = false,
  apiVersion = 'v1',
): string {
  const trimmedBaseUrl = baseUrl.trim()
  const endpointPath = path.replace(/^\/+/, '')

  if (useApiProxy) {
    return `${proxyConfig?.prefix ?? DEFAULT_PROXY_PREFIX}/${endpointPath}`
  }

  const normalizedBaseUrl = normalizeBaseUrl(trimmedBaseUrl, apiVersion)
  if (trimmedBaseUrl.endsWith('/')) {
    return `${normalizedBaseUrl.replace(/\/+$/, '')}/${endpointPath}`
  }

  const apiPath = normalizedBaseUrl.endsWith(`/${apiVersion}`)
    ? endpointPath
    : [apiVersion, endpointPath].join('/')

  return normalizedBaseUrl ? `${normalizedBaseUrl}/${apiPath}` : `/${apiPath}`
}

export function resolveDevProxyConfig(input: unknown, isDev: boolean): DevProxyConfig | null {
  return isDev ? normalizeDevProxyConfig(input) : null
}

export function readClientDevProxyConfig(): DevProxyConfig | null {
  return import.meta.env.DEV && typeof __DEV_PROXY_CONFIG__ !== 'undefined' ? __DEV_PROXY_CONFIG__ : null
}

export function isApiProxyAvailable(proxyConfig: DevProxyConfig | null = readClientDevProxyConfig()): boolean {
  // 客户端不受跨域限制，代理选项隐藏且不生效；已保存的代理设置保持不变，导回网页版时仍然有效
  if (isTauri) return false
  return readRuntimeEnv(import.meta.env.VITE_API_PROXY_AVAILABLE) === 'true' || Boolean(proxyConfig?.enabled)
}

export function isApiProxyLocked(proxyConfig: DevProxyConfig | null = readClientDevProxyConfig()): boolean {
  return readRuntimeEnv(import.meta.env.VITE_API_PROXY_LOCKED) === 'true' && isApiProxyAvailable(proxyConfig)
}

export function shouldUseApiProxy(apiProxy: boolean, proxyConfig: DevProxyConfig | null = readClientDevProxyConfig()): boolean {
  return isApiProxyAvailable(proxyConfig) && (apiProxy || isApiProxyLocked(proxyConfig))
}
