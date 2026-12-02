import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ApiProfile, AppSettings } from '../../types'
import { DEFAULT_DROPDOWN_MAX_HEIGHT, DROPDOWN_PANEL_CLASS, DROPDOWN_SCROLL_CLASS, getDropdownMaxHeight } from '../../lib/dropdown'
import { getDefaultPresetProfileId, getPresetProfileIds, isPresetConfigDeletionPrevented, isPresetConfigOnlyEnabled } from '../../lib/presetConfig'
import { getApiProfileDeleteBlock, newId, removeApiProfile } from '../../lib/settingsActions'
import { createDefaultOpenAIProfile, getApiProviderLabel, getDefaultApiProfileId } from '../../providers/profileConfig'
import { useStore } from '../../store'
import { normalizeSettings } from '../../store/settingsSchema'
import { ChevronDownIcon, CopyIcon, DragHandleIcon, LinkIcon, PlusIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import ViewportTooltip from '../ViewportTooltip'

interface ApiProfileListProps {
  draft: AppSettings
  activeProfile: ApiProfile
  commitSettings: (next: AppSettings) => void
  onCopyImportUrl: (profile: ApiProfile) => void
}

function getProfileDropPosition(target: HTMLElement, clientY: number) {
  const rect = target.getBoundingClientRect()
  const container = target.closest('.custom-scrollbar')
  if (container) {
    const bounds = container.getBoundingClientRect()
    if (clientY < bounds.top + 30) container.scrollTop -= 10
    else if (clientY > bounds.bottom - 30) container.scrollTop += 10
  }
  return clientY >= rect.top + rect.height / 2 ? 'after' : 'before'
}

export default function ApiProfileList({ draft, activeProfile, commitSettings, onCopyImportUrl }: ApiProfileListProps) {
  const dismissPresetProfile = useStore((s) => s.dismissPresetProfile)
  const reusedTaskApiProfileId = useStore((s) => s.reusedTaskApiProfileId)
  const setReusedTaskApiProfile = useStore((s) => s.setReusedTaskApiProfile)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const profileMenuRef = useRef<HTMLDivElement>(null)
  const profileMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const profileImportUrlTooltipTimerRef = useRef<number | null>(null)
  const duplicateProfileTooltipTimerRef = useRef<number | null>(null)
  const [showProfileMenu, setShowProfileMenu] = useState(false)
  const [profileMenuMaxHeight, setProfileMenuMaxHeight] = useState(DEFAULT_DROPDOWN_MAX_HEIGHT)
  const [profileImportUrlTooltipVisible, setProfileImportUrlTooltipVisible] = useState(false)
  const [duplicateProfileTooltipVisible, setDuplicateProfileTooltipVisible] = useState(false)
  const [draggedProfileId, setDraggedProfileId] = useState<string | null>(null)
  const [dragOverProfileId, setDragOverProfileId] = useState<string | null>(null)
  const [dragDropPosition, setDragDropPosition] = useState<'before' | 'after' | null>(null)
  const [profileTouchDragPreview, setProfileTouchDragPreview] = useState<{
    label: string
    providerLabel: string
    x: number
    y: number
    width: number
    height: number
    offsetX: number
    offsetY: number
  } | null>(null)
  const profileTouchDragRef = useRef<{ id: string, startX: number, startY: number, moved: boolean } | null>(null)

  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const presetDeletionPrevented = isPresetConfigDeletionPrevented()
  const presetProfileIds = getPresetProfileIds()
  const visibleProfiles = presetConfigOnly
    ? draft.profiles.filter((profile) => presetProfileIds.has(profile.id))
    : draft.profiles
  const profileMenuDisabled = presetConfigOnly && visibleProfiles.length <= 1
  const defaultProfileId = getDefaultPresetProfileId() ?? getDefaultApiProfileId(draft)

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

  useEffect(() => () => {
    if (profileImportUrlTooltipTimerRef.current != null) window.clearTimeout(profileImportUrlTooltipTimerRef.current)
    if (duplicateProfileTooltipTimerRef.current != null) window.clearTimeout(duplicateProfileTooltipTimerRef.current)
  }, [])

  useEffect(() => {
    if (!profileTouchDragPreview) return

    const preventTouchScroll = (event: TouchEvent) => {
      event.preventDefault()
    }
    const listenerOptions = { passive: false, capture: true } as AddEventListenerOptions
    const previousOverflow = document.body.style.overflow
    const previousOverscroll = document.body.style.overscrollBehavior

    document.body.style.overflow = 'hidden'
    document.body.style.overscrollBehavior = 'none'
    window.addEventListener('touchmove', preventTouchScroll, listenerOptions)

    return () => {
      document.body.style.overflow = previousOverflow
      document.body.style.overscrollBehavior = previousOverscroll
      window.removeEventListener('touchmove', preventTouchScroll, listenerOptions)
    }
  }, [profileTouchDragPreview])

  const clearProfileImportUrlTooltipTimer = () => {
    if (profileImportUrlTooltipTimerRef.current != null) {
      window.clearTimeout(profileImportUrlTooltipTimerRef.current)
      profileImportUrlTooltipTimerRef.current = null
    }
  }

  const clearDuplicateProfileTooltipTimer = () => {
    if (duplicateProfileTooltipTimerRef.current != null) {
      window.clearTimeout(duplicateProfileTooltipTimerRef.current)
      duplicateProfileTooltipTimerRef.current = null
    }
  }

  const confirmCopyProfileImportUrl = (profile: ApiProfile) => {
    setShowProfileMenu(false)
    setProfileImportUrlTooltipVisible(false)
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
    setDuplicateProfileTooltipVisible(false)
    addProfile({
      ...activeProfile,
      id: newId(activeProfile.provider === 'openai' ? 'openai' : 'profile'),
      isDefault: undefined,
      name: `${activeProfile.name}（复制）`,
    })
  }

  const switchProfile = (id: string) => {
    if (presetConfigOnly && !presetProfileIds.has(id)) return
    setReusedTaskApiProfile(null)
    const nextDraft = normalizeSettings({ ...draft, activeProfileId: id })
    commitSettings(nextDraft)
    setShowProfileMenu(false)
  }

  const handleProfileDragStart = (e: React.DragEvent, id: string) => {
    if (presetConfigOnly) return
    setDraggedProfileId(id)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
  }

  const handleProfileDragOver = (e: React.DragEvent, targetId: string) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'

    const position = getProfileDropPosition(e.currentTarget as HTMLElement, e.clientY)
    if (dragOverProfileId !== targetId || dragDropPosition !== position) {
      setDragOverProfileId(targetId)
      setDragDropPosition(position)
    }
  }

  const handleProfileDragEnd = () => {
    setDraggedProfileId(null)
    setDragOverProfileId(null)
    setDragDropPosition(null)
    setProfileTouchDragPreview(null)
    profileTouchDragRef.current = null
  }

  const moveProfileToDropTarget = (sourceId: string, targetId: string, position: 'before' | 'after' | null) => {
    if (presetConfigOnly || !sourceId || sourceId === targetId) return

    const sourceIndex = draft.profiles.findIndex((p) => p.id === sourceId)
    const targetIndex = draft.profiles.findIndex((p) => p.id === targetId)
    if (sourceIndex < 0 || targetIndex < 0) return

    const newProfiles = [...draft.profiles]
    const [removed] = newProfiles.splice(sourceIndex, 1)

    let newTargetIndex = targetIndex
    if (position === 'after') newTargetIndex++
    if (sourceIndex < targetIndex) newTargetIndex--

    newProfiles.splice(newTargetIndex, 0, removed)

    const nextDraft = normalizeSettings({ ...draft, profiles: newProfiles })
    commitSettings(nextDraft)
  }

  const handleProfileDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault()
    moveProfileToDropTarget(e.dataTransfer.getData('text/plain'), targetId, dragDropPosition)
    handleProfileDragEnd()
  }

  const handleProfileTouchStart = (e: React.TouchEvent, profile: ApiProfile) => {
    if (presetConfigOnly) return
    if (!(e.target as HTMLElement).closest('[data-drag-handle]')) return
    const touch = e.touches[0]
    const rect = e.currentTarget.getBoundingClientRect()

    e.preventDefault()
    e.stopPropagation()
    profileTouchDragRef.current = { id: profile.id, startX: touch.clientX, startY: touch.clientY, moved: false }
    setDraggedProfileId(profile.id)
    setProfileTouchDragPreview({
      label: profile.name,
      providerLabel: getApiProviderLabel(draft, profile.provider),
      x: touch.clientX,
      y: touch.clientY,
      width: rect.width,
      height: rect.height,
      offsetX: touch.clientX - rect.left,
      offsetY: touch.clientY - rect.top,
    })
  }

  const handleProfileTouchMove = (e: React.TouchEvent) => {
    const drag = profileTouchDragRef.current
    if (!drag) return
    const touch = e.touches[0]

    if (!drag.moved) {
      if (Math.abs(touch.clientX - drag.startX) > 5 || Math.abs(touch.clientY - drag.startY) > 5) {
        drag.moved = true
      } else {
        return
      }
    }

    e.preventDefault()
    setProfileTouchDragPreview((current) => current ? { ...current, x: touch.clientX, y: touch.clientY } : current)

    const el = document.elementFromPoint(touch.clientX, touch.clientY)
    const targetElement = el?.closest('[data-profile-id]') as HTMLElement | null
    if (!targetElement) return

    const targetId = targetElement.getAttribute('data-profile-id')
    if (!targetId) return

    setDragOverProfileId(targetId)
    setDragDropPosition(getProfileDropPosition(targetElement, touch.clientY))
  }

  const handleProfileTouchEnd = (e: React.TouchEvent) => {
    const drag = profileTouchDragRef.current
    if (!drag) return
    if (drag.moved && dragOverProfileId && dragOverProfileId !== drag.id) {
      e.preventDefault()
      moveProfileToDropTarget(drag.id, dragOverProfileId, dragDropPosition)
    }
    handleProfileDragEnd()
  }

  const deleteProfile = (id: string) => {
    if (getApiProfileDeleteBlock(draft, id)) return
    if (id === reusedTaskApiProfileId) setReusedTaskApiProfile(null)
    if (presetProfileIds.has(id)) dismissPresetProfile(id)
    commitSettings(removeApiProfile(draft, id))
  }

  return (
    <>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="block text-sm text-gray-600 dark:text-gray-300">当前配置</span>
        <span className="relative inline-flex">
          <button
            type="button"
            onClick={() => confirmCopyProfileImportUrl(activeProfile)}
            onMouseEnter={() => setProfileImportUrlTooltipVisible(true)}
            onMouseLeave={() => setProfileImportUrlTooltipVisible(false)}
            onFocus={() => setProfileImportUrlTooltipVisible(true)}
            onBlur={() => setProfileImportUrlTooltipVisible(false)}
            onTouchStart={() => {
              clearProfileImportUrlTooltipTimer()
              profileImportUrlTooltipTimerRef.current = window.setTimeout(() => {
                setProfileImportUrlTooltipVisible(true)
                profileImportUrlTooltipTimerRef.current = null
              }, 450)
            }}
            onTouchEnd={clearProfileImportUrlTooltipTimer}
            onTouchCancel={clearProfileImportUrlTooltipTimer}
            className="flex h-5 w-5 items-center justify-center rounded-md text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.08] dark:hover:text-gray-200"
            aria-label={`复制导入配置「${activeProfile.name}」的 URL`}
          >
            <LinkIcon className="h-3.5 w-3.5" />
          </button>
          <ViewportTooltip visible={profileImportUrlTooltipVisible} className="whitespace-nowrap">
            复制导入 URL
          </ViewportTooltip>
        </span>
        {!presetConfigOnly && <span className="relative inline-flex">
          <button
            type="button"
            onClick={duplicateActiveProfile}
            onMouseEnter={() => setDuplicateProfileTooltipVisible(true)}
            onMouseLeave={() => setDuplicateProfileTooltipVisible(false)}
            onFocus={() => setDuplicateProfileTooltipVisible(true)}
            onBlur={() => setDuplicateProfileTooltipVisible(false)}
            onTouchStart={() => {
              clearDuplicateProfileTooltipTimer()
              duplicateProfileTooltipTimerRef.current = window.setTimeout(() => {
                setDuplicateProfileTooltipVisible(true)
                duplicateProfileTooltipTimerRef.current = null
              }, 450)
            }}
            onTouchEnd={clearDuplicateProfileTooltipTimer}
            onTouchCancel={clearDuplicateProfileTooltipTimer}
            className="flex h-5 w-5 items-center justify-center rounded-md text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.08] dark:hover:text-gray-200"
            aria-label={`复制一份配置「${activeProfile.name}」`}
          >
            <CopyIcon className="h-3.5 w-3.5" />
          </button>
          <ViewportTooltip visible={duplicateProfileTooltipVisible} className="whitespace-nowrap">
            复制当前配置
          </ViewportTooltip>
        </span>}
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
          className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-transparent bg-black/[0.04] px-3 py-2 text-sm text-gray-700 outline-none transition dark:bg-white/[0.06] dark:text-gray-200 ${profileMenuDisabled ? 'cursor-not-allowed opacity-70' : 'hover:bg-gray-50 dark:hover:bg-white/[0.1]'}`}
          title={activeProfile.name}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate">{activeProfile.name}</span>
            <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:bg-blue-500/10 dark:text-blue-400">
              {getApiProviderLabel(draft, activeProfile.provider)}
            </span>
          </span>
          <ChevronDownIcon className={`w-3.5 h-3.5 flex-shrink-0 text-gray-400 dark:text-gray-500 transition-transform duration-200 ${showProfileMenu ? 'rotate-180' : ''}`} />
        </button>

        {showProfileMenu && !profileMenuDisabled && (
          <div className={`absolute right-0 top-full z-50 mt-1.5 w-full animate-dropdown-down ${DROPDOWN_PANEL_CLASS}`} style={{ maxHeight: profileMenuMaxHeight }}>
            <div className={DROPDOWN_SCROLL_CLASS}>
              {!presetConfigOnly && <button
                type="button"
                onClick={(e) => {
                  e.preventDefault()
                  addProfile(createDefaultOpenAIProfile({ id: newId('openai'), name: '新配置' }))
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-blue-600 transition-colors hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-500/10"
              >
                <span className="truncate font-semibold">创建新配置</span>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                  <PlusIcon className="h-4 w-4" />
                </span>
              </button>}
              <div>
                {visibleProfiles.map((profile) => {
                  const isDefaultProfile = profile.id === defaultProfileId
                  const isPresetProfile = presetProfileIds.has(profile.id)
                  return (
                    <div
                      key={profile.id}
                      data-profile-id={profile.id}
                      title={profile.name}
                      draggable={!presetConfigOnly}
                      onDragStart={(e) => handleProfileDragStart(e, profile.id)}
                      onDragOver={(e) => handleProfileDragOver(e, profile.id)}
                      onDrop={(e) => handleProfileDrop(e, profile.id)}
                      onDragEnd={handleProfileDragEnd}
                      onTouchStart={(e) => handleProfileTouchStart(e, profile)}
                      onTouchMove={handleProfileTouchMove}
                      onTouchEnd={handleProfileTouchEnd}
                      onTouchCancel={handleProfileDragEnd}
                      onClick={(e) => {
                        // 点击拖拽柄时不切换配置。
                        if ((e.target as HTMLElement).closest('[data-drag-handle]')) return
                        e.preventDefault()
                        switchProfile(profile.id)
                      }}
                      className={`relative group flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs transition-colors ${draggedProfileId === profile.id ? 'opacity-40 bg-gray-100 dark:bg-white/[0.04]' : profile.id === activeProfile.id ? 'bg-black/[0.05] font-medium text-blue-600 dark:bg-white/[0.08] dark:text-blue-400' : 'text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/[0.06]'}`}
                    >
                      {dragOverProfileId === profile.id && dragDropPosition === 'before' && draggedProfileId !== profile.id && (
                        <div className="absolute -top-[1px] left-0 right-0 h-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
                      )}
                      {dragOverProfileId === profile.id && dragDropPosition === 'after' && draggedProfileId !== profile.id && (
                        <div className="absolute -bottom-[1px] left-0 right-0 h-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
                      )}
                      <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
                        {!presetConfigOnly && (
                          <div
                            data-drag-handle
                            className="flex cursor-grab active:cursor-grabbing items-center justify-center text-gray-400 opacity-60 transition-opacity hover:opacity-100 dark:text-gray-500"
                            style={{ touchAction: 'none' }}
                            title="拖拽排序"
                          >
                            <DragHandleIcon className="h-3.5 w-3.5" />
                          </div>
                        )}
                        <span className="min-w-0 truncate">{profile.name}</span>
                        <span className={`rounded px-1.5 py-0.5 text-[10px] shrink-0 ${profile.id === activeProfile.id ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' : 'bg-gray-100 text-gray-500 dark:bg-white/[0.08] dark:text-gray-400'}`}>
                          {getApiProviderLabel(draft, profile.provider)}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            confirmCopyProfileImportUrl(profile)
                          }}
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-gray-400 opacity-60 transition-all hover:bg-gray-100 hover:text-gray-600 hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-gray-200"
                          aria-label={`复制导入配置「${profile.name}」的 URL`}
                          title="复制导入 URL"
                        >
                          <LinkIcon className="h-3.5 w-3.5" />
                        </button>
                        {!presetConfigOnly && (isDefaultProfile || draft.profiles.length > 1) && (
                          <TooltipButton
                            tooltip={isPresetProfile && presetDeletionPrevented ? '预置配置不可删除' : '删除配置'}
                            disabled={isPresetProfile && presetDeletionPrevented}
                            showOnClick={isPresetProfile && presetDeletionPrevented}
                            stopPropagation
                            onClick={(e) => {
                              e.preventDefault()
                              setConfirmDialog({
                                title: '删除配置',
                                message: `确定要删除配置「${profile.name}」吗？`,
                                action: () => deleteProfile(profile.id)
                              })
                            }}
                            wrapperClassName="relative flex h-5 w-5 shrink-0"
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded opacity-60 transition-all ${isPresetProfile && presetDeletionPrevented ? 'cursor-not-allowed text-gray-300 dark:text-gray-600' : 'text-gray-400 hover:bg-red-500/[0.1] hover:text-red-600 hover:opacity-100 dark:hover:bg-red-500/[0.16]'}`}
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
      {profileTouchDragPreview && createPortal(
        <div
          className="fixed pointer-events-none z-[110] flex items-center justify-between gap-2 rounded-xl bg-white/95 px-3 py-2 text-xs text-gray-700 shadow-xl ring-1 ring-black/5 backdrop-blur-xl dark:bg-gray-900/95 dark:text-gray-300 dark:ring-white/10"
          style={{
            left: profileTouchDragPreview.x - profileTouchDragPreview.offsetX,
            top: profileTouchDragPreview.y - profileTouchDragPreview.offsetY,
            width: profileTouchDragPreview.width,
            minHeight: profileTouchDragPreview.height,
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
            <DragHandleIcon className="h-3.5 w-3.5 shrink-0 text-gray-400 dark:text-gray-500" />
            <span className="min-w-0 truncate">{profileTouchDragPreview.label}</span>
            <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500 dark:bg-white/[0.08] dark:text-gray-400">
              {profileTouchDragPreview.providerLabel}
            </span>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
