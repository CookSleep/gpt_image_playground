import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApiProfile, AppSettings } from '../../types'
import { DEFAULT_DROPDOWN_MAX_HEIGHT, DROPDOWN_PANEL_CLASS, DROPDOWN_SCROLL_CLASS, getDropdownMaxHeight } from '../../lib/dropdown'
import { getDefaultPresetProfileId, getPresetProfileIds, isPresetConfigDeletionPrevented, isPresetConfigOnlyEnabled } from '../../lib/presetConfig'
import { getApiProfileDisplayName } from '../../lib/profileDisplay'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { applyApiProfileDeletion, newId } from '../../lib/settingsActions'
import { createDefaultOpenAIProfile, getDefaultApiProfileId } from '../../providers/profileConfig'
import { useStore } from '../../store'
import { normalizeSettings } from '../../store/settingsSchema'
import { reorderById, useVerticalDragReorder } from '../../hooks/useVerticalDragReorder'
import { ChevronDownIcon, CopyIcon, DragHandleIcon, LinkIcon, PlusIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { t, useLanguage } from '../../lib/i18n'

interface ApiProfileListProps {
  draft: AppSettings
  activeProfile: ApiProfile
  commitSettings: (next: AppSettings) => void
  onCopyImportUrl: (profile: ApiProfile) => void
}

export default function ApiProfileList({ draft, activeProfile, commitSettings, onCopyImportUrl }: ApiProfileListProps) {
  useLanguage()
  const dismissPresetProfile = useStore((s) => s.dismissPresetProfile)
  const reusedTaskApiProfileId = useStore((s) => s.reusedTaskApiProfileId)
  const setReusedTaskApiProfile = useStore((s) => s.setReusedTaskApiProfile)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const profileMenuRef = useRef<HTMLDivElement>(null)
  const profileMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const [showProfileMenu, setShowProfileMenu] = useState(false)
  const [profileMenuMaxHeight, setProfileMenuMaxHeight] = useState(DEFAULT_DROPDOWN_MAX_HEIGHT)

  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const presetDeletionPrevented = isPresetConfigDeletionPrevented()
  const presetProfileIds = getPresetProfileIds()
  const visibleProfiles = presetConfigOnly
    ? draft.profiles.filter((profile) => presetProfileIds.has(profile.id))
    : draft.profiles
  const profileMenuDisabled = presetConfigOnly && visibleProfiles.length <= 1
  const defaultProfileId = getDefaultPresetProfileId() ?? getDefaultApiProfileId(draft)
  const activeProfileName = getApiProfileDisplayName(activeProfile)

  const reorder = useVerticalDragReorder({
    disabled: presetConfigOnly || !showProfileMenu,
    onReorder: (sourceId, targetId, position) => {
      const nextProfiles = reorderById(draft.profiles, (p) => p.id, sourceId, targetId, position)
      if (!nextProfiles) return
      commitSettings(normalizeSettings({ ...draft, profiles: nextProfiles }))
    },
  })

  const updateProfileMenuMaxHeight = useCallback(() => {
    if (!profileMenuTriggerRef.current) return
    setProfileMenuMaxHeight(getDropdownMaxHeight(profileMenuTriggerRef.current))
  }, [])

  useEffect(() => {
    if (!showProfileMenu) return

    const handlePointerDown = (event: PointerEvent) => {
      if (profileMenuRef.current?.contains(event.target as Node)) return
      setShowProfileMenu(false)
    }

    updateProfileMenuMaxHeight()
    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('resize', updateProfileMenuMaxHeight)
    window.addEventListener('scroll', updateProfileMenuMaxHeight, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('resize', updateProfileMenuMaxHeight)
      window.removeEventListener('scroll', updateProfileMenuMaxHeight, true)
    }
  }, [showProfileMenu, updateProfileMenuMaxHeight])

  const confirmCopyProfileImportUrl = (profile: ApiProfile) => {
    setShowProfileMenu(false)
    onCopyImportUrl(profile)
  }

  const addProfile = (profile: ApiProfile) => {
    if (presetConfigOnly) return
    setReusedTaskApiProfile(null)
    commitSettings(normalizeSettings({
      ...draft,
      profiles: [...draft.profiles, profile],
      activeProfileId: profile.id,
    }))
    setShowProfileMenu(false)
  }

  const duplicateActiveProfile = () => {
    addProfile({
      ...activeProfile,
      id: newId(activeProfile.provider === 'openai' ? 'openai' : 'profile'),
      isDefault: undefined,
      name: t('apiProfileList.copiedProfileName', { name: activeProfileName }),
    })
  }

  const switchProfile = (id: string) => {
    if (presetConfigOnly && !presetProfileIds.has(id)) return
    setReusedTaskApiProfile(null)
    const nextDraft = normalizeSettings({ ...draft, activeProfileId: id })
    commitSettings(nextDraft)
    setShowProfileMenu(false)
  }

  const deleteProfile = (id: string) => {
    applyApiProfileDeletion(draft, id, {
      reusedTaskApiProfileId,
      clearReusedTaskApiProfile: () => setReusedTaskApiProfile(null),
      dismissPresetProfile,
      commit: commitSettings,
    })
  }

  return (
    <>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="block text-sm text-fg-secondary">{t('apiProfileList.currentConfiguration')}</span>
        <TooltipButton
          tooltip={t('apiProfileList.copyImportUrl')}
          ariaLabel={t('apiProfileList.copyImportUrlFor', { activeProfileName })}
          onClick={() => confirmCopyProfileImportUrl(activeProfile)}
          className="flex h-5 w-5 items-center justify-center rounded-md text-fg-faint transition hover:bg-fill hover:text-fg-secondary"
        >
          <LinkIcon className="h-3.5 w-3.5" />
        </TooltipButton>
        {!presetConfigOnly && (
          <TooltipButton
            tooltip={t('apiProfileList.duplicateCurrentConfiguration')}
            ariaLabel={t('apiProfileList.duplicateConfiguration', { activeProfileName })}
            onClick={duplicateActiveProfile}
            className="flex h-5 w-5 items-center justify-center rounded-md text-fg-faint transition hover:bg-fill hover:text-fg-secondary"
          >
            <CopyIcon className="h-3.5 w-3.5" />
          </TooltipButton>
        )}
      </div>
      <div ref={profileMenuRef} className="relative">
        <button
          ref={profileMenuTriggerRef}
          type="button"
          onClick={() => {
            if (profileMenuDisabled) return
            if (!showProfileMenu) updateProfileMenuMaxHeight()
            setShowProfileMenu(!showProfileMenu)
          }}
          disabled={profileMenuDisabled}
          className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-transparent bg-fill px-3 py-2 text-sm text-fg-body outline-none transition ${profileMenuDisabled ? 'cursor-not-allowed opacity-70' : 'hover:bg-fill-hover'}`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate">{activeProfileName}</span>
            <span className="shrink-0 rounded bg-tint-blue px-1.5 py-0.5 text-[10px] font-medium text-tone-blue">
              {getApiProviderDisplayLabel(draft, activeProfile.provider)}
            </span>
          </span>
          <ChevronDownIcon className={`w-3.5 h-3.5 flex-shrink-0 text-fg-faint transition-transform duration-200 ${showProfileMenu ? 'rotate-180' : ''}`} />
        </button>

        {showProfileMenu && !profileMenuDisabled && (
          <div className={`absolute right-0 top-full z-50 mt-1.5 w-full animate-dropdown-down ${DROPDOWN_PANEL_CLASS}`} style={{ maxHeight: profileMenuMaxHeight }}>
            <div className={DROPDOWN_SCROLL_CLASS}>
              {!presetConfigOnly && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault()
                    addProfile(createDefaultOpenAIProfile({ id: newId('openai'), name: '新配置' }))
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-tone-blue transition-colors hover:bg-tint-blue"
                >
                  <span className="truncate font-semibold">{t('apiProfileList.createConfiguration')}</span>
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                    <PlusIcon className="h-4 w-4" />
                  </span>
                </button>
              )}
              <div>
                {visibleProfiles.map((profile) => {
                  const profileName = getApiProfileDisplayName(profile)
                  const isDefaultProfile = profile.id === defaultProfileId
                  const isPresetProfile = presetProfileIds.has(profile.id)
                  const isDragged = reorder.draggedId === profile.id
                  const isOver = reorder.overId === profile.id && !isDragged
                  return (
                    <div
                      key={profile.id}
                      data-profile-id={profile.id}
                      {...(!presetConfigOnly ? reorder.getItemProps(profile.id) : {})}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('[data-drag-handle]')) return
                        e.preventDefault()
                        switchProfile(profile.id)
                      }}
                      className={`relative group flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs transition-colors ${isDragged ? 'opacity-40 bg-fill' : profile.id === activeProfile.id ? 'bg-fill-hover font-medium text-tone-blue' : 'text-fg-body hover:bg-fill'}`}
                    >
                      {isOver && reorder.dropPosition === 'before' && (
                        <div className="absolute -top-[1px] left-0 right-0 h-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
                      )}
                      {isOver && reorder.dropPosition === 'after' && (
                        <div className="absolute -bottom-[1px] left-0 right-0 h-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
                      )}
                      <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
                        {!presetConfigOnly && (
                          <div
                            {...reorder.getHandleProps(profile.id)}
                            aria-label={t('common.dragToReorder')}
                            className="flex cursor-grab active:cursor-grabbing items-center justify-center text-fg-faint opacity-60 transition-opacity hover:opacity-100 touch-none select-none"
                          >
                            <DragHandleIcon className="h-3.5 w-3.5" />
                          </div>
                        )}
                        <span className="min-w-0 truncate">{profileName}</span>
                        <span className={`rounded px-1.5 py-0.5 text-[10px] shrink-0 ${profile.id === activeProfile.id ? 'bg-tint-blue-strong text-tone-blue-strong' : 'bg-fill text-fg-muted'}`}>
                          {getApiProviderDisplayLabel(draft, profile.provider)}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <TooltipButton
                          tooltip={t('apiProfileList.copyImportUrl')}
                          ariaLabel={t('apiProfileList.copyImportUrlFor2', { profileName })}
                          stopPropagation
                          onClick={(e) => {
                            e.preventDefault()
                            confirmCopyProfileImportUrl(profile)
                          }}
                          wrapperClassName="relative flex h-5 w-5 shrink-0"
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-faint opacity-60 transition-all hover:bg-fill hover:text-fg-secondary hover:opacity-100"
                        >
                          <LinkIcon className="h-3.5 w-3.5" />
                        </TooltipButton>
                        {!presetConfigOnly && (isDefaultProfile || draft.profiles.length > 1) && (
                          <TooltipButton
                            tooltip={isPresetProfile && presetDeletionPrevented ? t('apiProfileList.presetConfigurationsCanTBeDeleted') : t('apiProfileList.deleteConfiguration')}
                            disabled={isPresetProfile && presetDeletionPrevented}
                            showOnClick={isPresetProfile && presetDeletionPrevented}
                            stopPropagation
                            onClick={(e) => {
                              e.preventDefault()
                              setConfirmDialog({
                                title: t('apiProfileList.deleteConfiguration'),
                                message: t('apiProfileList.deleteTheConfiguration', { profileName }),
                                tone: 'danger',
                                action: () => deleteProfile(profile.id),
                              })
                            }}
                            wrapperClassName="relative flex h-5 w-5 shrink-0"
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded opacity-60 transition-all ${isPresetProfile && presetDeletionPrevented ? 'cursor-not-allowed text-fg-disabled' : 'text-fg-faint hover:bg-danger-hover hover:text-tone-red hover:opacity-100'}`}
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </TooltipButton>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  )
}
