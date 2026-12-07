// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSyncScopeKey, isLegacySyncScopeKey, normalizeSyncConfig, validateSyncConnectionConfig } from './syncConfig'
import { createS3Storage, signS3Request } from './syncS3'
import { isAbortError, normalizeRemoteKey, parseXmlDocument, SyncStorageError } from './syncStorage'
import { createWebDavStorage } from './syncWebDav'

describe('syncStorage & transports', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('blocks path traversal and unsafe remote keys', () => {
    expect(normalizeRemoteKey('blobs/ab/abcd1234')).toBe('blobs/ab/abcd1234')
    expect(() => normalizeRemoteKey('../secret')).toThrow()
    expect(() => normalizeRemoteKey('blobs/../meta.json')).toThrow()
    expect(() => normalizeRemoteKey('')).toThrow()
  })

  it('detects abort errors and validates XML documents via shared helpers', () => {
    const controller = new AbortController()
    expect(isAbortError(new Error('network'), controller.signal)).toBe(false)
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true)
    controller.abort()
    expect(isAbortError(new Error('any'), controller.signal)).toBe(true)

    const doc = parseXmlDocument('<root><item>ok</item></root>', 'bad xml')
    expect(doc.getElementsByTagName('item')[0]?.textContent).toBe('ok')
    expect(() => parseXmlDocument('<root><unclosed>', 'bad xml')).toThrow(SyncStorageError)
  })

  it('generates deterministic AWS SigV4 signature and lists paginated S3 objects', async () => {
    const signed = signS3Request({
      method: 'GET',
      url: new URL('https://s3.example.com/my-bucket/'),
      hostHeader: 's3.example.com',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      query: [['prefix', 'app/tasks/'], ['list-type', '2']],
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      date: new Date('2026-01-02T03:04:05.000Z'),
    })
    expect(signed.requestUrl).toBe('https://s3.example.com/my-bucket/?list-type=2&prefix=app%2Ftasks%2F')
    expect(signed.headers['x-amz-date']).toBe('20260102T030405Z')
    expect(signed.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20260102\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/)

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(`<?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <IsTruncated>true</IsTruncated>
          <NextContinuationToken>tok-2</NextContinuationToken>
          <Contents><Key>app/tasks/deltas/1.json.gz</Key></Contents>
        </ListBucketResult>`, { status: 200 }))
      .mockResolvedValueOnce(new Response(`<?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <IsTruncated>false</IsTruncated>
          <Contents><Key>app/tasks/deltas/2.json.gz</Key></Contents>
        </ListBucketResult>`, { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const s3 = createS3Storage({
      endpoint: 'https://s3.example.com',
      region: 'auto',
      bucket: 'my-bucket',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      prefix: 'app',
      forcePathStyle: true,
    })

    const keys = await s3.list('tasks/deltas')
    expect(keys).toEqual(['tasks/deltas/1.json.gz', 'tasks/deltas/2.json.gz'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('handles WebDAV atomic PUT+MOVE, 405 MOVE fallback, MKCOL 405, UTF-8 Basic Auth, and recursive PROPFIND', async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; destination: string | null }> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)
      calls.push({ url, method, auth: headers.get('Authorization'), destination: headers.get('Destination') })

      if (method === 'MKCOL') return new Response('', { status: 405 })
      if (method === 'PUT') return new Response('', { status: 201 })
      if (method === 'MOVE') return new Response(null, { status: 204 })
      if (method === 'PROPFIND') {
        if (url.endsWith('/blobs/')) {
          return new Response(`<?xml version="1.0" encoding="utf-8"?>
            <d:multistatus xmlns:d="DAV:">
              <d:response><d:href>/dav/sync/blobs/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
              <d:response><d:href>/dav/sync/blobs/ab/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
            </d:multistatus>`, { status: 207 })
        }
        if (url.endsWith('/blobs/ab/')) {
          return new Response(`<?xml version="1.0" encoding="utf-8"?>
            <d:multistatus xmlns:d="DAV:">
              <d:response><d:href>/dav/sync/blobs/ab/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
              <d:response><d:href>/dav/sync/blobs/ab/abcd1234</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>
            </d:multistatus>`, { status: 207 })
        }
        return new Response(`<?xml version="1.0" encoding="utf-8"?>
          <d:multistatus xmlns:d="DAV:">
            <d:response>
              <d:href>/dav/sync/tasks/deltas/</d:href>
              <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
            </d:response>
            <d:response>
              <d:href>/dav/sync/tasks/deltas/0001-a.json.gz</d:href>
              <d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat>
            </d:response>
          </d:multistatus>`, { status: 207 })
      }
      return new Response('', { status: 404 })
    }) as typeof fetch

    const dav = createWebDavStorage({
      url: 'https://dav.example.com/dav/sync/',
      username: '用户',
      password: '密码',
    })

    await dav.put('tasks/deltas/0001-a.json.gz', new Uint8Array([1, 2, 3]), 'application/gzip')
    const listed = await dav.list('tasks/deltas')
    const blobs = await dav.listRecursive('blobs')

    expect(listed).toEqual(['tasks/deltas/0001-a.json.gz'])
    expect(blobs).toEqual(['blobs/ab/abcd1234'])
    expect(calls.some((c) => c.method === 'MKCOL')).toBe(true)
    expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('.tmp'))).toBe(true)
    expect(calls.some((c) => c.method === 'MOVE' && c.destination === 'https://dav.example.com/dav/sync/tasks/deltas/0001-a.json.gz')).toBe(true)
    expect(calls[0].auth).toMatch(/^Basic /)
  })

  it('rejects non-WebDAV HTML 200 responses, falls back when MOVE returns 405, and retries PUT 404 after MKCOL', async () => {
    globalThis.fetch = vi.fn(async () => new Response('<html>login</html>', { status: 200 })) as typeof fetch
    const dav = createWebDavStorage({ url: 'https://dav.example.com/dav/sync', username: '', password: '' })
    await expect(dav.testConnection()).rejects.toThrow('有效的 WebDAV 响应')

    let directPutAttempts = 0
    const methods: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      methods.push(`${method} ${url}`)
      if (method === 'PUT' && url.endsWith('.tmp')) return new Response('', { status: 201 })
      if (method === 'MOVE') return new Response('', { status: 405 })
      if (method === 'DELETE') return new Response(null, { status: 204 })
      if (method === 'PUT') {
        directPutAttempts++
        return new Response('', { status: directPutAttempts === 1 ? 404 : 201 })
      }
      if (method === 'MKCOL') return new Response('', { status: 201 })
      return new Response('', { status: 404 })
    }) as typeof fetch

    await dav.put('meta.json', new Uint8Array([123, 125]), 'application/json')
    expect(directPutAttempts).toBe(2)
    expect(methods.some((m) => m.startsWith('MOVE '))).toBe(true)
    expect(methods.some((m) => m.startsWith('DELETE '))).toBe(true)
  })

  it('preserves intermediate user input in syncConfig and validates traversal prefixes', () => {
    const edited = normalizeSyncConfig({
      protocol: 's3',
      s3: {
        endpoint: 'https://s3.example.com',
        region: '',
        bucket: 'my-bucket',
        accessKeyId: 'AKIA',
        secretAccessKey: 'SECRET',
        prefix: 'backups/nested/',
        forcePathStyle: true,
      },
    })
    expect(edited.s3.region).toBe('')
    expect(edited.s3.prefix).toBe('backups/nested/')
    expect(validateSyncConnectionConfig(edited)).toBe('请填写区域（如 auto、us-east-1）')

    const badPrefix = normalizeSyncConfig({
      ...edited,
      s3: { ...edited.s3, region: 'us-east-1', prefix: 'backups/../evil' },
    })
    expect(validateSyncConnectionConfig(badPrefix)).toBe('同步目录前缀不能包含 . 或 ..')

    expect(normalizeSyncConfig({ concurrency: 0 }).concurrency).toBe(1)
    expect(normalizeSyncConfig({ concurrency: 99 }).concurrency).toBe(16)
    expect(normalizeSyncConfig({ concurrency: 6.8 }).concurrency).toBe(6)
    expect(normalizeSyncConfig({ concurrency: 'bad' }).concurrency).toBe(4)
  })

  it('normalizes URLs and scopes WebDAV by username without breaking S3 or invalid input', () => {
    const webdavA = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'HTTPS://DAV.Example.com:443/dav/App/', username: ' alice@example.com ', password: 'p1' },
    })
    const webdavASame = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'https://dav.example.com/dav/tmp/../App', username: 'alice@example.com', password: 'p2' },
    })
    const webdavHttpDefaultPort = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'HTTP://DAV.Example.com:80/dav/', username: 'alice@example.com', password: 'p1' },
    })
    const webdavHttpPlain = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'http://dav.example.com/dav', username: 'alice@example.com', password: 'p1' },
    })
    const webdavB = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'https://dav.example.com/dav/App', username: 'bob@example.com', password: 'p1' },
    })
    const webdavUpperUser = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'https://dav.example.com/dav/App', username: 'Alice@example.com', password: 'p1' },
    })
    const webdavLowerPath = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'https://dav.example.com/dav/app', username: 'alice@example.com', password: 'p1' },
    })

    expect(getSyncScopeKey(webdavA)).toBe(getSyncScopeKey(webdavASame))
    expect(getSyncScopeKey(webdavHttpDefaultPort)).toBe(getSyncScopeKey(webdavHttpPlain))
    expect(getSyncScopeKey(webdavA)).not.toBe(getSyncScopeKey(webdavB))
    expect(getSyncScopeKey(webdavA)).not.toBe(getSyncScopeKey(webdavUpperUser))
    expect(getSyncScopeKey(webdavA)).not.toBe(getSyncScopeKey(webdavLowerPath))

    // 用户名或路径含分隔符时互不碰撞
    const pipePath = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'https://dav.example.com/a|b', username: 'c', password: '' },
    })
    const pipeUser = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'https://dav.example.com/a', username: 'b|c', password: '' },
    })
    expect(getSyncScopeKey(pipePath)).not.toBe(getSyncScopeKey(pipeUser))

    // S3 规范化协议、主机名与默认端口，忽略密钥变化
    const s3A = normalizeSyncConfig({
      protocol: 's3',
      s3: { endpoint: 'HTTPS://S3.Example.com:443/', bucket: 'my-bucket', accessKeyId: 'AK1', prefix: 'app' },
    })
    const s3B = normalizeSyncConfig({
      protocol: 's3',
      s3: { endpoint: 'https://s3.example.com', bucket: 'my-bucket', accessKeyId: 'AK2', prefix: '/app/' },
    })
    expect(getSyncScopeKey(s3A)).toBe(getSyncScopeKey(s3B))

    // 输入未完成或非 http(s) 协议时回退原始文本而不抛错
    const typingUrl = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'not-a-url/', username: 'alice', password: '' },
    })
    const nonHttpUrl = normalizeSyncConfig({
      protocol: 'webdav',
      webdav: { url: 'foo:bar', username: 'alice', password: '' },
    })
    expect(getSyncScopeKey(typingUrl)).toBe('webdav:not-a-url|alice')
    expect(getSyncScopeKey(nonHttpUrl)).toBe('webdav:foo:bar|alice')

    // 旧格式识别：仅匹配未含用户名的旧 WebDAV key 或未规范化的旧 S3 key
    expect(isLegacySyncScopeKey('webdav:https://DAV.Example.com:443/dav/App', webdavA)).toBe(true)
    expect(isLegacySyncScopeKey(getSyncScopeKey(webdavB), webdavA)).toBe(false)
    expect(isLegacySyncScopeKey('webdav:https://dav.example.com/dav/App|', webdavA)).toBe(false)
    expect(isLegacySyncScopeKey('s3:https://S3.Example.com:443|my-bucket|app', s3B)).toBe(true)
    expect(isLegacySyncScopeKey('s3:https://S3.Example.com|other-bucket|app', s3B)).toBe(false)
  })
})
