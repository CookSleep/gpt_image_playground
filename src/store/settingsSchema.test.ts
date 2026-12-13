import { describe, expect, it } from 'vitest'
import {
  APP_SETTINGS_SCOPE,
  DEFAULT_SETTINGS,
  LOCAL_ONLY_SETTING_KEYS,
  normalizeSettings,
  SYNC_PREFERENCE_SETTING_KEYS,
} from './settingsSchema'

describe('settingsSchema showTaskNavigationBar', () => {
  it('defaults showTaskNavigationBar to true and normalizes invalid values', () => {
    expect(DEFAULT_SETTINGS.showTaskNavigationBar).toBe(true)
    expect(normalizeSettings({}).showTaskNavigationBar).toBe(true)
    expect(normalizeSettings({ showTaskNavigationBar: false }).showTaskNavigationBar).toBe(false)
    expect(normalizeSettings({ showTaskNavigationBar: true }).showTaskNavigationBar).toBe(true)
    expect(normalizeSettings({ showTaskNavigationBar: 'false' as unknown as boolean }).showTaskNavigationBar).toBe(true)
  })

  it('classifies showTaskNavigationBar as a synced preference', () => {
    expect(APP_SETTINGS_SCOPE.showTaskNavigationBar).toBe('sync')
    expect(SYNC_PREFERENCE_SETTING_KEYS).toContain('showTaskNavigationBar')
    expect(LOCAL_ONLY_SETTING_KEYS).not.toContain('showTaskNavigationBar')
  })
})
