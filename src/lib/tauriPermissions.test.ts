import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')
const tauriDir = join(repoRoot, 'src-tauri')

function parseRegisteredCommands() {
  const source = readFileSync(join(tauriDir, 'src/lib.rs'), 'utf8')
  const match = source.match(/tauri::generate_handler!\[([\s\S]*?)\]/)
  if (!match) throw new Error('在 src-tauri/src/lib.rs 中找不到 tauri::generate_handler![...]')
  return match[1]
    .replace(/\/\/.*$/gm, '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split('::').pop()!)
}

function parsePermissionFiles() {
  const dir = join(tauriDir, 'permissions')
  const files = readdirSync(dir).filter((name) => name.endsWith('.toml')).sort()
  const commands: string[] = []
  const identifiers: string[] = []
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8')
    for (const match of text.matchAll(/^identifier\s*=\s*"([^"]+)"/gm)) {
      identifiers.push(match[1])
    }
    for (const block of text.matchAll(/commands\.allow\s*=\s*\[([\s\S]*?)\]/g)) {
      for (const item of block[1].matchAll(/"([^"]+)"/g)) {
        commands.push(item[1])
      }
    }
  }
  return { commands, identifiers }
}

describe('Tauri 命令与权限清单一致性', () => {
  it('lib.rs 注册的命令与 permissions/*.toml 允许的命令完全一致且无重复', () => {
    const registered = parseRegisteredCommands()
    const { commands: allowed } = parsePermissionFiles()

    expect(registered.length).toBeGreaterThan(0)
    expect(new Set(registered).size).toBe(registered.length)
    expect(new Set(allowed).size).toBe(allowed.length)

    const registeredSet = new Set(registered)
    const allowedSet = new Set(allowed)
    const missingInPermissions = registered.filter((cmd) => !allowedSet.has(cmd))
    const extraInPermissions = allowed.filter((cmd) => !registeredSet.has(cmd))

    expect(missingInPermissions).toEqual([])
    expect(extraInPermissions).toEqual([])
  })

  it('capabilities/default.json 引用了全部自定义权限集', () => {
    const { identifiers } = parsePermissionFiles()
    const capability = JSON.parse(readFileSync(join(tauriDir, 'capabilities/default.json'), 'utf8')) as {
      permissions: Array<string | { identifier: string }>
    }
    const granted = new Set(capability.permissions.map((item) => typeof item === 'string' ? item : item.identifier))
    const missing = identifiers.filter((id) => !granted.has(id))
    expect(identifiers.length).toBeGreaterThan(0)
    expect(missing).toEqual([])
  })
})
