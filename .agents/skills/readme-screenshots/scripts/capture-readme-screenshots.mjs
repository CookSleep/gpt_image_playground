import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, zipSync } from 'fflate'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = path.resolve(SCRIPT_DIR, '..')
const REPO_ROOT = path.resolve(SKILL_DIR, '..', '..', '..')
const COPY_FILE = path.join(SKILL_DIR, 'references', 'demo-copy.json')
const FIXTURE_DIR = path.join(SKILL_DIR, 'resources', 'demo-fixture')
const OUT_DIR = path.join(REPO_ROOT, 'docs', 'images')
const ANNOUNCEMENTS_FILE = path.join(REPO_ROOT, 'public', 'announcements.json')

const DESKTOP_VIEWPORT = { width: 1600, height: 800, deviceScaleFactor: 2, mobile: false }
const MOBILE_VIEWPORT = { width: 390, height: 812, deviceScaleFactor: 3, mobile: true }
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36'
const JPEG_QUALITY = 90

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function parseArgs(argv) {
  const args = { locale: 'all', imageModel: '', textModel: '', url: '', browser: '' }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const next = argv[i + 1]
    if (flag === '--locale' && next) { args.locale = next; i++ }
    else if (flag === '--image-model' && next) { args.imageModel = next; i++ }
    else if (flag === '--text-model' && next) { args.textModel = next; i++ }
    else if (flag === '--url' && next) { args.url = next; i++ }
    else if (flag === '--browser' && next) { args.browser = next; i++ }
    else if (flag === '--help' || flag === '-h') {
      console.log('Usage: node capture-readme-screenshots.mjs [--locale all|zh-CN|en] [--image-model <id>] [--text-model <id>] [--url <url>] [--browser <path>]')
      process.exit(0)
    }
  }
  if (!['all', 'zh-CN', 'en'].includes(args.locale)) throw new Error(`Invalid --locale: ${args.locale}`)
  return args
}

function loadAnnouncementIds() {
  if (!fs.existsSync(ANNOUNCEMENTS_FILE)) return []
  try {
    const list = JSON.parse(fs.readFileSync(ANNOUNCEMENTS_FILE, 'utf8'))
    return Array.isArray(list) ? list.map((item) => item?.id).filter((id) => typeof id === 'string' && id) : []
  } catch {
    return []
  }
}

function removeDirSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (err) {
    console.warn(`Warning: failed to remove temp dir ${dirPath}: ${err.message}`)
  }
}

function findBrowser(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) throw new Error(`Browser not found: ${explicitPath}`)
    return explicitPath
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  const found = candidates.find((p) => fs.existsSync(p))
  if (!found) throw new Error('Could not locate Chrome or Edge. Pass --browser <path>.')
  return found
}

function loadFixtureEntries() {
  const entries = {}
  const walk = (dir, prefix = '') => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name
      const full = path.join(dir, item.name)
      if (item.isDirectory()) walk(full, rel)
      else entries[rel] = new Uint8Array(fs.readFileSync(full))
    }
  }
  walk(FIXTURE_DIR)
  return entries
}

function buildLocalizedZip(entries, outZipPath, locale, copy, imageModel, textModel) {
  const isEn = locale === 'en'
  const manifest = JSON.parse(strFromU8(entries['manifest.json']))
  const localeCopy = copy[locale]
  const enTasks = copy.en.tasks ?? {}

  for (const task of manifest.tasks ?? []) {
    if (task.id === copy.taskIds.runningDemo) {
      task.apiModel = imageModel
      task.params = { ...task.params, transparent_output: true, background: 'transparent' }
    }
    if (task.sourceMode === 'agent' || task.agentConversationId) {
      task.apiModel = textModel
    }
    if (isEn) {
      if (enTasks[task.id]) task.prompt = enTasks[task.id]
      if (task.apiProfileName === '默认') task.apiProfileName = localeCopy.defaultProfileName
      if (task.revisedPromptByImage && enTasks[task.id]) {
        for (const key of Object.keys(task.revisedPromptByImage)) {
          task.revisedPromptByImage[key] = enTasks[task.id]
        }
      }
    }
  }

  if (isEn && copy.en.agentConversation) {
    const convCopy = copy.en.agentConversation
    for (const conv of manifest.agentConversations ?? []) {
      if (conv.id !== copy.taskIds.agentConversation) continue
      conv.title = convCopy.title
      for (const round of conv.rounds ?? []) {
        round.prompt = convCopy.userPrompt
        if (Array.isArray(round.responseOutput)) {
          let commentaryIndex = 0
          for (const item of round.responseOutput) {
            if (item.type === 'message' && item.phase === 'commentary' && Array.isArray(item.content)) {
              const replacement = convCopy.commentaries[commentaryIndex] ?? convCopy.commentaries.at(-1)
              commentaryIndex++
              for (const part of item.content) {
                if (part.type === 'output_text') part.text = replacement
              }
            } else if (item.type === 'image_generation_call' && enTasks.mux5xow64ygjz) {
              item.revised_prompt = enTasks.mux5xow64ygjz
            } else if (item.type === 'function_call' && item.name === 'continue_generation') {
              item.arguments = JSON.stringify({ reason: convCopy.continueReason })
            } else if (item.type === 'function_call' && item.name === 'generate_image_batch') {
              item.arguments = JSON.stringify({
                images: [
                  { id: 'poster_2_technology', prompt: enTasks.mux5z47m60q21 },
                  { id: 'poster_3_styles', prompt: enTasks.mux5z47v8mer0 },
                ],
              })
            }
          }
        }
      }
      for (const msg of conv.messages ?? []) {
        if (msg.role === 'user') msg.content = convCopy.userPrompt
        else if (msg.role === 'assistant') {
          msg.content = `${convCopy.commentaries[0]}${convCopy.commentaries[1]}\n\n${convCopy.commentaries[2]}`
        }
      }
    }
  }

  if (manifest.settings) {
    manifest.settings.language = locale
    manifest.settings.colorMode = 'dark'
    manifest.settings.model = imageModel
    manifest.settings.profiles = manifest.settings.profiles.map((profile) => {
      if (profile.id === 'gpt_image_playground-default-openai') {
        return { ...profile, name: localeCopy.defaultProfileName, model: imageModel }
      }
      if (profile.id === 'default-openai') {
        return { ...profile, name: localeCopy.agentProfileName, model: textModel, imageGenerationModel: imageModel }
      }
      return profile
    })
  }

  const outEntries = {}
  for (const [k, v] of Object.entries(entries)) {
    outEntries[k] = k === 'manifest.json' ? strToU8(JSON.stringify(manifest, null, 2)) : [v, { level: 0 }]
  }
  fs.writeFileSync(outZipPath, zipSync(outEntries))
}

async function startViteServer() {
  const port = await getFreePort()
  const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
  const proc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VITE_BUILTIN_FONT_SOURCE: 'local' },
    stdio: 'ignore',
  })
  const url = `http://127.0.0.1:${port}/`
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) throw new Error(`Vite dev server exited early with code ${proc.exitCode}`)
    try {
      const res = await fetch(url)
      if (res.ok) return { proc, url }
    } catch {}
    await sleep(200)
  }
  proc.kill()
  throw new Error(`Vite dev server failed to start on ${url}`)
}

function startZipServer(tempDir) {
  const server = http.createServer((req, res) => {
    const filePath = path.join(tempDir, path.basename(req.url || ''))
    if (!fs.existsSync(filePath)) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Access-Control-Allow-Origin': '*' })
    fs.createReadStream(filePath).pipe(res)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    this.pending = new Map()
    this.events = new Map()
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`))
        else entry.resolve(msg.result)
      } else if (msg.method) {
        const listeners = this.events.get(msg.method)
        if (listeners) for (const fn of [...listeners]) fn(msg.params)
      }
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.events.get(method)?.delete(handler)
        reject(new Error(`Timeout waiting for ${method}`))
      }, timeoutMs)
      const handler = (params) => {
        clearTimeout(timer)
        this.events.get(method)?.delete(handler)
        resolve(params)
      }
      if (!this.events.has(method)) this.events.set(method, new Set())
      this.events.get(method).add(handler)
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`)
    }
    return res.result?.value
  }

  async screenshotJpeg(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY })
    const buf = Buffer.from(data, 'base64')
    fs.writeFileSync(filePath, buf)
    console.log(`Saved: ${path.relative(REPO_ROOT, filePath)} (${Math.round(buf.length / 1024)} KB)`)
  }

  close() {
    try { this.ws?.close() } catch {}
  }
}

async function launchBrowser(browserPath, debugPort, profileDir) {
  fs.rmSync(profileDir, { recursive: true, force: true })
  fs.mkdirSync(profileDir, { recursive: true })
  const proc = spawn(browserPath, [
    '--headless=new',
    ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--hide-scrollbars',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ], { stdio: 'ignore' })

  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      const target = (await res.json()).find((item) => item.type === 'page')
      if (target) return { proc, wsUrl: target.webSocketDebuggerUrl }
    } catch {}
    await sleep(150)
  }
  proc.kill()
  throw new Error('Failed to connect to headless browser DevTools endpoint')
}

async function waitPageReady(cdp) {
  await cdp.eval(`(async () => {
    await document.fonts.ready
    for (let i = 0; i < 60; i++) {
      const imgs = Array.from(document.querySelectorAll('img'))
      if (imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })()`)
}

async function blurAll(cdp) {
  await cdp.eval(`(() => {
    window.getSelection()?.removeAllRanges()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })()`)
}

async function captureLocale({ locale, appUrl, zipPort, zipFileName, browserPath, debugPort, tempDir, copy, dismissedAnnouncements }) {
  const isEn = locale === 'en'
  const suffix = isEn ? '.en.jpg' : '.jpg'
  const localeCopy = copy[locale]
  const ids = copy.taskIds
  const profileDir = path.join(tempDir, `profile-${locale}`)

  console.log(`\n=== Capturing ${locale} ===`)
  const { proc, wsUrl } = await launchBrowser(browserPath, debugPort, profileDir)
  const cdp = new CDPClient(wsUrl)

  try {
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', DESKTOP_VIEWPORT)
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: DESKTOP_UA, acceptLanguage: isEn ? 'en-US,en' : 'zh-CN,zh' })
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })

    let loadPromise = cdp.waitForEvent('Page.loadEventFired')
    await cdp.send('Page.navigate', { url: appUrl })
    await loadPromise
    await sleep(350)

    await cdp.eval(`(() => {
      localStorage.setItem('playground-language', ${JSON.stringify(locale)})
      localStorage.setItem('color-mode', 'dark')
      localStorage.setItem('dismissed-announcements', ${JSON.stringify(JSON.stringify(dismissedAnnouncements))})
    })()`)

    loadPromise = cdp.waitForEvent('Page.loadEventFired')
    await cdp.send('Page.reload', { ignoreCache: true })
    await loadPromise
    await sleep(500)

    await cdp.eval(`(async () => {
      const storeMod = await import('/src/store/index.ts')
      const resp = await fetch('http://127.0.0.1:${zipPort}/${zipFileName}')
      const file = new File([await resp.blob()], ${JSON.stringify(zipFileName)}, { type: 'application/zip' })
      if (!await storeMod.importData([file], { importConfig: true, importTasks: true })) throw new Error('importData failed')
      const i18nMod = await import('/src/lib/i18n.ts')
      i18nMod.setLanguage(${JSON.stringify(locale)})
      localStorage.setItem('color-mode', 'dark')
      document.documentElement.classList.add('dark')
      const st = storeMod.useStore.getState()
      window.__allDemoTasks = structuredClone(st.tasks)
      window.__galleryDemoTasks = window.__allDemoTasks.filter((t) => t.sourceMode !== 'agent' && !t.agentConversationId)
      st.setSettings({
        apiKey: 'sk-demo-placeholder',
        profiles: st.settings.profiles.map((p) => ({ ...p, apiKey: 'sk-demo-placeholder' })),
      })
      storeMod.useStore.setState({ toast: null })
    })()`)
    await sleep(450)
    await waitPageReady(cdp)

    // 1. 桌面端主界面
    await cdp.eval(`(async () => {
      const { useStore } = await import('/src/store/index.ts')
      const { getPageScroller } = await import('/src/lib/pageScroll.ts')
      const s = useStore.getState()
      s.setAppMode('gallery')
      s.setSettings({ activeProfileId: 'gpt_image_playground-default-openai' })
      const tasks = structuredClone(window.__galleryDemoTasks)
      const idx = tasks.findIndex((t) => t.id === ${JSON.stringify(ids.runningDemo)})
      if (idx >= 0) {
        tasks[idx] = { ...tasks[idx], status: 'running', startedAt: Date.now() - 6200, finishedAt: null, elapsed: null, outputImages: [] }
      }
      useStore.setState({
        tasks,
        prompt: ${JSON.stringify(localeCopy.runningPrompt)},
        inputImages: [],
        selectedTaskIds: [],
        detailTaskId: null,
        toast: null,
        params: { ...s.params, size: 'auto', quality: 'auto', output_format: 'png', background: 'transparent', transparent_output: true, moderation: 'auto', n: 1 },
      })
      const scroller = getPageScroller()
      if (scroller instanceof Window) scroller.scrollTo(0, 0)
      else scroller.scrollTop = 0
    })()`)
    await sleep(400)
    await waitPageReady(cdp)
    await blurAll(cdp)
    await cdp.screenshotJpeg(path.join(OUT_DIR, `example_pc_1${suffix}`))

    // 2. 任务详情与实际参数
    await cdp.eval(`(async () => {
      const { useStore } = await import('/src/store/index.ts')
      const s = useStore.getState()
      useStore.setState({
        tasks: structuredClone(window.__galleryDemoTasks),
        prompt: '',
        inputImages: [],
        selectedTaskIds: [],
        toast: null,
        params: { ...s.params, background: 'auto', transparent_output: false },
      })
      useStore.getState().setDetailTaskId(${JSON.stringify(ids.detailDemo)})
    })()`)
    await sleep(500)
    await waitPageReady(cdp)
    await blurAll(cdp)
    await cdp.screenshotJpeg(path.join(OUT_DIR, `example_pc_2${suffix}`))

    // 3. 桌面端批量选择与 @ 参考图
    await cdp.eval(`(async () => {
      const { useStore, editOutputs } = await import('/src/store/index.ts')
      useStore.getState().setDetailTaskId(null)
      await editOutputs(useStore.getState().tasks.find((t) => t.id === ${JSON.stringify(ids.runningDemo)}))
      useStore.setState({ prompt: ${JSON.stringify(localeCopy.batchSelectPrompt)}, selectedTaskIds: [], toast: null })
    })()`)
    await sleep(500)
    await waitPageReady(cdp)
    await blurAll(cdp)

    const dragCoords = await cdp.eval(`(() => {
      const c1 = document.querySelector('[data-task-id=${JSON.stringify(ids.marqueeStart)}]')?.getBoundingClientRect()
      const c2 = document.querySelector('[data-task-id=${JSON.stringify(ids.marqueeEnd)}]')?.getBoundingClientRect()
      if (!c1 || !c2) throw new Error('Missing marquee target cards')
      return {
        startX: Math.round(c1.left + c1.width * 0.68),
        startY: Math.round(c1.bottom + 36),
        endX: Math.round(c2.left + c2.width * 0.42),
        endY: Math.round(c2.top + c2.height * 0.52),
      }
    })()`)

    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragCoords.startX, y: dragCoords.startY })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragCoords.startX, y: dragCoords.startY, button: 'left', buttons: 1, clickCount: 1 })
    for (let i = 1; i <= 8; i++) {
      const x = Math.round(dragCoords.startX + ((dragCoords.endX - dragCoords.startX) * i) / 8)
      const y = Math.round(dragCoords.startY + ((dragCoords.endY - dragCoords.startY) * i) / 8)
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
      await sleep(25)
    }
    await sleep(250)
    await cdp.screenshotJpeg(path.join(OUT_DIR, `example_pc_3${suffix}`))
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragCoords.endX, y: dragCoords.endY, button: 'left', buttons: 0, clickCount: 1 })
    await sleep(100)

    // 4. 桌面端 Agent 模式
    await cdp.eval(`(async () => {
      const { useStore } = await import('/src/store/index.ts')
      useStore.getState().setSettings({ activeProfileId: 'default-openai' })
      useStore.setState({
        tasks: structuredClone(window.__allDemoTasks),
        prompt: '',
        inputImages: [],
        selectedTaskIds: [],
        toast: null,
        appMode: 'agent',
        activeAgentConversationId: ${JSON.stringify(ids.agentConversation)},
      })
    })()`)
    await sleep(600)
    await waitPageReady(cdp)
    await cdp.eval(`(() => {
      for (const el of document.querySelectorAll('div, main')) {
        const style = getComputedStyle(el)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 50) el.scrollTop = 0
      }
      window.scrollTo(0, 0)
    })()`)
    await sleep(350)
    await blurAll(cdp)
    await cdp.screenshotJpeg(path.join(OUT_DIR, `example_pc_4${suffix}`))

    // 切换至移动端视口
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true })",
    })
    await cdp.send('Emulation.setDeviceMetricsOverride', MOBILE_VIEWPORT)
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: MOBILE_UA, platform: 'Android', acceptLanguage: isEn ? 'en-US,en' : 'zh-CN,zh' })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

    loadPromise = cdp.waitForEvent('Page.loadEventFired')
    await cdp.send('Page.reload', { ignoreCache: true })
    await loadPromise
    await sleep(700)
    await waitPageReady(cdp)

    // 5. 移动端主界面
    await cdp.eval(`(async () => {
      const { useStore } = await import('/src/store/index.ts')
      const s = useStore.getState()
      const galleryTasks = s.tasks.filter((t) => t.sourceMode !== 'agent' && !t.agentConversationId)
      s.setSettings({
        activeProfileId: 'gpt_image_playground-default-openai',
        apiKey: 'sk-demo-placeholder',
        profiles: s.settings.profiles.map((p) => ({ ...p, apiKey: 'sk-demo-placeholder' })),
      })
      useStore.setState({
        tasks: galleryTasks,
        appMode: 'gallery',
        prompt: '',
        inputImages: [],
        selectedTaskIds: [],
        toast: null,
        params: { ...s.params, size: 'auto', quality: 'auto', output_format: 'png', background: 'auto', transparent_output: false, moderation: 'auto', n: 1 },
      })
    })()`)
    await sleep(400)
    await waitPageReady(cdp)
    await cdp.eval(`(async () => {
      const { getPageScroller, getPageScrollTop } = await import('/src/lib/pageScroll.ts')
      const card = document.querySelector('[data-task-id=${JSON.stringify(ids.mobileTop)}]')
      const header = document.querySelector('header')
      if (!card) return
      const scroller = getPageScroller()
      const headerBottom = header ? header.getBoundingClientRect().bottom : 112
      const targetTop = getPageScrollTop() + (card.getBoundingClientRect().top - (headerBottom + 10))
      const setTop = (y) => scroller instanceof Window ? scroller.scrollTo(0, y) : (scroller.scrollTop = y)
      setTop(targetTop + 20)
      await new Promise((r) => setTimeout(r, 80))
      setTop(targetTop)
    })()`)
    await sleep(450)
    await waitPageReady(cdp)
    await blurAll(cdp)
    await cdp.screenshotJpeg(path.join(OUT_DIR, `example_mb_1${suffix}`))

    // 6. 移动端侧滑多选
    await cdp.eval(`(async () => {
      const { useStore } = await import('/src/store/index.ts')
      const s = useStore.getState()
      useStore.setState({
        tasks: s.tasks.map((t) => t.id === ${JSON.stringify(ids.mobileSwipeTarget)} ? { ...t, isFavorite: true } : t),
        selectedTaskIds: [],
        toast: null,
      })
      document.querySelector('.w-10.h-1.rounded-full')?.parentElement?.click()
    })()`)
    await sleep(450)
    await cdp.eval(`(async () => {
      const { getPageScroller, getPageScrollTop } = await import('/src/lib/pageScroll.ts')
      const card = document.querySelector('[data-task-id=${JSON.stringify(ids.mobileSwipeAnchor)}]')
      const header = document.querySelector('header')
      if (!card) return
      const scroller = getPageScroller()
      const headerBottom = header ? header.getBoundingClientRect().bottom : 112
      const targetTop = getPageScrollTop() + (card.getBoundingClientRect().top - (headerBottom + 96))
      const setTop = (y) => scroller instanceof Window ? scroller.scrollTo(0, y) : (scroller.scrollTop = y)
      setTop(targetTop + 24)
      await new Promise((r) => setTimeout(r, 100))
      setTop(targetTop)
    })()`)
    await sleep(500)
    await waitPageReady(cdp)
    await blurAll(cdp)

    const swipeCoords = await cdp.eval(`(() => {
      const card = document.querySelector('[data-task-id=${JSON.stringify(ids.mobileSwipeTarget)}]')?.getBoundingClientRect()
      if (!card) throw new Error('Missing mobile swipe card')
      return {
        startX: Math.round(card.left + card.width * 0.72),
        endX: Math.round(card.left + card.width * 0.72 - 68),
        y: Math.round(card.top + card.height * 0.5),
      }
    })()`)

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: swipeCoords.startX, y: swipeCoords.y, id: 1 }] })
    for (let i = 1; i <= 8; i++) {
      const x = Math.round(swipeCoords.startX + ((swipeCoords.endX - swipeCoords.startX) * i) / 8)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: swipeCoords.y, id: 1 }] })
      await sleep(25)
    }
    await sleep(250)
    await cdp.screenshotJpeg(path.join(OUT_DIR, `example_mb_2${suffix}`))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  } finally {
    try { await cdp.send('Browser.close') } catch {}
    cdp.close()
    try { proc.kill() } catch {}
    await sleep(300)
    removeDirSafe(profileDir)
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const copy = JSON.parse(fs.readFileSync(COPY_FILE, 'utf8'))
  const imageModel = args.imageModel || copy.models.image
  const textModel = args.textModel || copy.models.text
  const browserPath = findBrowser(args.browser)
  const locales = args.locale === 'all' ? ['zh-CN', 'en'] : [args.locale]
  const dismissedAnnouncements = loadAnnouncementIds()
  const fixtureEntries = loadFixtureEntries()

  fs.mkdirSync(OUT_DIR, { recursive: true })
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-image-screenshots-'))

  let viteProc = null
  let zipServer = null
  try {
    let appUrl = args.url
    if (!appUrl) {
      const started = await startViteServer()
      viteProc = started.proc
      appUrl = started.url
    }

    const startedZip = await startZipServer(tempDir)
    zipServer = startedZip.server

    for (let i = 0; i < locales.length; i++) {
      const locale = locales[i]
      const zipFileName = `demo-${locale}.zip`
      buildLocalizedZip(fixtureEntries, path.join(tempDir, zipFileName), locale, copy, imageModel, textModel)
      await captureLocale({
        locale,
        appUrl,
        zipPort: startedZip.port,
        zipFileName,
        browserPath,
        debugPort: 9240 + i,
        tempDir,
        copy,
        dismissedAnnouncements,
      })
    }
  } finally {
    zipServer?.close()
    try { viteProc?.kill() } catch {}
    await sleep(300)
    removeDirSafe(tempDir)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
