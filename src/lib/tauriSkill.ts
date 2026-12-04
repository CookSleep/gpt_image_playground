import { invoke } from '@tauri-apps/api/core'
import type { SkillInfo, SkillTarget } from '../types'

// 仅客户端：Skill 安装、移除与目录打开（Rust 侧见 src-tauri/src/cli/skill.rs）

export function getSkillInfo() {
  return invoke<SkillInfo>('skill_info')
}

export function installSkill(target: SkillTarget) {
  return invoke<SkillInfo>('skill_install', { target })
}

export function removeSkill(target: SkillTarget) {
  return invoke<SkillInfo>('skill_remove', { target })
}

export function openSkillDir() {
  return invoke<void>('skill_open_dir')
}
