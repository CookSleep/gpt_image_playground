import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn().mockResolvedValue(undefined),
}))

import { invoke } from '@tauri-apps/api/core'
import { setLanguage } from './i18n'
import { getSkillInfo, installSkill, openSkillDir, removeSkill } from './tauriSkill'

describe('tauriSkill', () => {
  afterEach(() => {
    setLanguage('zh-CN')
    vi.clearAllMocks()
  })

  it('默认将当前界面语言传给 Rust Skill 命令', async () => {
    setLanguage('en')
    await getSkillInfo()
    await installSkill('claude')
    await removeSkill('agents')
    await openSkillDir()

    expect(invoke).toHaveBeenNthCalledWith(1, 'skill_info', { language: 'en' })
    expect(invoke).toHaveBeenNthCalledWith(2, 'skill_install', { target: 'claude', language: 'en' })
    expect(invoke).toHaveBeenNthCalledWith(3, 'skill_remove', { target: 'agents', language: 'en' })
    expect(invoke).toHaveBeenNthCalledWith(4, 'skill_open_dir', { language: 'en' })
  })

  it('支持显式传入目标语言', async () => {
    setLanguage('zh-CN')
    await getSkillInfo('en')
    await installSkill('agents', 'en')
    await removeSkill('claude', 'zh-CN')
    await openSkillDir('en')

    expect(invoke).toHaveBeenNthCalledWith(1, 'skill_info', { language: 'en' })
    expect(invoke).toHaveBeenNthCalledWith(2, 'skill_install', { target: 'agents', language: 'en' })
    expect(invoke).toHaveBeenNthCalledWith(3, 'skill_remove', { target: 'claude', language: 'zh-CN' })
    expect(invoke).toHaveBeenNthCalledWith(4, 'skill_open_dir', { language: 'en' })
  })
})
