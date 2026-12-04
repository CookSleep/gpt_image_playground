import type { WebDavSyncConfig } from '../types'
import { bytesToBase64 } from './dataUrl'
import { apiFetch } from './platform'
import {
  formatHttpError,
  formatNetworkError,
  normalizeRemoteKey,
  normalizeRemotePrefix,
  SyncStorageError,
  withSyncRetry,
  type SyncStorage,
} from './syncStorage'

const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
const TEMP_CLEANUP_TIMEOUT_MS = 3000

function buildAuthHeader(username: string, password: string): string | null {
  if (!username && !password) return null
  const bytes = new TextEncoder().encode(`${username}:${password}`)
  return `Basic ${bytesToBase64(bytes)}`
}

function encodePathSegments(path: string): string {
  return path.split('/').filter(Boolean).map((segment) => encodeURIComponent(segment)).join('/')
}

function decodePathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

function parsePropfindEntries(xmlText: string, requestUrl: string, basePathname: string): { files: string[]; dirs: string[] } {
  const parser = new DOMParser()
  const doc = parser.parseFromString(xmlText, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new SyncStorageError('解析 WebDAV 目录列表失败，服务器返回了无效的 XML。')
  }

  const normalizedBase = decodePathname(basePathname).replace(/\/+$/, '')
  const reqPath = decodePathname(new URL(requestUrl).pathname).replace(/\/+$/, '')
  const responses = Array.from(doc.getElementsByTagNameNS('*', 'response'))
  const files: string[] = []
  const dirs: string[] = []

  for (const response of responses) {
    const hrefText = response.getElementsByTagNameNS('*', 'href')[0]?.textContent?.trim()
    if (!hrefText) continue
    const isCollection = response.getElementsByTagNameNS('*', 'collection').length > 0

    let pathname: string
    try {
      pathname = decodePathname(new URL(hrefText, requestUrl).pathname)
    } catch {
      continue
    }
    const cleanPath = pathname.replace(/\/+$/, '')
    if (cleanPath === reqPath || cleanPath === normalizedBase) continue

    const basePrefix = normalizedBase ? `${normalizedBase}/` : '/'
    if (!cleanPath.startsWith(basePrefix)) continue
    const relative = cleanPath.slice(basePrefix.length).replace(/^\/+/, '')
    if (!relative) continue

    if (isCollection || pathname.endsWith('/')) {
      dirs.push(relative)
    } else {
      files.push(relative)
    }
  }

  return { files, dirs }
}

export function createWebDavStorage(config: WebDavSyncConfig): SyncStorage {
  const baseUrl = config.url.trim().replace(/\/+$/, '')
  const basePathname = new URL(`${baseUrl}/`).pathname.replace(/\/+$/, '')
  const authHeader = buildAuthHeader(config.username.trim(), config.password)
  const ensuredDirs = new Set<string>()
  const pendingDirs = new Map<string, Promise<void>>()
  let moveSupported = true

  const buildHeaders = (extra?: Record<string, string>) => {
    const headers: Record<string, string> = { ...extra }
    if (authHeader) headers.Authorization = authHeader
    return headers
  }

  const request = async (url: string, init: RequestInit, signal?: AbortSignal) => {
    try {
      return await apiFetch(url, { ...init, signal })
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err
      throw formatNetworkError('webdav', err)
    }
  }

  const mkcol = async (url: string, signal?: AbortSignal, allowRootRetry = false): Promise<void> => {
    const res = await request(url, { method: 'MKCOL', headers: buildHeaders() }, signal)
    void res.body?.cancel()
    // WebDAV 目录已存在时标准响应为 405，部分服务返回 301/200/201/204
    if (res.status === 200 || res.status === 201 || res.status === 204 || res.status === 301 || res.status === 405) return
    if ((res.status === 409 || res.status === 404) && allowRootRetry) {
      await mkcol(`${baseUrl}/`, signal, false)
      await mkcol(url, signal, false)
      return
    }
    throw formatHttpError('webdav', res.status, '创建目录')
  }

  const ensureDir = async (dirPath: string, signal?: AbortSignal) => {
    const clean = normalizeRemotePrefix(dirPath)
    if (!clean) return
    const segments = clean.split('/')
    let current = ''
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment
      if (ensuredDirs.has(current)) continue
      const existing = pendingDirs.get(current)
      if (existing) {
        await existing
        continue
      }
      const targetUrl = `${baseUrl}/${encodePathSegments(current)}/`
      const task = withSyncRetry(() => mkcol(targetUrl, signal, true), signal)
        .then(() => {
          ensuredDirs.add(current)
        })
        .finally(() => {
          pendingDirs.delete(current)
        })
      pendingDirs.set(current, task)
      await task
    }
  }

  const keyToUrl = (key: string) => `${baseUrl}/${encodePathSegments(normalizeRemoteKey(key))}`

  return {
    protocol: 'webdav',

    async testConnection(signal) {
      await withSyncRetry(async () => {
        const rootUrl = `${baseUrl}/`
        const res = await request(rootUrl, {
          method: 'PROPFIND',
          headers: buildHeaders({
            Depth: '0',
            'Content-Type': 'application/xml; charset=utf-8',
          }),
          body: PROPFIND_BODY,
        }, signal)
        if (res.status === 404) {
          void res.body?.cancel()
          await mkcol(rootUrl, signal)
          return
        }
        if (res.status === 207) {
          void res.body?.cancel()
          return
        }
        if (res.status === 200) {
          // 防止误连普通 HTML 页面返回 200 时误判为 WebDAV 成功
          const xmlText = await res.text()
          const doc = new DOMParser().parseFromString(xmlText, 'application/xml')
          if (doc.getElementsByTagName('parsererror').length > 0 || doc.getElementsByTagNameNS('*', 'multistatus').length === 0) {
            throw new SyncStorageError('目标地址未返回有效的 WebDAV 响应，请检查 WebDAV 地址是否正确。')
          }
          return
        }
        void res.body?.cancel()
        throw formatHttpError('webdav', res.status, '连接测试')
      }, signal)
    },

    async get(key, signal) {
      const url = keyToUrl(key)
      return withSyncRetry(async () => {
        const res = await request(url, { method: 'GET', headers: buildHeaders() }, signal)
        if (res.status === 404) {
          void res.body?.cancel()
          return null
        }
        if (!res.ok) {
          void res.body?.cancel()
          throw formatHttpError('webdav', res.status, '下载文件')
        }
        return new Uint8Array(await res.arrayBuffer())
      }, signal)
    },

    async put(key, data, contentType = 'application/octet-stream', signal) {
      const normalized = normalizeRemoteKey(key)
      const slash = normalized.lastIndexOf('/')
      if (slash > 0) {
        await ensureDir(normalized.slice(0, slash), signal)
      }
      const targetUrl = keyToUrl(normalized)

      const rawPut = async (destUrl: string) => {
        const res = await request(destUrl, {
          method: 'PUT',
          headers: buildHeaders({ 'Content-Type': contentType }),
          body: data as BodyInit,
        }, signal)
        void res.body?.cancel()
        if (res.status === 409 || res.status === 404) {
          // 根路径本身尚未创建时尝试创建根路径并重试一次（部分 Nginx WebDAV 返回 404）
          await mkcol(`${baseUrl}/`, signal)
          if (slash > 0) {
            ensuredDirs.clear()
            await ensureDir(normalized.slice(0, slash), signal)
          }
          const retryRes = await request(destUrl, {
            method: 'PUT',
            headers: buildHeaders({ 'Content-Type': contentType }),
            body: data as BodyInit,
          }, signal)
          void retryRes.body?.cancel()
          if (!retryRes.ok) throw formatHttpError('webdav', retryRes.status, '上传文件')
          return
        }
        if (!res.ok) throw formatHttpError('webdav', res.status, '上传文件')
      }

      const cleanupTemp = async (tmpUrl: string) => {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), TEMP_CLEANUP_TIMEOUT_MS)
        try {
          const res = await request(tmpUrl, { method: 'DELETE', headers: buildHeaders() }, ctrl.signal)
          void res.body?.cancel()
        } catch {
          // 清理临时文件失败不影响主流程
        } finally {
          clearTimeout(timer)
        }
      }

      await withSyncRetry(async () => {
        if (!moveSupported) {
          await rawPut(targetUrl)
          return
        }
        // 先写入 .tmp 再通过 MOVE 原子改名，防止上传中途断网留下残缺文件卡死后续同步
        const suffix = Math.random().toString(36).slice(2, 8)
        const tmpKey = `${normalized}.${suffix}.tmp`
        const tmpUrl = keyToUrl(tmpKey)
        let tempCreated = false
        const removeTempIfNeeded = async () => {
          if (!tempCreated) return
          tempCreated = false
          if (signal?.aborted) {
            void cleanupTemp(tmpUrl)
            return
          }
          await cleanupTemp(tmpUrl)
        }
        try {
          await rawPut(tmpUrl)
          tempCreated = true
          let moveRes: Response
          try {
            moveRes = await request(tmpUrl, {
              method: 'MOVE',
              headers: buildHeaders({
                Destination: targetUrl,
                Overwrite: 'T',
              }),
            }, signal)
          } catch (moveErr) {
            if (signal?.aborted || (moveErr instanceof DOMException && moveErr.name === 'AbortError')) {
              throw moveErr
            }
            // PUT 已成功但 MOVE 触发跨域或代理拦截时，尝试降级为直接 PUT；若真断网则直接 PUT 也会抛出网络错误
            await removeTempIfNeeded()
            await rawPut(targetUrl)
            moveSupported = false
            return
          }
          void moveRes.body?.cancel()
          if (moveRes.ok) {
            tempCreated = false
            return
          }
          // PUT 已成功说明具备写权限，MOVE 返回 400/403/405/501/502 通常为反代或简化服务端限制，自动降级为直接 PUT
          if (moveRes.status === 400 || moveRes.status === 403 || moveRes.status === 405 || moveRes.status === 501 || moveRes.status === 502) {
            moveSupported = false
            await removeTempIfNeeded()
            await rawPut(targetUrl)
            return
          }
          throw formatHttpError('webdav', moveRes.status, '移动临时文件')
        } catch (err) {
          await removeTempIfNeeded()
          throw err
        }
      }, signal)
    },

    async head(key, signal) {
      const url = keyToUrl(key)
      return withSyncRetry(async () => {
        const res = await request(url, { method: 'HEAD', headers: buildHeaders() }, signal)
        void res.body?.cancel()
        if (res.status === 404) return false
        if (!res.ok) throw formatHttpError('webdav', res.status, '检查文件')
        return true
      }, signal)
    },

    async delete(key, signal) {
      const url = keyToUrl(key)
      await withSyncRetry(async () => {
        const res = await request(url, { method: 'DELETE', headers: buildHeaders() }, signal)
        void res.body?.cancel()
        if (res.status === 404) return
        if (!res.ok) throw formatHttpError('webdav', res.status, '删除文件')
      }, signal)
    },

    async list(prefix, signal) {
      const clean = normalizeRemotePrefix(prefix)
      const cleanPrefix = clean ? `${clean}/` : ''
      const targetUrl = clean ? `${baseUrl}/${encodePathSegments(clean)}/` : `${baseUrl}/`
      const { files } = await withSyncRetry(async () => {
        const res = await request(targetUrl, {
          method: 'PROPFIND',
          headers: buildHeaders({
            Depth: '1',
            'Content-Type': 'application/xml; charset=utf-8',
          }),
          body: PROPFIND_BODY,
        }, signal)
        if (res.status === 404) {
          void res.body?.cancel()
          return { files: [] as string[], dirs: [] as string[] }
        }
        if (res.status !== 200 && res.status !== 207) {
          void res.body?.cancel()
          throw formatHttpError('webdav', res.status, '列举目录')
        }
        return parsePropfindEntries(await res.text(), targetUrl, basePathname)
      }, signal)
      return cleanPrefix ? files.filter((file) => file.startsWith(cleanPrefix)) : files
    },

    async listRecursive(prefix, signal) {
      const root = normalizeRemotePrefix(prefix)
      const rootPrefix = root ? `${root}/` : ''
      const queue = [root]
      const visited = new Set<string>([root])
      const allFiles: string[] = []

      while (queue.length) {
        const dir = queue.shift()!
        const targetUrl = dir ? `${baseUrl}/${encodePathSegments(dir)}/` : `${baseUrl}/`
        const { files, dirs } = await withSyncRetry(async () => {
          const res = await request(targetUrl, {
            method: 'PROPFIND',
            headers: buildHeaders({
              Depth: '1',
              'Content-Type': 'application/xml; charset=utf-8',
            }),
            body: PROPFIND_BODY,
          }, signal)
          if (res.status === 404) {
            void res.body?.cancel()
            return { files: [] as string[], dirs: [] as string[] }
          }
          if (res.status !== 200 && res.status !== 207) {
            void res.body?.cancel()
            throw formatHttpError('webdav', res.status, '列举目录')
          }
          return parsePropfindEntries(await res.text(), targetUrl, basePathname)
        }, signal)
        for (const file of files) {
          if (!rootPrefix || file.startsWith(rootPrefix)) allFiles.push(file)
        }
        for (const sub of dirs) {
          const normalizedSub = sub.replace(/^\/+|\/+$/g, '')
          if (!normalizedSub || normalizedSub === root || visited.has(normalizedSub)) continue
          if (rootPrefix && !normalizedSub.startsWith(rootPrefix)) continue
          visited.add(normalizedSub)
          queue.push(normalizedSub)
        }
      }
      return allFiles
    },
  }
}
