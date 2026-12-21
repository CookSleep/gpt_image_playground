// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import { submitTask, useStore } from '../store'
import { dismissAllTooltips } from '../lib/tooltipDismiss'
import { createDefaultFalProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { getImageModelFields } from '../domain/image'
import InputBar from './InputBar'
import Lightbox from './Lightbox'
import ConfirmDialog from './ConfirmDialog'
import { cacheImage } from '../lib/imageCache'
import { createMaskPreviewDataUrl } from '../lib/canvasImage'

vi.mock('../lib/canvasImage', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/canvasImage')>(),
  createMaskPreviewDataUrl: vi.fn(async () => 'data:image/png;base64,aW1hZ2U='),
}))

vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>()
  return {
    ...actual,
    submitTask: vi.fn(),
    addImageFromFile: async (file: File) => {
      actual.useStore.getState().addInputImage({ id: file.name, dataUrl: 'data:image/png;base64,aW1hZ2U=' })
    },
  }
})

describe('参考图超限提示', () => {
  let root: Root
  let container: HTMLDivElement
  const getTip = () => document.body.querySelector('.fixed.pointer-events-none')
  const images = Array.from({ length: 4 }, (_, idx) => ({ id: `input-${idx}`, dataUrl: `data:image/png;base64,${idx}` }))
  const profile = createDefaultFalProfile({ id: 'fal', model: 'xai/grok-imagine-image' })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(submitTask).mockClear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('innerWidth', 400)
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      showSettings: false, appMode: 'gallery', inputImages: images, maskDraft: null, prompt: '',
      params: { ...DEFAULT_PARAMS },
      reusedTaskApiProfileId: null, reusedTaskApiModel: null, tasks: [],
      lightboxImageId: null, confirmDialog: null, maskEditorImageId: null, sketchBoard: null,
      lightboxContext: { type: 'input' },
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<InputBar />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('首页模型列表随显示全部配置开关展示或隐藏未勾选的配置', () => {
    act(() => useStore.getState().setSettings({
      profiles: [profile, { ...profile, id: 'example', name: 'Example', model: 'example-model' }],
    }))
    const picker = container.querySelector('[data-model-picker]')!
    act(() => picker.querySelector('button')!.click())
    expect(picker.textContent).not.toContain('example-model')

    act(() => useStore.getState().setSettings({ showAllProfilesInModelList: true }))
    expect(picker.textContent).toContain('example-model')
    act(() => useStore.getState().setSettings({ showAllProfilesInModelList: false }))
    expect(picker.textContent).not.toContain('example-model')
  })

  it('按单项声明在 Grok 面板显示水印和图片搜索', ({ onTestFinished }) => {
    const fields = getImageModelFields('grok')
    onTestFinished(() => {
      delete fields.watermark
      delete fields.image_search
    })
    fields.watermark = true
    fields.image_search = true
    act(() => useStore.getState().setSettings({ profiles: [{ ...profile, model: 'xai/grok-imagine-image/v2.0' }] }))
    expect(container.textContent).toContain('水印')
    const more = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    act(() => more.click())
    expect(container.textContent).toContain('Image Search')
    expect(container.textContent).not.toContain('Google Search')
    expect(container.textContent).not.toContain('思考等级')
  })

  it('超限图保留并置灰，悬浮显示原因，切换到更高上限恢复', () => {
    const thumb = container.querySelector<HTMLElement>('[data-input-image-index="3"]')!
    expect(container.querySelectorAll('[data-input-image-index]')).toHaveLength(4)
    expect(thumb.querySelector('.grayscale')).not.toBeNull()
    act(() => { thumb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('3 张参考图上限')
    act(() => useStore.getState().setSettings({ profiles: [{ ...profile, model: 'xai/grok-imagine-image/v2.0' }] }))
    expect(container.querySelectorAll('.grayscale')).toHaveLength(0)
    expect(useStore.getState().inputImages).toEqual(images)
  })

  it.each([true, false])('按已选 GIF 置灰超限参考图，保留草稿，编辑接口支持 GIF：%s', (editGif) => {
    const submit = { path: 'example', body: { format: '$params.output_format', n: '$params.n', images: '$inputImages.dataUrls' }, disabledParameterValues: { output_format: ['jpeg', 'webp', 'svg'] } }
    const editSubmit = editGif ? submit : { path: 'edit', body: { ...submit.body, format: 'png' }, disabledParameterValues: { output_format: ['jpeg', 'webp', 'gif', 'svg'] } }
    act(() => useStore.setState({
      settings: normalizeSettings({
        profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example', baseUrl: 'https://example.com' }],
        activeProfileId: 'example', customProviders: [{ id: 'custom-example', name: 'Example', submit, editSubmit,
          capabilityRules: [
            { when: { output_format: ['png', 'jpeg', 'webp', 'svg'] }, params: { input_image_count: { max: 3 }, n: { max: 1 } } },
            { when: { output_format: 'gif' }, params: { input_image_count: { max: 1 }, n: { max: 4 } } },
          ],
        }],
      }),
      prompt: '测试', inputImages: [], params: { ...DEFAULT_PARAMS, output_format: 'gif', n: 4 },
    }))
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(button.getAttribute('aria-disabled')).toBe('false')
    act(() => useStore.getState().setInputImages(images.slice(0, 3)))
    const thumbs = Array.from(container.querySelectorAll<HTMLElement>('[data-input-image-index]'))
    expect(thumbs.map((el) => Boolean(el.querySelector('.grayscale')))).toEqual([!editGif, true, true])
    act(() => { thumbs[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain(editGif ? '1 张参考图上限' : 'GIF 输出不支持参考图')
    expect(useStore.getState().params).toMatchObject({ output_format: 'gif', n: 4 })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    act(() => useStore.getState().setInputImages(images.slice(0, editGif ? 1 : 0)))
    expect(useStore.getState().params).toMatchObject({ output_format: 'gif', n: 4 })
    expect(button.getAttribute('aria-disabled')).toBe('false')
    act(() => useStore.getState().setInputImages(images.slice(0, 3)))
    const more = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    act(() => more.click())
    const formatRow = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === '格式')!.parentElement!
    act(() => formatRow.querySelector<HTMLElement>('.cursor-pointer')!.click())
    const png = Array.from(formatRow.querySelectorAll('span')).find((el) => el.textContent === 'PNG')!
    act(() => png.click())
    expect(useStore.getState().params).toMatchObject({ output_format: 'png', n: 1 })
    expect(button.getAttribute('aria-disabled')).toBe('false')
    expect(container.querySelectorAll('.grayscale')).toHaveLength(0)
  })

  it('自定义模型切换后更新数量上限，越界时提示并在失焦恢复已保存值', () => {
    const submit = { path: 'generate' }
    act(() => useStore.setState({
      settings: normalizeSettings({
        activeProfileId: 'limit',
        profiles: [{ id: 'limit', provider: 'custom-limit', model: 'single' }],
        customProviders: [{ id: 'custom-limit', name: '测试', submit, capabilityRules: [{ params: { n: { max: 4 } } }], modelOverrides: [
          { models: ['single'], submit, capabilityRules: [{ params: { n: { max: 1 } } }] },
        ] }],
      }),
      params: { ...DEFAULT_PARAMS, n: 4 },
    }))
    const label = Array.from(container.querySelectorAll('label')).find((el) => el.textContent?.includes('数量'))!
    const input = label.querySelector('input')!
    expect(input.max).toBe('1')
    expect(input.value).toBe('1')
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(getTip()?.textContent).toContain('最大请求数量为 1')
    act(() => input.blur())
    expect(input.value).toBe('1')
    expect(useStore.getState().params.n).toBe(1)
    act(() => useStore.getState().setSettings({ profiles: [{ ...useStore.getState().settings.profiles[0], model: 'multiple' }] }))
    expect(input.max).toBe('4')
    act(() => useStore.getState().setParams({ n: 2 }))
    for (const [invalid, hint] of [['9', '最大请求数量为 4'], ['0', '最小请求数量为 1'], ['1.5', '此值须为整数']]) {
      act(() => {
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, invalid)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(getTip()?.textContent).toContain(hint)
      act(() => input.blur())
      expect(input.value).toBe('2')
      expect(useStore.getState().params.n).toBe(2)
    }
  })

  it('点击禁用的数量控件后，原因气泡在 2 秒后仍可见', () => {
    act(() => useStore.setState({ appMode: 'agent', inputImages: [] }))
    const label = Array.from(container.querySelectorAll('label')).find((el) => el.textContent?.includes('数量'))!
    act(() => label.click())
    expect(getTip()?.textContent).toContain('数量由模型根据提示词自动决定')
    act(() => vi.advanceTimersByTime(2000))
    expect(getTip()?.textContent).toContain('数量由模型根据提示词自动决定')
  })

  it('切换屏幕宽度时保留数量草稿，触顶时提示并拦截加号和上箭头', () => {
    const input = container.querySelector<HTMLInputElement>('label input[type="number"]')!
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, input.max)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      vi.stubGlobal('innerWidth', 1024)
      window.dispatchEvent(new Event('resize'))
    })
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe(input.max)
    for (const key of ['+', 'ArrowUp']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      act(() => { input.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(true)
      expect(getTip()?.textContent).toContain(`最大请求数量为 ${input.max}`)
    }
    act(() => vi.advanceTimersByTime(2000))
    expect(getTip()).toBeNull()
    act(() => input.blur())
    expect(useStore.getState().params.n).toBe(Number(input.max))
  })

  it.each([
    ['压缩率', 'output_compression', 'webp', 75],
    ['帧数', 'frame_count', 'gif', 12],
    ['每帧时长（ms）', 'frame_duration_ms', 'gif', 300],
  ] as const)('直接关闭更多面板时保存有效的%s，丢弃越界输入', (label, field, output_format, value) => {
    act(() => useStore.setState({
      settings: normalizeSettings({ profiles: [{ id: 'example', provider: 'openai', model: 'gpt-image-2.6-example' }], activeProfileId: 'example' }),
      inputImages: [], params: { ...DEFAULT_PARAMS, output_format },
    }))
    const more = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    for (const valid of [true, false]) {
      act(() => more.click())
      const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
      act(() => {
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(valid ? value : Number(input.max) + 1))
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
      expect(container.contains(input)).toBe(false)
      expect(useStore.getState().params[field]).toBe(value)
    }
  })

  it('混合 Agent 按参考图显示当前质量，移除参考图后恢复原选质量', () => {
    const submit = { path: 'image', body: { quality: '$params.quality', images: '$inputImages.dataUrls' } }
    act(() => useStore.setState({
      appMode: 'agent', inputImages: [], params: { ...DEFAULT_PARAMS, quality: 'high' },
      settings: normalizeSettings({
        profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example' }],
        activeProfileId: 'example', agentApiConfigMode: 'hybrid', agentImageProfileId: 'example',
        customProviders: [{ id: 'custom-example', name: 'Example', submit,
          capabilityRules: [{ when: { mode: 'edit' }, params: { quality: { allowed: ['low'] } } }],
        }],
      }),
    }))
    expect(container.textContent).toContain('high')
    act(() => useStore.getState().setInputImages(images.slice(0, 1)))
    expect(container.textContent).toContain('low')
    expect(useStore.getState().params.quality).toBe('high')
    act(() => useStore.getState().setInputImages([]))
    expect(container.textContent).toContain('high')
  })

  it('从可选格式切到固定 JPEG 时使用实际格式及数量匹配规则', () => {
    const submit = { path: 'example', body: { format: '$params.output_format', n: '$params.n', quality: '$params.quality' } }
    act(() => useStore.setState({
      settings: normalizeSettings({
        activeProfileId: 'example', profiles: [{ id: 'example', provider: 'custom-example', model: 'example-selectable', apiKey: 'example' }],
        customProviders: [{ id: 'custom-example', name: 'Example', submit, modelOverrides: [{
          models: ['example-fixed'], submit: { ...submit, body: { ...submit.body, format: 'jpeg' } },
          disabledParameterValues: { output_format: ['png', 'webp', 'gif', 'svg'] },
          capabilityRules: [{ params: { n: false, output_format: false } }, { when: { output_format: 'jpeg', n: 1 }, params: { quality: false } }],
        }] }],
      }),
      prompt: 'example', inputImages: [], params: { ...DEFAULT_PARAMS, n: 3, output_format: 'webp', quality: 'high' },
    }))
    expect(useStore.getState().params).toMatchObject({ n: 3, output_format: 'webp', quality: 'high' })
    act(() => useStore.getState().setSettings({ profiles: [{ ...useStore.getState().settings.profiles[0], model: 'example-fixed' }] }))
    expect(useStore.getState().params).toMatchObject({ n: 1, output_format: 'jpeg', quality: 'auto' })
    expect(container.querySelector<HTMLInputElement>('input[type="number"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')?.getAttribute('aria-disabled')).toBe('false')
  })

  function openCompression(codexCli = false) {
    act(() => useStore.setState({
      settings: normalizeSettings({ profiles: [{ id: 'example', provider: 'openai', model: 'gpt-image-2.6-example', codexCli }], activeProfileId: 'example' }),
      appMode: 'agent', inputImages: [], params: { ...DEFAULT_PARAMS, output_format: 'webp', output_compression: 65 },
    }))
    const more = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    act(() => more.click())
    return container.querySelector<HTMLInputElement>('[aria-label="压缩率"]')!
  }

  it('长按合法的压缩率输入框不拦截点击或弹出气泡，输入越界值时立即提示', () => {
    const input = openCompression()
    expect(input.disabled).toBe(false)
    expect(input.value).toBe('65')
    act(() => { input.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => vi.advanceTimersByTime(550))
    expect(getTip()).toBeNull()
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => {
      input.dispatchEvent(new Event('touchend', { bubbles: true }))
      input.dispatchEvent(click)
    })
    expect(click.defaultPrevented).toBe(false)
    expect(getTip()).toBeNull()
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '101')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(getTip()?.textContent).toContain('压缩率须为')
  })

  it('点击禁用的压缩率行获焦后，鼠标移出立即收起气泡，悬停审核行只显示审核提示', () => {
    const row = openCompression(true).parentElement!
    act(() => {
      row.focus()
      row.click()
    })
    expect(document.activeElement).toBe(row)
    expect(getTip()?.textContent).toContain('Codex CLI 不支持压缩率参数')
    const moderation = row.nextElementSibling!
    act(() => { row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: container })) })
    expect(getTip()).toBeNull()
    act(() => { moderation.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('Codex CLI 不支持审核参数')
  })

  it('WebP 可同时设置背景和压缩率，必填压缩率清空后恢复原值', () => {
    act(() => useStore.setState({
      settings: normalizeSettings({
        profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example' }], activeProfileId: 'example',
        customProviders: [{
          id: 'custom-example', name: 'Example',
          submit: { path: 'image', body: { format: '$params.output_format', compression: '$params.output_compression', background: '$params.background' } },
          capabilityRules: [{ when: { output_format: 'webp' }, params: { output_compression: { required: true } } }],
        }],
      }),
      inputImages: [], params: { ...DEFAULT_PARAMS, output_format: 'webp', output_compression: 65 },
    }))
    const more = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    act(() => more.click())
    const input = container.querySelector<HTMLInputElement>('[aria-label="压缩率"]')!
    expect(input.value).toBe('65')
    for (const [draft, reason] of [['101', '压缩率须为'], ['65.5', '此值须为整数'], ['', '当前接口需要参数 output_compression']]) {
      act(() => {
        input.focus()
        input.click()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, draft)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(getTip()?.textContent).toContain(reason)
      act(() => input.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: container })))
      expect(getTip()?.textContent).toContain(reason)
      act(() => input.blur())
      expect(input.value).toBe('65')
      expect(getTip()).toBeNull()
      expect(useStore.getState().params.output_compression).toBe(65)
    }
  })

  it('尺寸弹窗按所选比例及档位应用限制，保留 Seedream 的比例参数', () => {
    act(() => useStore.setState({
      settings: normalizeSettings({
        profiles: [{ id: 'example', provider: 'custom-example', model: 'seedream-5-5', apiKey: 'example', baseUrl: 'https://example.com' }],
        activeProfileId: 'example',
        customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'example', body: { size: '$params.size' } },
          capabilityRules: [{ when: { resolution: '2K' }, params: { aspect_ratio: { allowed: ['auto', '1:1'] } } }],
        }],
      }),
      inputImages: [], params: { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '2K' },
    }))
    const button = (label: string) => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label)!
    const isDisabled = (label: string) => button(label).getAttribute('aria-disabled') === 'true'
    act(() => button('尺寸2K').click())
    act(() => button('按比例').click())
    expect(isDisabled('16:9')).toBe(true)
    act(() => button('1K').click())
    expect(isDisabled('16:9')).toBe(false)
    act(() => button('16:9').click())
    expect(isDisabled('2K')).toBe(false)
    act(() => button('2K').click())
    expect(isDisabled('16:9')).toBe(true)
    act(() => button('确定').click())
    expect(useStore.getState().params).toMatchObject({ aspect_ratio: '1:1', resolution: '2K' })
  })

  it('Seedream 按比例可选 4K，切回自动比例时提示限制并使用 2K', () => {
    act(() => useStore.setState({
      settings: normalizeSettings({ activeProfileId: 'example',
        profiles: [{ id: 'example', provider: 'bytedance', model: 'seedream-5.5', apiKey: 'example' }],
      }),
      inputImages: [], params: { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '1K' },
    }))
    const button = (label: string) => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label)!
    act(() => button('尺寸1K').click())
    act(() => button('按比例').click())
    expect(button('4K').closest('.grid-cols-4')).toBeTruthy()
    act(() => button('4K').click())
    act(() => button('16:9').click())
    expect(container.textContent).toContain('3840x2160')
    act(() => button('确定').click())
    expect(useStore.getState().params).toMatchObject({ size: '3840x2160', aspect_ratio: '16:9', resolution: '4K' })
    act(() => button('尺寸3840x2160').click())
    expect(button('自动比例').getAttribute('aria-disabled')).toBe('false')
    act(() => button('自动比例').click())
    expect(button('4K').getAttribute('aria-disabled')).toBe('true')
    expect(button('4K').closest('.grid-cols-4')).toBeTruthy()
    act(() => button('4K').click())
    expect(getTip()?.textContent).toContain('自动比例不支持 4K 分辨率')
    act(() => button('确定').click())
    expect(useStore.getState().params).toMatchObject({ size: '2K', aspect_ratio: 'auto', resolution: '2K' })
  })

  it('Seedream 禁用档位时，尺寸弹窗用模型默认档位预览和应用所选比例', () => {
    act(() => useStore.setState({
      settings: normalizeSettings({ activeProfileId: 'example',
        profiles: [{ id: 'example', provider: 'custom-example', model: 'seedream-5-5-example', apiKey: 'example' }],
        customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'image', body: { size: '$params.size' } },
          capabilityRules: [{ params: { resolution: false } }],
        }],
      }),
      inputImages: [], params: { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '1.5K' },
    }))
    const button = (label: string) => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label)!
    act(() => button('尺寸2K').click())
    act(() => button('按比例').click())
    expect(button('1.5K').getAttribute('aria-disabled')).toBe('true')
    act(() => button('16:9').click())
    expect(container.textContent).toContain('2730x1536')
    expect(button('确定').disabled).toBe(false)
    act(() => button('确定').click())
    expect(useStore.getState().params).toMatchObject({ size: '2730x1536', aspect_ratio: '16:9', resolution: undefined })
  })

  it('像素尺寸弹窗禁用无可用尺寸的档位，切换档位时选中可用比例', () => {
    act(() => useStore.setState({
      settings: normalizeSettings({
        profiles: [{ id: 'example', provider: 'custom-example', model: 'example-image', apiKey: 'example', baseUrl: 'https://example.com' }],
        activeProfileId: 'example',
        customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'example', body: { size: '$params.size' } },
          capabilityRules: [{ params: { size: { allowed: ['1024x1024', '2560x1440'] } }, reason: '当前配置只支持两种宽高' }],
        }],
      }),
      params: { ...DEFAULT_PARAMS, size: '1024x1024' }, inputImages: [],
    }))
    const button = (label: string) => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label)!
    const isDisabled = (label: string) => button(label).getAttribute('aria-disabled') === 'true'
    act(() => button('尺寸1024x1024').click())
    expect(isDisabled('4K')).toBe(true)
    expect(isDisabled('16:9')).toBe(true)
    act(() => button('4K').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(getTip()?.textContent).toBe('当前配置只支持两种宽高')
    expect(isDisabled('2K')).toBe(false)
    act(() => button('2K').click())
    expect(isDisabled('1:1')).toBe(true)
    expect(isDisabled('16:9')).toBe(false)
    expect(button('确定').disabled).toBe(false)
    act(() => button('确定').click())
    expect(useStore.getState().params.size).toBe('2560x1440')
  })

  it('长按显示原因并继续按住阅读后，松开时的延迟兼容点击不会打开预览', () => {
    const thumb = container.querySelector<HTMLElement>('[data-input-image-index="3"]')!
    const start = new Event('touchstart', { bubbles: true, cancelable: true })
    Object.defineProperty(start, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
    act(() => { thumb.dispatchEvent(start) })
    act(() => vi.advanceTimersByTime(499))
    expect(getTip()).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(getTip()?.textContent).toContain('3 张参考图上限')
    // 继续按住 600ms 阅读提示再松手，依然拦截兼容点击
    act(() => {
      vi.advanceTimersByTime(600)
      thumb.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
      vi.advanceTimersByTime(50)
      thumb.querySelector('button')!.click()
    })
    expect(useStore.getState().lightboxImageId).toBeNull()
  })

  it('长按普通参考图插入引用并停顿后，松开时的兼容点击不会打开预览', () => {
    const origGetRect = Range.prototype.getBoundingClientRect
    const origExecCommand = document.execCommand
    Range.prototype.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    document.execCommand = () => false
    try {
      const thumb = container.querySelector<HTMLElement>('[data-input-image-index="0"]')!
      const start = new Event('touchstart', { bubbles: true, cancelable: true })
      Object.defineProperty(start, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
      act(() => { thumb.dispatchEvent(start) })
      act(() => {
        vi.advanceTimersByTime(500)
        thumb.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        vi.advanceTimersByTime(600)
        thumb.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
        vi.advanceTimersByTime(50)
        thumb.querySelector('button')!.click()
      })
      expect(useStore.getState().prompt).toContain('@图1')
      expect(useStore.getState().lightboxImageId).toBeNull()
    } finally {
      Range.prototype.getBoundingClientRect = origGetRect
      document.execCommand = origExecCommand
    }
  })

  it('编辑历史消息时，图片引用菜单只列出该消息之前的分支图片', () => {
    const rounds = [1, 2, 3].map((index) => ({
      id: `round-${index}`, index, parentRoundId: index === 1 ? null : `round-${index - 1}`,
      userMessageId: `user-${index}`, prompt: '', inputImageIds: [], outputTaskIds: [`task-${index}`],
      status: 'done' as const, error: null, createdAt: index, finishedAt: index,
    }))
    const tasks = rounds.map((round, index) => ({
      id: round.outputTaskIds[0], prompt: '', params: DEFAULT_PARAMS, inputImageIds: [], maskTargetImageId: null,
      maskImageId: null, outputImages: [images[index].id], status: 'done' as const, error: null, createdAt: 1, finishedAt: 1, elapsed: 0,
    }))
    for (const image of images) cacheImage(image.id, image.dataUrl)
    act(() => useStore.setState({
      appMode: 'agent', activeAgentConversationId: 'c', agentEditingRoundId: null, tasks, inputImages: [],
      agentConversations: [{ id: 'c', title: '会话', createdAt: 1, updatedAt: 3, rounds, messages: [], activeRoundId: 'round-3' }],
    }))
    const editor = container.querySelector<HTMLElement>('[contenteditable]')!
    act(() => {
      editor.textContent = '@'
      window.getSelection()!.collapse(editor.firstChild!, 1)
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.textContent).toContain('@第3轮图1')
    act(() => useStore.setState({ agentEditingRoundId: 'round-2' }))
    expect(container.textContent).toContain('@第1轮图1')
    expect(container.textContent).not.toContain('@第2轮图1')
    expect(container.textContent).not.toContain('@第3轮图1')
    act(() => useStore.setState({ agentEditingRoundId: 'round-1' }))
    expect(container.textContent).not.toContain('选择图片引用')
  })

  it('达到上限后仍能打开添加菜单', () => {
    const add = container.querySelector<HTMLButtonElement>('button[aria-label="添加图片"]')!
    act(() => add.focus())
    expect(getTip()?.textContent).toBe('添加图片')
    act(() => add.click())
    expect(add.getAttribute('aria-expanded')).toBe('true')
    expect(getTip()).toBeNull()
    act(() => { add.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()).toBeNull()
  })

  it('添加参考图后保留已选的 SVG，用户可以改选 PNG', () => {
    act(() => {
      useStore.getState().setSettings({ profiles: [{ ...profile, apiKey: 'example', model: 'openai/gpt-image-2.6/sunburst' }] })
      useStore.setState({ prompt: '测试', inputImages: [], params: { ...DEFAULT_PARAMS, output_format: 'svg' } })
    })
    const button = () => container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(button().getAttribute('aria-disabled')).toBe('false')
    act(() => useStore.setState({ inputImages: images.slice(0, 1) }))
    expect(useStore.getState().params.output_format).toBe('svg')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    act(() => useStore.getState().setParams({ output_format: 'png' }))
    expect(button().getAttribute('aria-disabled')).toBe('false')
  })

  it.each(['gif', 'svg'] as const)('进入 Agent 清理 %s、数量和透明输出，切回画廊不恢复', (output_format) => {
    act(() => {
      useStore.getState().setSettings({ profiles: [{ ...profile, model: 'openai/gpt-image-2.6/sunburst' }] })
      useStore.setState({ inputImages: [], params: { ...DEFAULT_PARAMS, output_format, n: 4, transparent_output: true } })
    })
    expect(useStore.getState().params.output_format).toBe(output_format)
    act(() => useStore.setState({ appMode: 'agent' }))
    expect(useStore.getState().params).toMatchObject({ output_format: 'png', n: 1, transparent_output: false })
    act(() => useStore.setState({ appMode: 'gallery' }))
    expect(useStore.getState().params).toMatchObject({ output_format: 'png', n: 1, transparent_output: false })
  })

  it.each(['ask', 'mask', 'sketch'] as const)('不支持遮罩时直接进入画板，默认行为为 %s', async (referenceImageEditAction) => {
    cacheImage(images[0].id, images[0].dataUrl)
    await act(async () => {
      useStore.setState({ lightboxImageId: images[0].id, lightboxImageList: [images[0].id] })
      useStore.getState().setSettings({ referenceImageEditAction })
      root.render(<><Lightbox /><ConfirmDialog /></>)
    })
    const edit = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '编辑图片')!
    act(() => edit.click())
    expect(useStore.getState().confirmDialog).toBeNull()
    expect(useStore.getState().maskEditorImageId).toBeNull()
    expect(useStore.getState().settings.referenceImageEditAction).toBe(referenceImageEditAction)
    expect(useStore.getState().sketchBoard).toMatchObject({ replaceImageId: images[0].id })
  })

  it('展开和恢复输入框时同步按钮的按下状态', () => {
    const editor = container.querySelector<HTMLElement>('[contenteditable]')!
    Object.defineProperty(editor, 'scrollHeight', { value: 1000 })
    act(() => useStore.setState({ prompt: '测试' }))
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="展开输入框"]')!
    expect(button.getAttribute('aria-pressed')).toBe('false')
    act(() => button.click())
    expect(button.getAttribute('aria-pressed')).toBe('true')
    act(() => button.click())
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('长按可用的生成按钮松手后仍可提交', () => {
    act(() => {
      useStore.getState().setSettings({ profiles: [{ ...profile, apiKey: 'example' }] })
      useStore.setState({ prompt: '测试', inputImages: [] })
    })
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => vi.advanceTimersByTime(550))
    act(() => {
      button.dispatchEvent(new Event('touchend', { bubbles: true }))
      button.click()
    })
    expect(submitTask).toHaveBeenCalledTimes(1)
  })

  it('读取参考图时点击或长按可查看禁用原因，关闭后可重弹，图片就绪后才提交', () => {
    act(() => {
      useStore.getState().setSettings({ profiles: [{ ...profile, apiKey: 'example' }] })
      useStore.setState({ prompt: '参考这张图', inputImages: [{ ...images[0], dataUrl: '' }] })
    })
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(container.querySelector('[contenteditable="true"]')).not.toBeNull()
    act(() => button.click())
    expect(getTip()?.textContent).toBe('正在读取参考图')
    act(() => useStore.getState().setInputImages([images[0]]))
    expect(button.getAttribute('aria-disabled')).toBe('false')
    expect(getTip()).toBeNull()
    act(() => useStore.getState().setInputImages([{ ...images[0], dataUrl: '' }]))
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(getTip()).toBeNull()
    act(() => button.click())
    expect(getTip()?.textContent).toBe('正在读取参考图')
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(getTip()).toBeNull()
    act(() => button.click())
    expect(getTip()?.textContent).toBe('正在读取参考图')
    act(() => dismissAllTooltips())
    expect(getTip()).toBeNull()
    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => vi.advanceTimersByTime(500))
    expect(getTip()?.textContent).toBe('正在读取参考图')
    act(() => {
      button.dispatchEvent(new Event('touchend', { bubbles: true }))
      button.click()
    })
    expect(submitTask).not.toHaveBeenCalled()
    act(() => useStore.getState().setInputImages([images[0]]))
    expect(button.getAttribute('aria-disabled')).toBe('false')
    expect(getTip()).toBeNull()
    act(() => button.click())
    expect(submitTask).toHaveBeenCalledTimes(1)
  })

  it('禁用的背景选项点击外部关闭提示后，再次点击可查看原因', () => {
    act(() => useStore.setState({
      inputImages: [],
      params: { ...DEFAULT_PARAMS, output_format: 'svg' },
      settings: normalizeSettings({
        activeProfileId: 'example',
        profiles: [{ id: 'example', provider: 'google', model: 'gemini-nano-banana-3' }],
      }),
    }))
    const more = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    act(() => more.click())
    const row = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === '背景')!.parentElement!
    const trigger = row.querySelector<HTMLElement>('.cursor-pointer')!
    act(() => trigger.click())
    expect(getTip()?.textContent).toBe('SVG 输出不支持背景选项')
    act(() => { row.parentElement!.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(getTip()).toBeNull()
    act(() => trigger.click())
    expect(getTip()?.textContent).toBe('SVG 输出不支持背景选项')
  })

  it('已有遮罩不支持时置灰并提示，切回支持的模型后恢复', () => {
    act(() => {
      useStore.getState().setSettings({ profiles: [{ ...profile, apiKey: 'test-key' }] })
      useStore.setState({ prompt: '编辑图片', maskDraft: { targetImageId: images[0].id, maskDataUrl: images[0].dataUrl, updatedAt: 1 } })
    })
    const submits = container.querySelectorAll<HTMLButtonElement>('button[aria-label="遮罩编辑"]')
    expect(submits.length).toBeGreaterThan(0)
    for (const button of submits) expect(button.getAttribute('aria-disabled')).toBe('true')
    const thumb = container.querySelector<HTMLElement>('[data-input-image-index="0"]')!
    expect(thumb.querySelector('.grayscale')).not.toBeNull()
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent === '移除遮罩')).toBe(false)
    act(() => { thumb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('当前模型不支持遮罩编辑')
    act(() => { thumb.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    const start = new Event('touchstart', { bubbles: true, cancelable: true })
    Object.defineProperty(start, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
    act(() => { thumb.dispatchEvent(start) })
    act(() => vi.advanceTimersByTime(500))
    expect(getTip()?.textContent).toContain('当前模型不支持遮罩编辑')
    act(() => useStore.getState().setSettings({ profiles: [{ ...profile, model: 'openai/gpt-image-2.6/sunburst', apiKey: 'test-key' }] }))
    expect(thumb.querySelector('.grayscale')).toBeNull()
    expect(useStore.getState().maskDraft).not.toBeNull()
    expect(useStore.getState().inputImages).toEqual(images)
    for (const button of submits) expect(button.getAttribute('aria-disabled')).toBe('false')
  })

  it('不支持的遮罩主图预览提供移除遮罩，普通参考图仍可替换', async () => {
    for (const image of images) cacheImage(image.id, image.dataUrl)
    cacheImage('historical-mask', 'data:image/png;base64,bWFzaw==')
    await act(async () => {
      useStore.setState({
        lightboxImageId: images[0].id, lightboxImageList: images.map((image) => image.id),
        maskDraft: { targetImageId: images[0].id, maskDataUrl: images[0].dataUrl, updatedAt: 1 },
        tasks: [{ id: 'history', maskTargetImageId: images[0].id, maskImageId: 'historical-mask' } as TaskRecord],
      })
      root.render(<Lightbox />)
    })
    expect(container.textContent).toContain('移除遮罩')
    expect(container.textContent).toContain('替换图片')
    expect(container.textContent).not.toContain('编辑图片')
    await act(async () => { useStore.setState({ lightboxImageId: images[1].id }) })
    expect(container.textContent).toContain('替换图片')
    expect(container.textContent).not.toContain('移除遮罩')
    await act(async () => { useStore.setState({ lightboxImageId: images[0].id }) })
    const remove = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '移除遮罩')!
    await act(async () => remove.click())
    expect(useStore.getState().maskDraft).toBeNull()
    expect(container.querySelector('img.pointer-events-none')).toBeNull()
    expect(useStore.getState().inputImages).toEqual(images)
    expect(useStore.getState().lightboxImageId).toBe(images[0].id)
    expect(container.textContent).toContain('替换图片')
    expect(container.textContent).toContain('编辑图片')
    const edit = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '编辑图片')!
    act(() => edit.click())
    expect(useStore.getState().confirmDialog).toBeNull()
    expect(useStore.getState().sketchBoard).toMatchObject({ replaceImageId: images[0].id })
  })

  it('历史预览使用对应任务的遮罩，不受同图的输入草稿影响', async () => {
    const historicalMask = 'data:image/png;base64,bWFzaw=='
    cacheImage(images[0].id, images[0].dataUrl)
    cacheImage('history-mask', historicalMask)
    await act(async () => {
      useStore.setState({ maskDraft: { targetImageId: images[0].id, maskDataUrl: 'draft-mask', updatedAt: 1 } })
      useStore.getState().setLightboxImageId(images[0].id, [images[0].id], '', {}, {
        type: 'history', maskTargetImageId: images[0].id, maskImageId: 'history-mask',
      })
      root.render(<Lightbox />)
    })
    expect(createMaskPreviewDataUrl).toHaveBeenLastCalledWith(images[0].dataUrl, historicalMask)
    expect(container.querySelector('img.pointer-events-none')).not.toBeNull()
    expect(container.textContent).not.toContain('移除遮罩')
    expect(container.textContent).not.toContain('编辑图片')
    await act(async () => useStore.getState().clearMaskDraft())
    expect(container.querySelector('img.pointer-events-none')).not.toBeNull()
    await act(async () => useStore.getState().setLightboxImageId(images[0].id, [images[0].id], '', {}, { type: 'input' }))
    expect(container.querySelector('img.pointer-events-none')).toBeNull()
    expect(container.textContent).toContain('编辑图片')
    await act(async () => useStore.getState().setLightboxImageId(images[0].id, [images[0].id], '', {}, { type: 'history' }))
    expect(container.querySelector('img.pointer-events-none')).toBeNull()
    expect(container.textContent).not.toContain('编辑图片')
    act(() => useStore.getState().setLightboxImageId(null))
    expect(useStore.getState().lightboxContext).toBeNull()
  })

  it('纵向滑动留给原生滚动，不触发排序和长按提示', () => {
    const thumb = container.querySelector<HTMLElement>('[data-input-image-index="3"]')!
    for (const [type, x, y] of [['touchstart', 10, 10], ['touchmove', 12, 40], ['touchmove', 60, 50]] as const) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: y }] })
      act(() => { thumb.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
    }
    act(() => vi.advanceTimersByTime(500))
    expect(getTip()).toBeNull()
    expect(document.body.style.overflow).not.toBe('hidden')
    expect(useStore.getState().inputImages).toEqual(images)
  })

  it('滚动参考图区时关闭缩略图提示', () => {
    const thumb = container.querySelector<HTMLElement>('[data-input-image-index="3"]')!
    act(() => { thumb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()).not.toBeNull()
    act(() => dismissAllTooltips())
    expect(getTip()).toBeNull()
    act(() => { thumb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()).not.toBeNull()
    act(() => { container.querySelector('[role="region"][aria-label="参考图"]')!.dispatchEvent(new Event('scroll')) })
    expect(getTip()).toBeNull()
  })

  it('在首页提示词中粘贴图文时同时插入文字和参考图', async () => {
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    const file = new File(['image'], 'mixed.png', { type: 'image/png' })
    Object.defineProperty(paste, 'clipboardData', { value: {
      getData: (type: string) => type === 'text/plain' ? '第一行\r\n第二行' : '',
      items: [{ type: 'text/plain' }, { type: file.type, getAsFile: () => file }],
    } })
    await act(async () => { editor.dispatchEvent(paste) })
    expect(useStore.getState().prompt).toBe('第一行\n第二行')
    expect(useStore.getState().inputImages.map((image) => image.id)).toEqual([...images.map((image) => image.id), file.name])
  })

  it('弹窗中粘贴图文时保留默认粘贴行为', async () => {
    const dialogs = document.createElement('div')
    dialogs.id = 'app-dialogs'
    const textarea = document.createElement('textarea')
    dialogs.append(textarea)
    container.append(dialogs)
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    const file = new File(['image'], 'image.png', { type: 'image/png' })
    Object.defineProperty(paste, 'clipboardData', { value: { items: [
      { type: 'text/plain' }, { type: file.type, getAsFile: () => file },
    ] } })
    await act(async () => { textarea.dispatchEvent(paste) })
    expect(paste.defaultPrevented).toBe(false)
    expect(useStore.getState().inputImages).toEqual(images)
  })

  it.each(['paste', 'change', 'drop'])('%s 添加超限文件时全部保留并置灰', async (type) => {
    const files = Array.from({ length: 20 }, (_, idx) => new File(['image'], `file-${idx}.png`, { type: 'image/png' }))
    const event = new Event(type, { bubbles: true, cancelable: true })
    const target = type === 'change' ? container.querySelector<HTMLInputElement>('input[type="file"]')! : document
    if (type === 'change') Object.defineProperty(target, 'files', { value: files })
    if (type === 'paste') Object.defineProperty(event, 'clipboardData', { value: { items: files.map((file) => ({ type: file.type, getAsFile: () => file })) } })
    if (type === 'drop') Object.defineProperty(event, 'dataTransfer', { value: { files, getData: () => '' } })
    await act(async () => { target.dispatchEvent(event) })
    expect(useStore.getState().inputImages).toHaveLength(24)
    expect(container.querySelectorAll('[data-input-image-index]')).toHaveLength(24)
    expect(container.querySelectorAll('.grayscale')).toHaveLength(21)
  })

  it('画廊与 Agent 模式选中不支持的模型时锁定发送按钮与回车，且未配置 API Key 时优先提示去设置', () => {
    act(() => {
      useStore.setState({
        appMode: 'gallery',
        prompt: '画一只猫',
        inputImages: [],
        settings: normalizeSettings({
          enterSubmit: true,
          activeProfileId: 'openai-bad',
          profiles: [{ id: 'openai-bad', provider: 'openai', apiMode: 'images', apiKey: 'sk-1', model: 'dall-e-3' }],
        }),
      })
    })
    const galleryBtn = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(galleryBtn.getAttribute('aria-disabled')).toBe('true')
    act(() => { galleryBtn.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('DALL·E')

    // 回车提交也被锁定，不创建任务
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!
    act(() => { editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(submitTask).not.toHaveBeenCalled()

    // 未配置 API Key 时优先提示尚未完成 API 配置，且按钮保持可点击以打开设置
    act(() => {
      useStore.setState({
        settings: normalizeSettings({
          activeProfileId: 'no-key',
          profiles: [{ id: 'no-key', provider: 'openai', apiMode: 'images', apiKey: '', model: 'dall-e-3' }],
        }),
      })
    })
    const noKeyBtn = container.querySelector<HTMLButtonElement>('button[aria-label="请先配置 API"]')!
    expect(noKeyBtn.disabled).toBe(false)
    act(() => { noKeyBtn.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('尚未完成 API 配置')
    act(() => noKeyBtn.click())
    expect(useStore.getState().showSettings).toBe(true)
    expect(getTip()).toBeNull()
    act(() => useStore.getState().setShowSettings(false))

    // new-api Responses 模式下选中 Gemini 文本模型时在画廊同样锁定发送
    act(() => {
      useStore.setState({
        settings: normalizeSettings({
          activeProfileId: 'newapi-gemini-text',
          profiles: [{ id: 'newapi-gemini-text', provider: 'new-api', apiMode: 'responses', baseUrl: 'https://newapi.example.com', apiKey: 'sk-1', model: 'gemini-3-pro' }],
        }),
      })
    })
    const geminiTextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(geminiTextBtn.getAttribute('aria-disabled')).toBe('true')
    act(() => { geminiTextBtn.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('不支持直接生成图像')

    // 输出 SVG 且 svgModel 不受支持时锁定发送
    act(() => {
      useStore.setState({
        params: { ...DEFAULT_PARAMS, output_format: 'svg' },
        settings: normalizeSettings({
          activeProfileId: 'svg-bad',
          profiles: [{ id: 'svg-bad', provider: 'openai', apiMode: 'images', apiKey: 'sk-1', model: 'gpt-image-2.6-sunburst', svgModel: 'gpt-image-2' }],
        }),
      })
    })
    const svgBtn = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(svgBtn.getAttribute('aria-disabled')).toBe('true')

    // Nano Banana 3 使用原生分层 SVG，不受隐藏的旧 svgModel 影响
    act(() => {
      useStore.setState({
        params: { ...DEFAULT_PARAMS, output_format: 'svg' },
        settings: normalizeSettings({
          activeProfileId: 'nb3-svg',
          profiles: [{ id: 'nb3-svg', provider: 'new-api', apiMode: 'images', baseUrl: 'https://newapi.example.com', apiKey: 'sk-1', model: 'gemini-nano-banana-3', svgModel: 'gpt-4o' }],
        }),
      })
    })
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!.getAttribute('aria-disabled')).toBe('false')

    // Agent 混合模式：文本模型不受支持时锁定发送按钮
    act(() => {
      useStore.setState({
        appMode: 'agent',
        prompt: '帮我画图',
        params: { ...DEFAULT_PARAMS, output_format: 'png' },
        settings: normalizeSettings({
          activeProfileId: 'img',
          agentApiConfigMode: 'hybrid',
          agentTextProfileId: 'text',
          agentImageProfileId: 'img',
          profiles: [
            { id: 'text', provider: 'openai', apiMode: 'responses', apiKey: 'sk-1', model: 'veo-2.0-generate-001' },
            { id: 'img', provider: 'google', apiKey: 'AIza-1', model: 'gemini-nano-banana-2.1' },
          ],
        }),
      })
    })
    const agentTextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(agentTextBtn.getAttribute('aria-disabled')).toBe('true')
    act(() => { agentTextBtn.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('不是支持的文本或图像生成模型')

    // Agent 混合模式：图像模型不受支持时同样锁定发送按钮
    act(() => {
      useStore.setState({
        settings: normalizeSettings({
          activeProfileId: 'bad-img',
          agentApiConfigMode: 'hybrid',
          agentTextProfileId: 'good-text',
          agentImageProfileId: 'bad-img',
          profiles: [
            { id: 'good-text', provider: 'openai', apiMode: 'responses', apiKey: 'sk-1', model: 'gpt-6.2-sol' },
            { id: 'bad-img', provider: 'google', apiKey: 'AIza-1', model: 'imagen-3.0-generate-002' },
          ],
        }),
      })
    })
    const agentImgBtn = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(agentImgBtn.getAttribute('aria-disabled')).toBe('true')
    act(() => { agentImgBtn.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('Imagen')
  })

  it('Agent 模式首页模型选择器禁灰当前模式不可用的模型，且 Nano Banana 3 SVG 下隐藏背景摘要并显示中文禁用标签', () => {
    // 原生 Agent 模式：new-api Responses 列表同时含 Responses 文本模型和 Gemini 文本模型时，Gemini 文本模型禁用
    act(() => {
      useStore.setState({
        appMode: 'agent',
        prompt: '画画',
        settings: normalizeSettings({
          activeProfileId: 'newapi',
          agentApiConfigMode: 'off',
          profiles: [{
            id: 'newapi',
            provider: 'new-api',
            apiMode: 'responses',
            baseUrl: 'https://newapi.example.com',
            apiKey: 'sk-1',
            model: 'gpt-6.2-sol, gemini-3-pro',
            selectedModel: 'gpt-6.2-sol',
          }],
        }),
      })
    })
    const pickerButton = container.querySelector<HTMLButtonElement>('button[aria-label^="模型"]')!
    act(() => pickerButton.click())
    const geminiOption = Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.includes('gemini-3-pro'))!
    expect(geminiOption.getAttribute('aria-disabled')).toBe('true')
    act(() => geminiOption.click())
    expect(useStore.getState().settings.profiles[0].selectedModel).toBe('gpt-6.2-sol')
    act(() => pickerButton.click())

    // 原生 Agent 模式下若当前选中了 Gemini 文本模型，发送按钮锁定原因优先提示混合模式而非“不支持直接生成图像”
    act(() => {
      useStore.setState({
        settings: normalizeSettings({
          activeProfileId: 'newapi',
          agentApiConfigMode: 'off',
          profiles: [{
            id: 'newapi',
            provider: 'new-api',
            apiMode: 'responses',
            baseUrl: 'https://newapi.example.com',
            apiKey: 'sk-1',
            model: 'gemini-3-pro',
          }],
        }),
      })
    })
    const nativeGeminiBtn = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(nativeGeminiBtn.getAttribute('aria-disabled')).toBe('true')
    act(() => { nativeGeminiBtn.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('原生 Agent 模式仅支持 Responses API 文本模型')

    // 混合 Agent 模式：图像配置同时含文本模型和图像模型时，文本模型在图像侧禁灰
    act(() => {
      useStore.setState({
        appMode: 'agent',
        settings: normalizeSettings({
          activeProfileId: 'newapi',
          agentApiConfigMode: 'hybrid',
          agentTextProfileId: 'text',
          agentImageProfileId: 'newapi',
          profiles: [
            { id: 'text', provider: 'google', apiKey: 'AIza-1', model: 'gemini-3-pro' },
            {
              id: 'newapi',
              provider: 'new-api',
              apiMode: 'responses',
              baseUrl: 'https://newapi.example.com',
              apiKey: 'sk-1',
              model: 'gpt-6.2-sol, gemini-nano-banana-3',
              selectedModel: 'gemini-nano-banana-3',
            },
          ],
        }),
      })
    })
    const hybridPicker = container.querySelector<HTMLButtonElement>('button[aria-label^="模型"]')!
    act(() => hybridPicker.click())
    const textOption = Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.includes('gpt-6.2-sol'))!
    expect(textOption.getAttribute('aria-disabled')).toBe('true')
    act(() => textOption.click())
    expect(useStore.getState().settings.profiles[1].selectedModel).toBe('gemini-nano-banana-3')
    act(() => hybridPicker.click())

    // 画廊模式 Nano Banana 3 SVG 输出：「更多」摘要不显示背景，面板内背景下拉仍显示中文「自动」并禁用
    act(() => {
      useStore.setState({
        appMode: 'gallery',
        params: { ...DEFAULT_PARAMS, output_format: 'svg', background: 'auto' },
        settings: normalizeSettings({
          activeProfileId: 'nb3',
          profiles: [{ id: 'nb3', provider: 'google', apiKey: 'AIza-1', model: 'gemini-nano-banana-3' }],
        }),
      })
    })
    const moreBtn = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    expect(moreBtn.textContent).toContain('SVG')
    expect(moreBtn.textContent).not.toContain('背景')
    act(() => moreBtn.click())
    const bgRow = Array.from(document.body.querySelectorAll('span')).find((el) => el.textContent === '背景')?.parentElement
    const bgTrigger = bgRow?.querySelector<HTMLDivElement>('.\\!cursor-not-allowed')
    expect(bgTrigger).toBeTruthy()
    expect(bgTrigger?.textContent).toContain('自动')
    expect(bgTrigger?.textContent).not.toContain('auto')

    // 画廊 Responses 多模型配置含不支持的 imageGenerationModel 时，模型选择器禁灰 Responses 文本模型但放行 Images 图像模型
    act(() => {
      useStore.setState({
        appMode: 'gallery',
        params: { ...DEFAULT_PARAMS, output_format: 'png' },
        settings: normalizeSettings({
          activeProfileId: 'resp-multi',
          profiles: [{
            id: 'resp-multi',
            provider: 'new-api',
            apiMode: 'responses',
            baseUrl: 'https://newapi.example.com',
            apiKey: 'sk-1',
            model: 'gpt-6.2-sol, gpt-image-2.6-sunburst',
            selectedModel: 'gpt-image-2.6-sunburst',
            imageGenerationModel: 'gpt-image-1',
          }],
        }),
      })
    })
    const galleryPicker = container.querySelector<HTMLButtonElement>('button[aria-label^="模型"]')!
    act(() => galleryPicker.click())
    const respTextOpt = Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.includes('gpt-6.2-sol'))!
    expect(respTextOpt.getAttribute('aria-disabled')).toBe('true')
    act(() => galleryPicker.click())

    // 原生 Agent 模式下仅含图像模型的多模型 Responses 配置同样锁定发送并指出当前为图像模型
    act(() => {
      useStore.setState({
        appMode: 'agent',
        prompt: '画画',
        params: { ...DEFAULT_PARAMS, output_format: 'png' },
        settings: normalizeSettings({
          activeProfileId: 'resp-img-only',
          agentApiConfigMode: 'off',
          profiles: [{
            id: 'resp-img-only',
            provider: 'openai',
            apiMode: 'responses',
            apiKey: 'sk-1',
            model: 'gpt-image-2.6-sunburst, gpt-image-2',
            selectedModel: 'gpt-image-2',
          }],
        }),
      })
    })
    const imgOnlySubmit = container.querySelector<HTMLButtonElement>('button[aria-label="生成图像"]')!
    expect(imgOnlySubmit.getAttribute('aria-disabled')).toBe('true')
    act(() => { imgOnlySubmit.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toContain('图像模型')
  })

  it('fal.ai Nano Banana 在「更多」最后显示安全容忍度与说明气泡，切换非 fal 隐藏并清理', () => {
    act(() => {
      useStore.setState({
        appMode: 'gallery',
        inputImages: [],
        params: { ...DEFAULT_PARAMS },
        settings: normalizeSettings({
          activeProfileId: 'fal-nb3',
          profiles: [createDefaultFalProfile({ id: 'fal-nb3', model: 'google/nano-banana-3', apiKey: 'fal-key' })],
        }),
      })
    })
    const moreBtn = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.startsWith('更多'))!
    expect(moreBtn.textContent).toMatch(/安全容忍度 4$/)
    act(() => moreBtn.click())
    const panel = container.querySelector<HTMLElement>('.popover-panel')!
    const lastRow = panel.lastElementChild as HTMLElement
    expect(lastRow.textContent).toContain('安全容忍度')

    // 悬停显示说明气泡，展开下拉菜单后隐藏气泡
    act(() => { lastRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toBe('1 最严格，6 最宽松，默认为 4')
    act(() => lastRow.querySelector<HTMLElement>('.cursor-pointer')!.click())
    expect(getTip()).toBeNull()
    const option6 = lastRow.querySelector<HTMLElement>('[data-option-value="6"]')!
    act(() => { option6.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()).toBeNull()
    act(() => { option6.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => vi.advanceTimersByTime(550))
    expect(getTip()).toBeNull()
    act(() => {
      option6.dispatchEvent(new Event('touchend', { bubbles: true }))
      option6.click()
    })
    expect(getTip()).toBeNull()
    expect(useStore.getState().params.safety_tolerance).toBe('6')
    expect(moreBtn.textContent).toMatch(/安全容忍度 6$/)

    // 切到 Google 原生后隐藏安全容忍度并清理参数，切回 fal.ai Nano Banana 后恢复默认 4
    act(() => {
      useStore.setState({
        settings: normalizeSettings({
          activeProfileId: 'google-nb3',
          profiles: [{ id: 'google-nb3', provider: 'google', apiKey: 'AIza-1', model: 'gemini-nano-banana-3' }],
        }),
      })
    })
    expect(moreBtn.textContent).not.toContain('安全容忍度')
    expect(useStore.getState().params.safety_tolerance).toBeUndefined()

    act(() => {
      useStore.setState({
        settings: normalizeSettings({
          activeProfileId: 'fal-nb21',
          profiles: [createDefaultFalProfile({ id: 'fal-nb21', model: 'google/nano-banana-2.1', apiKey: 'fal-key' })],
        }),
      })
    })
    expect(useStore.getState().params.safety_tolerance).toBe('4')
    expect(moreBtn.textContent).toMatch(/安全容忍度 4$/)
  })
})
