import { invoke } from '@tauri-apps/api/core'
import type { Language, SkillInfo, SkillTarget } from '../types'
import { getLanguage } from './i18n'

// 仅客户端：Skill 安装、移除与目录打开（Rust 侧见 src-tauri/src/cli/skill.rs）

export function getSkillInfo(language: Language = getLanguage()) {
  return invoke<SkillInfo>('skill_info', { language })
}

export function installSkill(target: SkillTarget, language: Language = getLanguage()) {
  return invoke<SkillInfo>('skill_install', { target, language })
}

export function removeSkill(target: SkillTarget, language: Language = getLanguage()) {
  return invoke<SkillInfo>('skill_remove', { target, language })
}

export function openSkillDir(language: Language = getLanguage()) {
  return invoke<void>('skill_open_dir', { language })
}
