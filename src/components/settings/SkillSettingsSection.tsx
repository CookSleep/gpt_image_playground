import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTooltip } from '../../hooks/useTooltip'
import type { SkillInfo, SkillTarget } from '../../types'
import { getSkillInfo, installSkill, openSkillDir, removeSkill } from '../../lib/tauriSkill'
import { useStore } from '../../store'
import { CheckIcon, ClaudeCodeIcon, CodexIcon, FolderIcon } from '../icons'
import ViewportTooltip from '../ViewportTooltip'
import { t, useLanguage } from '../../lib/i18n'

export function getSkillLabel(target: SkillTarget) {
  return target === 'agents' ? t('skillSettingsSection.codexAndOthers') : 'Claude Code'
}

const SECTION_TITLE = 'text-sm font-bold text-fg'
const ROW_DESC = 'text-xs leading-relaxed text-fg-muted'
const CARD = 'overflow-hidden rounded-2xl bg-fill divide-y divide-line'
const ICON_TILE = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg raised text-fg-secondary max-sm:self-start'
const SUBTITLE = 'mt-0.5 block text-xs text-fg-muted'
const SUBTITLE_WARN = 'mt-0.5 block text-xs text-tone-amber'
const SMALL_BUTTON = 'rounded-lg raised px-3 py-1.5 text-xs font-medium text-fg-body transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.12]'

/** 卡片中的一行：图标、名称、下方的路径或状态说明，右侧为操作；手机宽度下操作移到文字下方 */
function Row({ icon, title, path, note, warn, children }: { icon: ReactNode; title: string; path?: string; note?: string; warn?: boolean; children: ReactNode }) {
  const tooltip = useTooltip()
  return (
    <div className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2.5 max-sm:flex-wrap max-sm:gap-y-2">
      <span className={ICON_TILE}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-fg">{title}</span>
        {path && (
          <span data-selectable-text className={`${SUBTITLE} truncate max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere]`} {...tooltip.handlers}>
            {path}
            <ViewportTooltip {...tooltip.tooltipProps} className="max-w-sm break-all">
              {path}
            </ViewportTooltip>
          </span>
        )}
        {note && <span className={warn ? SUBTITLE_WARN : SUBTITLE}>{note}</span>}
      </span>
      <span className="flex flex-shrink-0 items-center gap-1.5 max-sm:basis-full max-sm:justify-end">{children}</span>
    </div>
  )
}

/** 仅客户端：把随安装包附带的 Skill 安装到 Claude Code 或 `~/.agents/skills`；改动由 Rust 侧完成，只改名为 gpt-image-playground 的文件夹 */
export default function SkillSettingsSection() {
  const language = useLanguage()
  const showToast = useStore((s) => s.showToast)
  const [info, setInfo] = useState<SkillInfo | null>(null)
  const [error, setError] = useState('')
  // 正在处理的行，处理期间该行的按钮不可用
  const [busy, setBusy] = useState('')

  const load = useCallback((isCancelled?: () => boolean) => {
    getSkillInfo(language).then(
      (i) => {
        if (isCancelled?.()) return
        setInfo(i)
        setError('')
      },
      (err) => {
        if (isCancelled?.()) return
        console.warn('无法读取 Skill 的安装状态：', err)
        setError(typeof err === 'string' ? err : t('skillSettingsSection.couldNotReadSkillInstallationStatus'))
      },
    )
  }, [language])

  useEffect(() => {
    let cancelled = false
    load(() => cancelled)
    return () => { cancelled = true }
  }, [load])

  const act = (key: string, action: () => Promise<SkillInfo>, label: string, done: string) => {
    setBusy(key)
    action()
      .then((i) => {
        setInfo(i)
        showToast(done, 'success')
      })
      .catch((err) => {
        console.warn(`${label} 失败：`, err)
        showToast(typeof err === 'string' ? err : t('skillSettingsSection.actionFailedTryAgain'), 'error')
      })
      .finally(() => setBusy(''))
  }

  const openDir = () => {
    openSkillDir(language).catch((err) => {
      console.warn('打开 Skill 文件夹失败：', err)
      showToast(typeof err === 'string' ? err : t('skillSettingsSection.couldNotOpenTheSkillFolder'), 'error')
    })
  }

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h4 className={SECTION_TITLE}>{t('common.skill')}</h4>
        <p data-selectable-text className={ROW_DESC}>
          {t('skillSettingsSection.theSkillTellsAiToolsWhenAnd')}
        </p>
        {error && <p data-selectable-text className="text-xs text-tone-red">{error}</p>}
      </div>
      {info && (
        <div className={CARD}>
          {info.skills.map((s) => {
            const key = `skill-${s.id}`
            const note = s.state === 'outdated' ? t('skillSettingsSection.updateRequired') : s.state === 'invalid' ? t('skillSettingsSection.thisFolderAlreadyContainsAnotherSkillNamed') : undefined
            return (
              <Row key={s.id} icon={s.id === 'claude' ? <ClaudeCodeIcon className="h-4 w-4" /> : <CodexIcon className="h-4 w-4" />} title={getSkillLabel(s.id)} path={note ? undefined : s.path} note={note} warn>
                {s.state === 'added' && (
                  <span className="mr-1 inline-flex items-center gap-1 text-xs text-tone-green">
                    <CheckIcon className="h-3.5 w-3.5" strokeWidth={2.5} />
                    {t('skillSettingsSection.installed')}
                  </span>
                )}
                {(s.state === 'absent' || s.state === 'outdated') && (
                  <button type="button" className={SMALL_BUTTON} disabled={busy === key} onClick={() => act(key, () => installSkill(s.id, language), 'skill_install', s.state === 'absent' ? t('skillSettingsSection.installed') : t('skillSettingsSection.updated'))}>
                    {s.state === 'absent' ? t('common.install') : t('skillSettingsSection.update')}
                  </button>
                )}
                {(s.state === 'added' || s.state === 'outdated') && (
                  <button type="button" className={SMALL_BUTTON} disabled={busy === key} onClick={() => act(key, () => removeSkill(s.id, language), 'skill_remove', t('skillSettingsSection.removed'))}>
                    {t('skillSettingsSection.remove')}
                  </button>
                )}
              </Row>
            )
          })}
          <Row icon={<FolderIcon className="h-4 w-4" />} title={t('skillSettingsSection.skillFolder')} path={info.skillDir}>
            <button type="button" className={SMALL_BUTTON} onClick={openDir}>
              {t('common.open')}
            </button>
          </Row>
        </div>
      )}
    </section>
  )
}
