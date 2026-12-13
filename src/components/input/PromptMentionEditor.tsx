import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref, type RefObject } from 'react'
import { t, useLanguage } from '../../lib/i18n'
import type { AgentConversation } from '../../types'
import { useStore } from '../../store'
import { getAgentInputHistory } from '../../lib/agentConversationState'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import { formatMentionDisplayLabel, formatPromptMentionsForDisplay, getAtImageQuery, getImageMentionLabel, getPromptIndexFromVisibleIndex, getPromptMentionParts, getSelectedTextMentionLabel, imageMentionMatches, insertImageMentionAtVisibleRange, insertTextMentionAtVisibleRange, isCursorInSelectedImageMention, stripImageMentionMarkers } from '../../lib/promptImageMentions'
import { collectAgentRoundOutputImageSlots } from '../../lib/agentImageReferences'
import { getContentEditableCursor, getContentEditablePlainText, getContentEditableSelection, getMentionTagHtml, setContentEditableCursor, setContentEditableSelection, syncMentionTagSelection } from '../../lib/contentEditableMentions'
import { useVisibleTasks } from '../../hooks/usePrivacyMode'
import { CloseIcon, CollapseIcon, ExpandIcon } from '../icons'
import ButtonTooltip from './buttonTooltip'

type AtImageOption =
  | { type: 'input'; key: string; label: string; imageId: string; dataUrl: string; imageIndex: number }
  | { type: 'agent-output'; key: string; label: string; imageId: string; insertText: string }

function agentImageMentionMatches(query: string, label: string, displayLabel: string) {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  return [label, displayLabel].some((value) => {
    const lower = value.toLowerCase()
    return lower.includes(normalized) || lower.replace(/^@/, '').includes(normalized)
  })
}

function AtImageOptionThumb({ option }: { option: AtImageOption }) {
  const [src, setSrc] = useState(option.type === 'input' ? option.dataUrl : getCachedImage(option.imageId) || '')

  useEffect(() => {
    if (option.type === 'input') {
      setSrc(option.dataUrl)
      return
    }

    let cancelled = false
    setSrc(getCachedImage(option.imageId) || '')
    ensureImageCached(option.imageId).then((url) => {
      if (!cancelled && url) setSrc(url)
    })
    return () => {
      cancelled = true
    }
  }, [option])

  return (
    <span className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-line bg-fill">
      {src && <img src={src} className="h-full w-full object-cover" alt="" />}
    </span>
  )
}

export interface PromptMentionEditorHandle {
  insertImageMention: (index: number) => void
}

interface Props {
  ref: Ref<PromptMentionEditorHandle>
  imagesRef: RefObject<HTMLDivElement | null>
  activeAgentConversation: AgentConversation | null
  isMobile: boolean
  mobileCollapsed: boolean
  promptExpanded: boolean
  onToggleExpanded: () => void
  promptPlaceholder: string
  canSubmit: boolean
  onSubmit: () => void
}

export default function PromptMentionEditor({
  ref, imagesRef, activeAgentConversation, isMobile, mobileCollapsed, promptExpanded,
  onToggleExpanded, promptPlaceholder, canSubmit, onSubmit,
}: Props) {
  const language = useLanguage()
  const prompt = useStore((s) => s.prompt)
  const setPrompt = useStore((s) => s.setPrompt)
  const inputImages = useStore((s) => s.inputImages)
  const tasks = useVisibleTasks()
  const agentEditingRoundId = useStore((s) => s.agentEditingRoundId)
  const enterSubmit = useStore((s) => s.settings.enterSubmit)
  const textareaRef = useRef<HTMLDivElement>(null)
  const prevHeightRef = useRef(42)
  const [isSingleLine, setIsSingleLine] = useState(true)
  const [promptCanExpand, setPromptCanExpand] = useState(false)
  const [clearPromptHover, setClearPromptHover] = useState(false)
  const [expandPromptHover, setExpandPromptHover] = useState(false)
  const [atImageMenuIndex, setAtImageMenuIndex] = useState(0)
  const [atImageMenuDismissed, setAtImageMenuDismissed] = useState(false)
  const isUserInputRef = useRef(false)
  const isComposingRef = useRef(false)
  const [cursorPos, setCursorPos] = useState(0)
  const [menuLeft, setMenuLeft] = useState(0)
  const showPromptExpand = promptExpanded || promptCanExpand

  const syncPromptFromContentEditable = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    isUserInputRef.current = true
    const range = getContentEditableSelection(el)
    setCursorPos(range.start)
    syncMentionTagSelection(el)
    setPrompt(getContentEditablePlainText(el))
  }, [setPrompt])
  const visiblePrompt = stripImageMentionMarkers(prompt)
  const agentOutputImageOptions = useMemo<Extract<AtImageOption, { type: 'agent-output' }>[]>(() => {
    if (!activeAgentConversation) return []
    return getAgentInputHistory(activeAgentConversation, agentEditingRoundId).flatMap((round) =>
      collectAgentRoundOutputImageSlots(round, tasks).flatMap((imageId, imageIndex) => {
        if (!imageId) return []
        const insertText = `@第${round.index}轮图${imageIndex + 1}`
        return {
          type: 'agent-output' as const,
          key: `agent-output:${round.id}:${imageIndex}:${imageId}`,
          label: formatMentionDisplayLabel(insertText, language),
          imageId,
          insertText,
        }
      }),
    )
  }, [activeAgentConversation, agentEditingRoundId, language, tasks])
  const atImageSourceCount = inputImages.length + agentOutputImageOptions.length
  const atImageQuery = isCursorInSelectedImageMention(prompt, cursorPos)
    ? null
    : getAtImageQuery(visiblePrompt, cursorPos, { length: atImageSourceCount })
  const atImageOptions = atImageQuery
    ? [
        ...inputImages
          .map((img, index) => ({
            type: 'input',
            key: `input:${img.id}:${index}`,
            label: formatMentionDisplayLabel(getImageMentionLabel(index), language),
            imageId: img.id,
            dataUrl: img.dataUrl,
            imageIndex: index,
          } satisfies AtImageOption))
          .filter((option) => imageMentionMatches(atImageQuery.query, option.imageIndex)),
        ...agentOutputImageOptions.filter((option) => agentImageMentionMatches(atImageQuery.query, option.insertText, option.label)),
      ]
    : []
  const showAtImageMenu = !atImageMenuDismissed && atImageOptions.length > 0

  const selectAtImageOption = useCallback((option: AtImageOption) => {
    const el = textareaRef.current
    const cursor = el ? getContentEditableCursor(el) : prompt.length
    const query = getAtImageQuery(stripImageMentionMarkers(prompt), cursor, { length: atImageSourceCount })
    setAtImageMenuDismissed(true)
    setAtImageMenuIndex(0)
    if (!query) return

    const mentionText = option.type === 'input' ? getImageMentionLabel(option.imageIndex) : option.insertText
    const nextCursor = query.start + mentionText.length
    if (el) {
      el.focus()
      setContentEditableSelection(el, query.start, cursor)
      if (document.execCommand('insertHTML', false, getMentionTagHtml(formatMentionDisplayLabel(mentionText, language), getSelectedTextMentionLabel(mentionText)))) {
        setContentEditableCursor(el, nextCursor)
        syncPromptFromContentEditable()
        return
      }
    }

    const next = option.type === 'input'
      ? insertImageMentionAtVisibleRange(prompt, query.start, cursor, option.imageIndex)
      : insertTextMentionAtVisibleRange(prompt, query.start, cursor, option.insertText)
    isUserInputRef.current = false
    setPrompt(next.prompt)
    window.setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus()
        setContentEditableCursor(textareaRef.current, next.cursor)
      }
    }, 0)
  }, [atImageSourceCount, language, prompt, setPrompt, syncPromptFromContentEditable])

  const insertPromptTextAtSelection = useCallback((text: string) => {
    const el = textareaRef.current
    // 换行文本改用 state 渲染以避免 execCommand 插入 <br>/<div> 导致高度和换行异常
    if (el && !text.includes('\n')) {
      el.focus()
      if (document.execCommand('insertText', false, text)) {
        syncPromptFromContentEditable()
        return
      }
    }

    const selection = el ? getContentEditableSelection(el) : { start: prompt.length, end: prompt.length }
    const promptStart = getPromptIndexFromVisibleIndex(prompt, selection.start)
    const promptEnd = getPromptIndexFromVisibleIndex(prompt, selection.end)
    const nextPrompt = `${prompt.slice(0, promptStart)}${text}${prompt.slice(promptEnd)}`
    const nextCursor = selection.start + text.length
    isUserInputRef.current = false
    setPrompt(nextPrompt)
    window.setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus()
        setContentEditableCursor(textareaRef.current, nextCursor)
      }
    }, 0)
  }, [prompt, setPrompt, syncPromptFromContentEditable])

  const handleClearPrompt = useCallback(() => {
    isUserInputRef.current = false
    setPrompt('')
    if (textareaRef.current) {
      textareaRef.current.innerHTML = ''
      textareaRef.current.focus()
    }
  }, [setPrompt])

  useImperativeHandle(ref, () => ({
    insertImageMention(idx) {
      const el = textareaRef.current
      // 按输入框最后的选区插入，选中了其他内容（包括胶囊）时直接覆盖
      const visibleLength = stripImageMentionMarkers(prompt).length
      const recorded = useStore.getState().promptSelection
      const selection = recorded?.prompt === prompt ? recorded : { start: visibleLength, end: visibleLength }
      if (el) {
        el.focus()
        setContentEditableSelection(el, selection.start, selection.end)
        const mentionText = getImageMentionLabel(idx)
        if (document.execCommand('insertHTML', false, getMentionTagHtml(formatMentionDisplayLabel(mentionText, language), getSelectedTextMentionLabel(mentionText)))) {
          syncPromptFromContentEditable()
          return
        }
      }
      const next = insertImageMentionAtVisibleRange(prompt, selection.start, selection.end, idx)
      isUserInputRef.current = false
      setPrompt(next.prompt)
      window.setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus()
          setContentEditableCursor(textareaRef.current, next.cursor)
        }
      }, 0)
    },
  }), [language, prompt, setPrompt, syncPromptFromContentEditable])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // 兼容某些输入法：用 Enter 确认候选字时会额外派发 Enter keydown，
    // 组字期间忽略该事件，避免重复插入或误触发提交/换行。
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || isComposingRef.current || e.nativeEvent.keyCode === 229)) {
      return
    }

    if (showAtImageMenu) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setAtImageMenuIndex((idx) => (idx + 1) % atImageOptions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setAtImageMenuIndex((idx) => (idx - 1 + atImageOptions.length) % atImageOptions.length)
        return
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault()
        selectAtImageOption(atImageOptions[atImageMenuIndex] ?? atImageOptions[0])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setAtImageMenuIndex(0)
        textareaRef.current?.blur()
        return
      }
    }

    // 阻止 contentEditable 默认换行
    if (e.key === 'Enter') {
      e.preventDefault()

      const isModifier = e.ctrlKey || e.metaKey

      if (enterSubmit) {
        if (e.shiftKey) {
          insertPromptTextAtSelection('\n')
        } else if (!isModifier) {
          if (canSubmit) onSubmit()
        }
      } else {
        if (isModifier) {
          if (canSubmit) onSubmit()
        } else {
          insertPromptTextAtSelection('\n')
        }
      }
      return
    }
  }

  const handlePromptPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text) return

    e.preventDefault()
    insertPromptTextAtSelection(text.replace(/\r\n?/g, '\n'))
  }

  const handlePromptCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const el = textareaRef.current
    if (!el) return

    const selection = getContentEditableSelection(el)
    if (selection.start === selection.end) return

    const promptStart = getPromptIndexFromVisibleIndex(prompt, selection.start)
    const promptEnd = getPromptIndexFromVisibleIndex(prompt, selection.end)
    const text = formatPromptMentionsForDisplay(prompt.slice(promptStart, promptEnd), language)
    const copyText = /^\s*(?:@图\d+|@Image \d+)\s*$/.test(text) ? text.trim() : text

    e.preventDefault()
    e.clipboardData.setData('text/plain', copyText)
  }
  const adjustTextareaHeight = useCallback(() => {
    const el = textareaRef.current
    if (!el) return

    // 计算图片区域等固定高度
    const imagesHeight = imagesRef.current?.offsetHeight ?? 0
    const fixedOverhead = imagesHeight + 140

    // 展开时填满卡片的剩余空间，普通状态最多占页面的 40%。
    const normalMaxH = Math.max(window.innerHeight * 0.4 - fixedOverhead, 80)
    const maxH = promptExpanded
      ? Math.max(el.parentElement?.clientHeight ?? 0, 80)
      : normalMaxH

    // 1. 清零高度以获取真实文本高度
    el.style.transition = 'none'
    el.style.height = '0'
    el.style.overflowY = 'hidden'
    const scrollH = el.scrollHeight

    const placeholderEl = el.parentElement?.querySelector('.prompt-placeholder')
    const placeholderH = placeholderEl ? placeholderEl.scrollHeight : 0
    const minH = Math.max(42, placeholderH)

    const desired = Math.max(scrollH, minH)
    const targetH = desired > maxH ? maxH : desired

    // 判断是否为单行
    setIsSingleLine(desired <= minH)
    setPromptCanExpand(desired > normalMaxH)

    // 2. 回设旧高度并重绘以准备触发动画
    el.style.height = prevHeightRef.current + 'px'
    void el.offsetHeight

    // 3. 恢复平滑过渡并设置新目标高度
    el.style.transition = 'height 150ms ease, border-color 200ms, box-shadow 200ms'
    el.style.height = targetH + 'px'
    el.style.overflowY = desired > maxH ? 'auto' : 'hidden'

    prevHeightRef.current = targetH
  }, [imagesRef, promptExpanded])

  // 同步 prompt 至 contentEditable
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    // 输入时不重复渲染以防光标跳动
    if (isUserInputRef.current) {
      isUserInputRef.current = false
      return
    }
    const parts = getPromptMentionParts(prompt, inputImages)
    const html = prompt
      ? parts.map((part) =>
          part.type === 'mention'
            ? getMentionTagHtml(formatMentionDisplayLabel(part.text, language), part.mentionText ?? getSelectedTextMentionLabel(part.text))
            : part.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        ).join('')
      : ''
    if (el.innerHTML !== html) {
      el.innerHTML = html
    }
  }, [prompt, inputImages, language])

  // 补 <br> 哨兵避免 pre-wrap 吃掉行尾 \n，同时不影响纯文本读取。
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    const last = el.lastChild
    const hasSentinel = last instanceof HTMLBRElement && last.dataset.sentinelBr === 'true'
    const needSentinel = prompt.endsWith('\n')
    if (needSentinel && !hasSentinel) {
      const br = document.createElement('br')
      br.dataset.sentinelBr = 'true'
      el.appendChild(br)
    } else if (!needSentinel && hasSentinel) {
      last.remove()
    }
  }, [prompt, inputImages, language])

  useEffect(() => {
    adjustTextareaHeight()
  }, [prompt, inputImages, language, promptPlaceholder, adjustTextareaHeight, isMobile, mobileCollapsed, promptExpanded])

  // 监听 selectionchange 更新光标位置（onSelect 在 contentEditable 下不可靠）
  useEffect(() => {
    const handleSelectionChange = () => {
      const el = textareaRef.current
      if (!el) return
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0) return

      const domRange = sel.getRangeAt(0)
      try {
        if (!domRange.intersectsNode(el)) {
          syncMentionTagSelection(el)
          return
        }
      } catch {
        return
      }

      const range = getContentEditableSelection(el)
      setCursorPos(range.start)
      // 记到 store 中，画板等弹窗关闭后可把评论胶囊插回这里，并覆盖选中的内容；
      // 只记录完全落在输入框内的选区，整页全选或拖选越界时不能当成要覆盖的范围
      if (el.contains(domRange.startContainer) && el.contains(domRange.endContainer)) {
        useStore.getState().setPromptSelection(range)
      }
      syncMentionTagSelection(el)

      const rangeRect = domRange.getBoundingClientRect()
      const elRect = el.getBoundingClientRect()
      if (rangeRect.width === 0 && rangeRect.height === 0) return
      setMenuLeft(rangeRect.left - elRect.left)
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [])
  const hasImages = inputImages.length > 0
  useEffect(() => {
    const observer = new ResizeObserver(adjustTextareaHeight)
    if (imagesRef.current) observer.observe(imagesRef.current)
    window.addEventListener('resize', adjustTextareaHeight)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', adjustTextareaHeight)
    }
  }, [adjustTextareaHeight, imagesRef, hasImages, isMobile])

  return (
    <div className={`relative grid sm:[contain:inline-size]${promptExpanded ? ' min-h-0 flex-1' : ''}`}>
      {showAtImageMenu && (
        <div style={{ left: `${menuLeft}px` }} className="popover-panel absolute bottom-full z-50 mb-2 w-64 overflow-hidden rounded-2xl p-1.5">
          <div className="px-2 pb-1 pt-0.5 text-[11px] text-fg-faint">{t('promptMentionEditor.chooseAnImageReference')}</div>
          <div className="max-h-56 overflow-y-auto custom-scrollbar">
            {atImageOptions.map((option, optionIndex) => (
              <button
                key={option.key}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  selectAtImageOption(option)
                }}
                onMouseEnter={() => setAtImageMenuIndex(optionIndex)}
                className={`flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs transition-colors ${
                  optionIndex === atImageMenuIndex
                    ? 'bg-tint-blue text-tone-blue'
                    : 'text-fg-body hover:bg-fill'
                  }`}
              >
                <AtImageOptionThumb option={option} />
                <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                {option.type === 'agent-output' && <span className="shrink-0 rounded bg-fill px-1.5 py-0.5 text-[10px] text-fg-muted">{t('promptMentionEditor.history')}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      <div
        ref={textareaRef}
        contentEditable
        suppressContentEditableWarning
        onInput={(e) => {
          isUserInputRef.current = true
          const el = e.currentTarget
          const range = getContentEditableSelection(el)
          setCursorPos(range.start)
          syncMentionTagSelection(el)
          const text = getContentEditablePlainText(el)
          setPrompt(text)
          setAtImageMenuIndex(0)
          setAtImageMenuDismissed(false)
        }}
        onSelect={(e) => {
          const el = e.currentTarget
          const range = getContentEditableSelection(el)
          setCursorPos(range.start)
          syncMentionTagSelection(el)
          setAtImageMenuIndex(0)
          setAtImageMenuDismissed(false)
        }}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          isComposingRef.current = true
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false
        }}
        onPaste={handlePromptPaste}
        onCopy={handlePromptCopy}
        onClick={(e) => {
          const el = textareaRef.current
          if (!el) return
          const target = e.target as HTMLElement
          if (target.classList.contains('mention-tag')) {
            const sel = window.getSelection()
            if (sel) {
              const range = document.createRange()
              range.selectNode(target)
              sel.removeAllRanges()
              sel.addRange(range)
              syncMentionTagSelection(el)
            }
            return
          }

          syncMentionTagSelection(el)
        }}
        aria-label={promptPlaceholder}
        className={`col-start-1 row-start-1 min-h-[42px] w-full overflow-hidden ios-rounded-scroll-fix whitespace-pre-wrap break-words rounded-2xl border border-line bg-white/50 pl-4 pr-10 py-3 text-sm leading-relaxed shadow-sm outline-none transition-[border-color,box-shadow] duration-200 focus:ring-1 focus:ring-blue-300/40 dark:bg-white/[0.03] text-fg dark:focus:ring-blue-500/30${promptExpanded ? ' !h-full !overflow-y-auto' : ''}`}
      />
      {prompt.length === 0 && (
        <div className={`prompt-placeholder col-start-1 row-start-1 pointer-events-none pl-4 pr-10 py-3 text-sm leading-relaxed text-fg-faint${
          isMobile && mobileCollapsed ? ' truncate' : ''
        }`}>
          {promptPlaceholder}
        </div>
      )}
      {prompt.length > 0 && (
        <div
          className={`absolute z-10 ${
            isSingleLine ? 'right-3 top-1/2 -translate-y-1/2' : 'right-3 top-3'
          }`}
          onMouseEnter={() => setClearPromptHover(true)}
          onMouseLeave={() => setClearPromptHover(false)}
        >
          <ButtonTooltip visible={clearPromptHover} text={t('promptMentionEditor.clearText')} />
          <button
            type="button"
            onClick={() => {
              setClearPromptHover(false)
              handleClearPrompt()
            }}
            className="modal-close flex items-center justify-center transition-all duration-200 focus:outline-none"
            aria-label={t('promptMentionEditor.clearText')}
          >
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {showPromptExpand && (
        <div
          className="absolute bottom-2.5 right-2.5 z-10"
          onMouseEnter={() => setExpandPromptHover(true)}
          onMouseLeave={() => setExpandPromptHover(false)}
        >
          <ButtonTooltip visible={expandPromptHover} text={promptExpanded ? t('promptMentionEditor.restoreInputSize') : t('common.expandInput')} />
          <button
            type="button"
            onClick={() => {
              setExpandPromptHover(false)
              onToggleExpanded()
            }}
            className="flex items-center justify-center rounded-md p-1 text-fg-faint transition-colors hover:bg-fill hover:text-fg-secondary focus:outline-none"
            aria-label={promptExpanded ? t('promptMentionEditor.restoreInputSize') : t('common.expandInput')}
            aria-pressed={promptExpanded}
          >
            {promptExpanded ? <CollapseIcon className="h-4 w-4" /> : <ExpandIcon className="h-4 w-4" />}
          </button>
        </div>
      )}
    </div>
  )
}
