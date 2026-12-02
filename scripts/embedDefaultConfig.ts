import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadEmbeddedDefaultConfig } from '../src/lib/customProviderConfigUrl'
import { parseDefaultApiUrl } from '../src/lib/defaultApiUrl'
import { EMBEDDED_CONFIG_PREFIX, parseConfigUrl } from '../src/lib/importableConfigUrl'
import { importCustomProviderSettingsFromJson } from '../src/providers/providerImport'

export async function embedDefaultConfig(value: string) {
  const source = value.trim()
  if (!source || loadEmbeddedDefaultConfig(source)) return source

  const url = parseConfigUrl(source)
  let json = url?.searchParams.get('settings') ?? null
  if (json === null) {
    if (url && /^https?:$/.test(url.protocol) && url.pathname.toLowerCase().endsWith('.json')) {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`预置配置请求失败：HTTP ${response.status}`)
      json = await response.text()
    } else {
      const fileUrl = url?.protocol === 'file:'
      const path = fileUrl ? fileURLToPath(url) : resolve(source)
      if (!existsSync(path)) {
        if (fileUrl || source.toLowerCase().endsWith('.json')) throw new Error(`预置配置文件不存在：${path}`)
        parseDefaultApiUrl(source)
        return source
      }
      json = readFileSync(path, 'utf8')
    }
  }
  importCustomProviderSettingsFromJson(json, [], { deploymentConfig: true })
  return EMBEDDED_CONFIG_PREFIX + Buffer.from(json).toString('base64')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  embedDefaultConfig(process.env.DEFAULT_API_URL ?? '').then((value) => process.stdout.write(value)).catch((err) => {
    console.error('部署配置加载失败：', err.message)
    process.exitCode = 1
  })
}
