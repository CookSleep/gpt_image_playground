// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ViewportTooltip from './ViewportTooltip'

describe('ViewportTooltip', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  function renderTooltip(children: ReactNode) {
    act(() => root.render(
      <div>
        <ViewportTooltip visible>{children}</ViewportTooltip>
      </div>,
    ))
    return document.body.querySelector<HTMLDivElement>('.fixed.pointer-events-none')
  }

  it.each([undefined, null, false, '', '   '])('内容为空时不渲染气泡：%s', (content) => {
    expect(renderTooltip(content)).toBeNull()
  })

  it.each(['提示内容', 0])('有有效内容时渲染气泡：%s', (content) => {
    const tooltip = renderTooltip(content)
    expect(tooltip).not.toBeNull()
    expect(tooltip?.textContent).toBe(String(content))
  })
})
