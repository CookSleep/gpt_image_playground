import { useRef, useEffect, useCallback, useState, useMemo, useLayoutEffect } from 'react'
import { t, translateMessage, useLanguage } from '../lib/i18n'
import { useStore, submitTask, submitAgentMessage, stopAgentResponse } from '../store'
import { getInputImageProfile, isAgentTextModel, resolveImageSpec } from '../domain/image'
import { createSettingsForApiProfile, getActiveApiProfile, getAgentImageApiProfile, getAgentTextApiProfile } from '../store/settingsSchema'
import { getApiProfileModelGroups, getCustomProviderDefinition, normalizeModelList, resolveApiProfileModel, splitModelList } from '../providers/profileConfig'
import { findProviderAdapter } from '../providers/registry'
import { getAgentTextModelUnsupportedReason, getHybridPreferredImageModel, getImageProfileUnsupportedReason } from '../lib/modelSupportHelpers'
import { getInputImageUrls } from '../lib/inputImages'
import { splitBatchPrompts } from '../lib/batchPrompts'
import { suppressGlobalClicks } from '../lib/clickSuppression'
import { isPresetProfileLocked } from '../lib/presetConfig'
import SizePickerModal from './SizePickerModal'
import { ImportIcon, LinkIcon, PlusIcon, SketchIcon } from './icons'
import AddImageUrlsModal from './input/addImageUrlsModal'
import ButtonTooltip from './input/buttonTooltip'
import DragUploadOverlay from './input/dragUploadOverlay'
import InputBatchBars from './input/inputBatchBars'
import InputParamsPanel from './input/inputParamsPanel'
import ModelPicker from './input/ModelPicker'
import PromptMentionEditor, { type PromptMentionEditorHandle } from './input/PromptMentionEditor'
import ReferenceImageStrip from './input/ReferenceImageStrip'
import { useImageUpload } from './input/useImageUpload'

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(window.innerWidth < 640)
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 640)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return isMobile
}

export default function InputBar() {
  useLanguage()
  const prompt = useStore((s) => s.prompt)
  const appMode = useStore((s) => s.appMode)
  const inputImages = useStore((s) => s.inputImages)
  const imageSourceUrls = useStore((s) => s.imageSourceUrls)
  const setSketchBoard = useStore((s) => s.setSketchBoard)
  const params = useStore((s) => s.params)
  const setParams = useStore((s) => s.setParams)
  const setSettings = useStore((s) => s.setSettings)
  const batchProgress = useStore((s) => s.batchProgress)
  const settings = useStore((s) => s.settings)
  const reusedTaskApiProfileId = useStore((s) => s.reusedTaskApiProfileId)
  const reusedTaskApiModel = useStore((s) => s.reusedTaskApiModel)
  const setReusedTaskApiModel = useStore((s) => s.setReusedTaskApiModel)
  const setShowSettings = useStore((s) => s.setShowSettings)
  const agentConversations = useStore((s) => s.agentConversations)
  const activeAgentConversationId = useStore((s) => s.activeAgentConversationId)
  const maskDraft = useStore((s) => s.maskDraft)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const imagesRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<PromptMentionEditorHandle>(null)
  const { isDragging, handleFileUpload } = useImageUpload()
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [promptExpandedTop, setPromptExpandedTop] = useState(0)
  const [submitHover, setSubmitHover] = useState(false)
  const [attachHover, setAttachHover] = useState(false)
  const [mobileCollapsed, setMobileCollapsed] = useState(false)
  const [showSizePicker, setShowSizePicker] = useState(false)
  const [showAllModelProfiles, setShowAllModelProfiles] = useState(true)
  const [showUploadMenu, setShowUploadMenu] = useState(false)
  const [showAddImageUrls, setShowAddImageUrls] = useState(false)
  const handleRef = useRef<HTMLDivElement>(null)
  const dragTouchRef = useRef({ startY: 0, moved: false })
  const suppressHandleClickUntilRef = useRef(0)
  const updateInputBarClearance = useCallback(() => {
    const bar = cardRef.current?.closest<HTMLElement>('[data-input-bar]')
    if (!bar) return

    const rect = bar.getBoundingClientRect()
    const clearance = Math.max(0, window.innerHeight - rect.top)
    document.documentElement.style.setProperty('--input-bar-clearance', `${Math.ceil(clearance)}px`)
  }, [])

  useLayoutEffect(() => {
    const bar = cardRef.current?.closest<HTMLElement>('[data-input-bar]')
    if (!bar) return

    const frame = window.requestAnimationFrame(updateInputBarClearance)
    const observer = new ResizeObserver(updateInputBarClearance)
    observer.observe(bar)

    const visualViewport = window.visualViewport
    window.addEventListener('resize', updateInputBarClearance)
    visualViewport?.addEventListener('resize', updateInputBarClearance)
    visualViewport?.addEventListener('scroll', updateInputBarClearance)

    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', updateInputBarClearance)
      visualViewport?.removeEventListener('resize', updateInputBarClearance)
      visualViewport?.removeEventListener('scroll', updateInputBarClearance)
      document.documentElement.style.removeProperty('--input-bar-clearance')
    }
  }, [updateInputBarClearance])

  useLayoutEffect(() => {
    if (!promptExpanded) return

    const header = document.querySelector<HTMLElement>('header')
    if (!header) return

    const updateTop = () => setPromptExpandedTop(Math.max(0, header.getBoundingClientRect().bottom) + 8)
    const observer = new ResizeObserver(updateTop)
    observer.observe(header)
    updateTop()
    window.addEventListener('resize', updateTop)
    header.addEventListener('transitionend', updateTop)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateTop)
      header.removeEventListener('transitionend', updateTop)
    }
  }, [promptExpanded])
  const isMobile = useIsMobile()

  const settingsActiveProfile = useMemo(() => getActiveApiProfile(settings), [settings])
  const currentActiveProfile = useMemo(() => (
    appMode === 'agent'
      ? getAgentImageApiProfile(settings) ?? settingsActiveProfile
      : settingsActiveProfile
  ), [appMode, settings, settingsActiveProfile])
  const activeProfile = useMemo(() => getInputImageProfile({ settings, appMode, reusedTaskApiProfileId, reusedTaskApiModel }), [settings, appMode, reusedTaskApiProfileId, reusedTaskApiModel])
  const isTemporarilyReusedProfile = activeProfile.id !== currentActiveProfile.id
  // 首页可选择全部配置；Agent 和临时复用其他配置时只列出当前配置
  const canSwitchProfile = appMode === 'gallery' && !isTemporarilyReusedProfile
  const defaultModelGroups = useMemo(() => (
    getApiProfileModelGroups(settings, activeProfile.id, canSwitchProfile)
  ), [settings, activeProfile.id, canSwitchProfile])
  const allModelGroups = useMemo(() => canSwitchProfile
    ? getApiProfileModelGroups(settings, activeProfile.id, canSwitchProfile, { includeHiddenProfiles: true })
    : defaultModelGroups, [settings, activeProfile.id, canSwitchProfile, defaultModelGroups])
  const visibleModelGroups = showAllModelProfiles ? allModelGroups : defaultModelGroups
  const catalogProfiles = useMemo(() => settings.profiles.flatMap((profile) => {
    if (!profile.apiKey || isPresetProfileLocked(profile.id) || !visibleModelGroups.some((group) => group.profileId === profile.id)) return []
    const adapter = findProviderAdapter(settings, profile.provider)
    return adapter?.features.modelList ? [{ profile, customProvider: adapter.customProvider }] : []
  }), [settings, visibleModelGroups])
  const getModelUnsupportedReason = useCallback((profileId: string, model: string) => {
    const profile = settings.profiles.find((item) => item.id === profileId)
    if (!profile) return null
    const customProvider = getCustomProviderDefinition(settings, profile.provider)
    if (appMode === 'agent' && settings.agentApiConfigMode !== 'hybrid') {
      return getAgentTextModelUnsupportedReason(profile, model, settings.agentApiConfigMode, customProvider)
    }
    const candidate = splitModelList(profile.model).includes(model)
      ? profile
      : { ...profile, model: normalizeModelList(`${profile.model}, ${model}`) }
    const resolved = resolveApiProfileModel(candidate, model, customProvider)
    const reason = getImageProfileUnsupportedReason(resolved, { customProvider })
    if (reason) return reason
    if (appMode === 'agent' && settings.agentApiConfigMode === 'hybrid'
      && isAgentTextModel(model) && getHybridPreferredImageModel(profile, customProvider)) {
      return '当前配置已包含图像模型，混合模式将优先使用图像模型'
    }
    return null
  }, [settings, appMode])
  const handleModelPick = useCallback((profileId: string, model: string) => {
    const targetId = canSwitchProfile ? profileId : activeProfile.id
    const profiles = useStore.getState().settings.profiles
    const profile = profiles.find((item) => item.id === targetId)
    if (!profile) return
    const listed = splitModelList(profile.model).includes(model)
    if (!listed && isPresetProfileLocked(profile.id)) return
    const next = listed ? profile : { ...profile, model: normalizeModelList(`${profile.model}, ${model}`) }
    if (!isTemporarilyReusedProfile) {
      setSettings({
        ...(canSwitchProfile && { activeProfileId: targetId }),
        profiles: profiles.map((item) => item.id === targetId ? { ...next, selectedModel: model } : item),
      })
    } else {
      // 临时复用保留配置记住的选择，但仍需保存供应商列表中选到的模型 ID
      if (!listed) setSettings({ profiles: profiles.map((item) => item.id === targetId ? next : item) })
      setReusedTaskApiModel(model)
    }
  }, [activeProfile.id, canSwitchProfile, isTemporarilyReusedProfile, setSettings, setReusedTaskApiModel])
  const activeAgentConversation = appMode === 'agent'
    ? agentConversations.find((conversation) => conversation.id === activeAgentConversationId) ?? null
    : null
  const activeAgentIsRunning = Boolean(activeAgentConversation?.rounds.some((round) => round.status === 'running'))
  const effectiveSettings = useMemo(() => createSettingsForApiProfile(settings, activeProfile), [settings, activeProfile])
  const hasSubmitApiConfig = Boolean(activeProfile.apiKey)
  // 批量进行中暂停画廊和 Agent 的提交，需等待完成或停止后再提交
  const batchRunning = Boolean(batchProgress)
  const hasMask = Boolean(maskDraft)
  const imageSpec = useMemo(() => resolveImageSpec(effectiveSettings, activeProfile, params, {
    inputImageCount: inputImages.length, inputImageUrls: appMode === 'gallery' ? getInputImageUrls(inputImages, imageSourceUrls) : undefined, hasMask, agent: appMode === 'agent', formatPolicy: 'draft',
  }), [effectiveSettings, activeProfile, params, inputImages, imageSourceUrls, hasMask, appMode])
  const unsupportedModelReason = useMemo(() => {
    if (appMode !== 'agent') return null
    const textProfile = getAgentTextApiProfile(settings)
    if (textProfile) {
      // resolveApiProfileModel 会将多模型 Responses 配置中选中的图像模型降级为 images，校验文本能力需保留原配置的 apiMode
      const rawTextProfile = !isAgentTextModel(textProfile.model)
        ? settings.profiles.find((item) => item.id === textProfile.id && item.provider === textProfile.provider)
        : undefined
      const textCustomProvider = getCustomProviderDefinition(settings, textProfile.provider)
      const textReason = getAgentTextModelUnsupportedReason(rawTextProfile ?? textProfile, textProfile.model, settings.agentApiConfigMode, textCustomProvider)
      if (textReason) return textReason
    }
    const imageProfile = getAgentImageApiProfile(settings)
    if (imageProfile) {
      const imageCustomProvider = getCustomProviderDefinition(settings, imageProfile.provider)
      const imageReason = getImageProfileUnsupportedReason(imageProfile, { customProvider: imageCustomProvider })
      if (imageReason) return imageReason
    }
    return null
  }, [appMode, settings])
  const maskDisabledReason = maskDraft ? imageSpec.output.maskDisabledReason : undefined
  const loadingImages = inputImages.some((img) => !img.dataUrl)
  const inputImageLimit = imageSpec.output.inputImageLimit
  const inputLimitHint = inputImageLimit === 0
    ? t('inputBar.outputDoesNotSupportReferenceImagesRemove', { value: params.output_format.toUpperCase() })
    : t('inputBar.thisModelAcceptsUpToReferenceImages', { count: inputImageLimit })
  const batchEnabled = appMode === 'gallery' && settings.showBatchPrompt && settings.batchPromptEnabled
  // 批量进行中始终在画廊显示入口，以便查看进度和停止
  const showBatch = appMode === 'gallery' && (settings.showBatchPrompt || batchRunning)
  const batchPromptCount = useMemo(() => batchEnabled ? splitBatchPrompts(prompt).length : 0, [batchEnabled, prompt])
  const submitButtonAriaLabel = activeAgentIsRunning
    ? t('inputBar.stopGeneration')
    : hasSubmitApiConfig
    ? maskDraft ? t('inputBar.editWithMask') : batchEnabled ? t('inputBar.generateBatch', { batchPromptCount }) : t('inputBar.generateImage')
    : t('inputBar.configureApiFirst')
  const submitValidationError = unsupportedModelReason ?? imageSpec.error
  const submitDisabledReason = !hasSubmitApiConfig ? t('inputBar.openSettingsInTheUpperRightCorner')
    : submitValidationError != null ? translateMessage(submitValidationError) : (loadingImages ? t('inputBar.loadingReferenceImages')
    : !batchRunning ? ''
    : appMode === 'agent' ? t('inputBar.aGalleryBatchIsRunningWaitFor') : t('inputBar.aBatchIsRunningWaitForIt'))
  const canSubmit = Boolean(prompt.trim() && !activeAgentIsRunning && !submitDisabledReason)
  const submitTooltipText = activeAgentIsRunning ? t('inputBar.stopGeneration') : submitDisabledReason
  const showSubmitTooltip = submitHover && Boolean(submitTooltipText)
  const promptPlaceholder = batchEnabled
    ? t('inputBar.leaveTwoBlankLinesBetweenPromptsEnter')
    : t('inputBar.describeTheImageYouWantToGenerate')
  const submitCurrentMode = useCallback(() => {
    if (appMode === 'agent') {
      void submitAgentMessage()
    } else {
      void submitTask()
    }
  }, [appMode])
  const stopActiveAgentResponse = useCallback(() => {
    stopAgentResponse(activeAgentConversationId)
  }, [activeAgentConversationId])

  const autoSizeReason = imageSpec.controls.size.options?.[0]?.disabledReason
  const uploadImageTooltipText = t('inputBar.addImage')
  useEffect(() => {
    if (Object.keys(imageSpec.draftChanges).length) setParams(imageSpec.draftChanges)
  }, [imageSpec.draftChanges, setParams])
  // 输入栏卡片带 backdrop-blur，fixed 遮罩只能覆盖卡片内部，因此改为监听全局按下来关闭菜单，
  // 并吞掉随后的点击，避免关闭菜单时误触发外部按钮
  useEffect(() => {
    if (!showUploadMenu) return
    const closeMenu = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-add-image-menu]')) return
      suppressGlobalClicks()
      setShowUploadMenu(false)
    }
    window.addEventListener('mousedown', closeMenu, { capture: true })
    window.addEventListener('touchstart', closeMenu, { capture: true })
    return () => {
      window.removeEventListener('mousedown', closeMenu, { capture: true })
      window.removeEventListener('touchstart', closeMenu, { capture: true })
    }
  }, [showUploadMenu])

  // 点击外部时使 input 栏失焦
  useEffect(() => {
    const handleGlobalMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return

      if (document.activeElement instanceof HTMLElement) {
        // 若当前聚焦在输入栏内
        if (document.activeElement.closest('[data-input-bar]')) {
          // 若点击在输入栏外部
          if (!target.closest('[data-input-bar]')) {
            document.activeElement.blur()
          }
        }
      }
    }

    document.addEventListener('mousedown', handleGlobalMouseDown, true)
    return () => {
      document.removeEventListener('mousedown', handleGlobalMouseDown, true)
    }
  }, [])
  // 移动端拖动条手势
  useEffect(() => {
    const el = handleRef.current
    if (!el) return
    const onTouchStart = (e: TouchEvent) => {
      dragTouchRef.current = { startY: e.touches[0].clientY, moved: false }
    }
    const onTouchMove = (e: TouchEvent) => {
      const dy = e.touches[0].clientY - dragTouchRef.current.startY
      if (Math.abs(dy) > 10) dragTouchRef.current.moved = true
      if (dy > 30) setMobileCollapsed(true)
      if (dy < -30) setMobileCollapsed(false)
    }
    const onTouchEnd = () => {
      if (dragTouchRef.current.moved) {
        suppressHandleClickUntilRef.current = Date.now() + 500
      }
    }
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd)
    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
    }
  }, [])
  const addImageButton = (
    <div
      data-add-image-menu
      className="relative flex-shrink-0"
      onMouseEnter={() => setAttachHover(true)}
      onMouseLeave={() => setAttachHover(false)}
    >
      {!isMobile && <ButtonTooltip visible={attachHover && !showUploadMenu} text={uploadImageTooltipText} />}
      <button
        onClick={() => {
          setAttachHover(false)
          setShowUploadMenu(!showUploadMenu)
        }}
        className="p-2.5 rounded-xl transition-all shadow-sm bg-gray-200 dark:bg-white/[0.06] hover:bg-gray-300 dark:hover:bg-white/[0.1] text-fg-muted hover:shadow"
        aria-label={uploadImageTooltipText}
        aria-expanded={showUploadMenu}
      >
        <PlusIcon className={`w-5 h-5 transition-transform duration-200 ${showUploadMenu ? 'rotate-45' : ''}`} />
      </button>

      {showUploadMenu && (
        <div className={`absolute bottom-full ${isMobile ? 'left-0' : 'right-0'} mb-2 min-w-32 w-max bg-popover rounded-xl shadow-lg border border-line overflow-hidden z-50 animate-in fade-in slide-in-from-bottom-2 duration-200`}>
          {isMobile && (
            <button
              className="w-full whitespace-nowrap px-4 py-3 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
              onClick={() => {
                setShowUploadMenu(false)
                cameraInputRef.current?.click()
              }}
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              {t('inputBar.takePhoto')}
            </button>
          )}
          <button
            className="w-full whitespace-nowrap px-4 py-3 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
            onClick={() => {
              setShowUploadMenu(false)
              fileInputRef.current?.click()
            }}
          >
            <ImportIcon className="w-4 h-4 shrink-0" />
            {t('inputBar.uploadImage')}
          </button>
          <button
            className="w-full whitespace-nowrap px-4 py-3 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
            onClick={() => {
              setShowUploadMenu(false)
              setShowAddImageUrls(true)
            }}
          >
            <LinkIcon className="w-4 h-4 shrink-0" />
            {t('common.addLinks')}
          </button>
          <button
            className="w-full whitespace-nowrap px-4 py-3 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
            onClick={() => {
              setShowUploadMenu(false)
              setSketchBoard({ baseImageSrc: null })
            }}
          >
            <SketchIcon className="w-4 h-4 shrink-0" />
            {t('common.sketchBoard')}
          </button>
        </div>
      )}
    </div>
  )
  return (
    <>
      <DragUploadOverlay visible={isDragging} maxImages={inputImageLimit} />

      {showAddImageUrls && <AddImageUrlsModal inputImageLimit={inputImageLimit} onClose={() => setShowAddImageUrls(false)} />}

      {showSizePicker && (
        <SizePickerModal
          currentSize={imageSpec.params.size}
          onSelect={setParams}
          onClose={() => setShowSizePicker(false)}
          autoDisabledReason={autoSizeReason}
          sizePolicy={imageSpec.sizePolicy}
          currentRatio={imageSpec.params.aspect_ratio}
          currentResolution={imageSpec.params.resolution}
          resolveSizeSelection={imageSpec.resolveSizeSelection}
        />
      )}

      <div
        data-input-bar
        className={`fixed bottom-4 sm:bottom-6 left-[calc((100%-var(--page-scrollbar-width))/2)] -translate-x-1/2 z-30 w-[calc(100%-var(--page-scrollbar-width))] max-w-4xl sm:w-max sm:min-w-[min(56rem,calc(100%-var(--page-scrollbar-width)))] sm:max-w-[min(80rem,calc(100%-var(--page-scrollbar-width)))] px-3 sm:px-4 transition-all duration-300${promptExpanded ? ' flex flex-col' : ''}`}
        style={promptExpanded ? { top: `${promptExpandedTop}px`, transitionProperty: 'none' } : undefined}
      >
        {/* 桌面端输入栏宽度只由参数栏内容决定（最宽与任务卡片区域对齐），其余区域用 contain 排除在宽度计算之外 */}
        <div className="sm:[contain:inline-size]">
          <InputBatchBars />
        </div>
        <div ref={cardRef} className={`bg-white/70 dark:bg-gray-900/70 backdrop-blur-2xl border border-white/50 dark:border-white/[0.08] shadow-[0_8px_30px_rgb(0,0,0,0.08)] dark:shadow-[0_8px_30px_rgb(0,0,0,0.3)] rounded-2xl sm:rounded-3xl p-3 sm:p-4 ring-1 ring-edge${promptExpanded ? ' flex min-h-0 flex-1 flex-col' : ''}`}>
          {/* 移动端拖动条 */}
          <div
            ref={handleRef}
            className={promptExpanded ? 'hidden' : 'sm:hidden flex justify-center pt-0.5 pb-2 -mt-1 cursor-pointer touch-none'}
            onClick={() => {
              if (Date.now() < suppressHandleClickUntilRef.current) {
                suppressHandleClickUntilRef.current = 0
                return
              }
              setMobileCollapsed((v) => !v)
            }}
          >
            <div className={`w-10 h-1 rounded-full bg-gray-300 dark:bg-white/[0.06] transition-transform duration-200 ${mobileCollapsed ? 'scale-x-75' : ''}`} />
          </div>

          <ReferenceImageStrip
            imagesRef={imagesRef}
            isMobile={isMobile}
            mobileCollapsed={mobileCollapsed}
            inputImageLimit={inputImageLimit}
            inputLimitHint={inputLimitHint}
            maskDisabledReason={maskDisabledReason}
            onInsertMention={(index) => editorRef.current?.insertImageMention(index)}
          />
          <PromptMentionEditor
            ref={editorRef}
            imagesRef={imagesRef}
            activeAgentConversation={activeAgentConversation}
            isMobile={isMobile}
            mobileCollapsed={mobileCollapsed}
            promptExpanded={promptExpanded}
            onToggleExpanded={() => {
              setPromptExpanded((expanded) => !expanded)
              setMobileCollapsed(false)
            }}
            promptPlaceholder={promptPlaceholder}
            canSubmit={canSubmit}
            onSubmit={submitCurrentMode}
          />

          <div className="mt-3 flex flex-wrap items-center gap-x-2 sm:flex-nowrap sm:gap-3">
            <div className="min-w-0 flex-1 sm:max-w-60 sm:flex-none">
              <ModelPicker
                value={activeProfile.model}
                groups={visibleModelGroups}
                activeProfileId={activeProfile.id}
                canSwitchProfile={canSwitchProfile}
                catalogProfiles={catalogProfiles}
                getUnsupportedReason={getModelUnsupportedReason}
                onChange={handleModelPick}
                showingAllProfiles={showAllModelProfiles}
                onToggleAllProfiles={allModelGroups.length > defaultModelGroups.length
                  ? () => setShowAllModelProfiles((showAll) => !showAll) : undefined}
              />
            </div>
            <div className={isMobile ? `collapse-section order-first basis-full${mobileCollapsed ? ' collapsed' : ''}` : 'contents'}>
              <div className={isMobile ? 'collapse-inner' : 'contents'}>
                <InputParamsPanel
                  spec={imageSpec}
                  activeProfile={activeProfile}
                  autoSizeReason={autoSizeReason}
                  onOpenSizePicker={() => setShowSizePicker(true)}
                  showBatch={showBatch}
                  batchEnabled={batchEnabled}
                  batchPromptCount={batchPromptCount}
                />
                {isMobile && <div className="h-2" />}
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-2 sm:shrink-0">
              {addImageButton}
              <div
                className="relative shrink-0"
                onMouseEnter={() => setSubmitHover(true)}
                onMouseLeave={() => setSubmitHover(false)}
              >
                <ButtonTooltip visible={showSubmitTooltip} text={submitTooltipText} />
                <button
                  onClick={() => activeAgentIsRunning ? stopActiveAgentResponse() : hasSubmitApiConfig ? submitCurrentMode() : setShowSettings(true)}
                  disabled={activeAgentIsRunning ? false : hasSubmitApiConfig ? !canSubmit : false}
                  aria-label={submitButtonAriaLabel}
                  className={`w-full flex items-center justify-center gap-2 px-3 py-2.5 sm:p-2.5 rounded-xl text-sm font-medium transition-all shadow-sm sm:hover:shadow ${
                    activeAgentIsRunning
                      ? 'btn-danger'
                      : !hasSubmitApiConfig
                      ? 'bg-gray-300 dark:bg-white/[0.06] text-white cursor-pointer'
                      : 'btn-primary disabled:bg-gray-300 dark:disabled:bg-white/[0.04] disabled:opacity-50 disabled:cursor-not-allowed'
                  }`}
                >
                  {activeAgentIsRunning ? (
                    <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="currentColor" viewBox="0 0 24 24">
                      <rect x="7" y="7" width="10" height="10" rx="1.5" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                    </svg>
                  )}
                  <span className="sm:hidden">{activeAgentIsRunning ? t('inputBar.stopGeneration') : maskDraft ? t('inputBar.editWithMask') : batchEnabled ? t('inputBar.generateBatch', { batchPromptCount }) : t('inputBar.generateImage')}</span>
                </button>
              </div>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleFileUpload}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={handleFileUpload}
          />
        </div>
      </div>
    </>
  )
}
