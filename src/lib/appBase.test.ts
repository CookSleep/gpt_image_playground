// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { getAppBase } from './appBase'

afterEach(() => {
  delete document.documentElement.dataset.entryLocale
  history.replaceState(null, '', '/')
  vi.unstubAllEnvs()
})

it.each(['/', '/gpt_image_playground/'])('resolves English entry URLs under %s', (base) => {
  document.documentElement.dataset.entryLocale = 'en'
  for (const path of ['en', 'en/', 'en/index.html']) {
    history.replaceState(null, '', `${base}${path}?test=1#section`)
    expect(getAppBase()).toBe(location.origin + base)
  }
})

it('keeps the configured base for the default entry even in a directory named en', () => {
  vi.stubEnv('BASE_URL', './')
  history.replaceState(null, '', '/en/index.html')
  expect(getAppBase()).toBe(`${location.origin}/en/`)
})
