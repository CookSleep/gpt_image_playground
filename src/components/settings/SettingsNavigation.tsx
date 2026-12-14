import type { SettingsTab } from '../../store'
import { isTauri } from '../../lib/platform'
import { CloudSyncIcon, DatabaseIcon, InfoCircleIcon, SparklesIcon } from '../icons'
import { t, useLanguage } from '../../lib/i18n'

const SETTINGS_TABS = [
  {
    id: 'api', label: () => t('settingsNavigation.apiConfiguration'),
    icon: (
      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
      </svg>
    ),
  },
  {
    id: 'general', label: () => t('settingsNavigation.preferences'),
    icon: (
      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6l4 2m6-2a10 10 0 11-20 0 10 10 0 0120 0z" />
      </svg>
    ),
  },
  {
    id: 'appearance', label: () => t('settingsNavigation.appearance'),
    icon: (
      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 012.828 0l2.829 2.829a2 2 0 010 2.828l-8.486 8.485M7 17h.01" />
      </svg>
    ),
  },
  {
    id: 'agent', label: () => t('settingsNavigation.agentConfiguration'),
    icon: (
      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8V4H8" />
        <rect width="16" height="12" x="4" y="8" rx="2" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2 14h2M20 14h2M15 13v2M9 13v2" />
      </svg>
    ),
  },
  {
    id: 'skill', label: () => t('settingsNavigation.skill'),
    icon: (
      <SparklesIcon className="w-4 h-4 shrink-0" />
    ),
  },
  {
    id: 'sync', label: () => t('common.cloudSync'),
    icon: (
      <CloudSyncIcon className="w-4 h-4 shrink-0" />
    ),
  },
  {
    id: 'data', label: () => t('settingsNavigation.dataManagement'),
    icon: <DatabaseIcon className="w-4 h-4 shrink-0" />,
  },
  {
    id: 'about', label: () => t('settingsNavigation.about'),
    icon: <InfoCircleIcon className="w-4 h-4 shrink-0" />,
  },
] as const

interface SettingsNavigationProps {
  activeTab: SettingsTab
  onChange: (tab: SettingsTab) => void
}

export default function SettingsNavigation({ activeTab, onChange }: SettingsNavigationProps) {
  useLanguage()
  return (
    <div className="w-full sm:w-max sm:min-w-40 sm:max-w-64 shrink-0 flex flex-col border-b sm:border-b-0 sm:border-r border-line bg-fill-subtle">
      <nav className="flex-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto custom-scrollbar p-3 space-x-1 sm:space-x-0 sm:space-y-1 flex sm:flex-col">
        {SETTINGS_TABS.filter((tab) => tab.id !== 'skill' || isTauri).map((tab) => {
          const label = tab.label()
          return (
            <button
              key={tab.id}
              onClick={() => onChange(tab.id)}
              className={`whitespace-nowrap flex-shrink-0 flex items-center gap-2.5 px-3 py-2.5 text-sm rounded-xl transition-colors ${activeTab === tab.id ? 'raised text-tone-blue font-medium' : 'text-fg-secondary hover:bg-fill'}`}
            >
              {tab.icon}
              <span className="grid min-w-0 text-left">
                <span className="col-start-1 row-start-1 truncate">{label}</span>
                <span
                  aria-hidden="true"
                  data-sizer={label}
                  className="invisible col-start-1 row-start-1 h-0 overflow-hidden font-medium after:content-[attr(data-sizer)]"
                />
              </span>
            </button>
          )
        })}
      </nav>
    </div>
  )
}
