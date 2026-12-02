import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { embedDefaultConfig } from './embedDefaultConfig'
import { loadCustomProviderSettingsFromUrl, loadEmbeddedDefaultConfig } from '../src/lib/customProviderConfigUrl'

afterEach(() => vi.unstubAllGlobals())

it('本地文件、远程 JSON、内嵌值和部署链接都在加载时拒绝内置 ID', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'preset-'))
  const file = join(dir, 'config.json')
  const json = JSON.stringify({ customProviders: [{ id: 'new-api', submit: {} }] })
  const embedded = 'embedded-config:' + Buffer.from(json).toString('base64')
  const url = 'https://example.test/?' + new URLSearchParams({ settings: JSON.stringify({ settings: JSON.parse(json) }) })
  try {
    writeFileSync(file, json)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(json)))
    for (const source of [file, 'https://example.test/config.json', embedded, url, new URL(url).search, url.replace('https://example.test', 'gpt-image-playground://')]) {
      await expect(embedDefaultConfig(source)).rejects.toThrow('id「new-api」与内置服务商冲突')
    }
    await expect(loadCustomProviderSettingsFromUrl(url)).rejects.toThrow('请修改自定义服务商 ID')
    expect(() => loadEmbeddedDefaultConfig(embedded)).toThrow('请修改自定义服务商 ID')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  [{ profiles: [{ provider: 'openai', id: 'p', isDefault: true }, { provider: 'fal', id: ' p ' }] }, 'id「p」重复'],
  [{ profiles: [{ provider: 'missing' }] }, '引用了不存在'],
  [{ profiles: [{ provider: 'openai', id: 'p' }], agent: { textProfileId: 'p' } }, 'agent.textProfileId'],
  [{ profiles: [{ provider: 'new-api', apiMode: 'responses', model: 'gpt-image-2', id: 'p' }], agent: { textProfileId: 'p' } }, 'agent.textProfileId'],
  [{ profiles: [{ provider: 'fal' }], agent: { imageProfileId: 'missing' } }, 'agent.imageProfileId'],
])('构建拒绝无效的配置和 Agent 引用', async (config, message) => {
  const source = 'https://example.test/?' + new URLSearchParams({ settings: JSON.stringify(config) })
  await expect(embedDefaultConfig(source)).rejects.toThrow(String(message))
})

it('预置单地址指定未知或空 provider 时终止构建', async () => {
  for (const id of ['unknown', '']) {
    await expect(embedDefaultConfig(`https://example.test/?provider=${id}`)).rejects.toThrow(`provider「${id}」无效`)
  }
})
