## v0.10.0（2026-12-13）

### 新增

- 新增中英文双语本地化支持（PR #182）。
  - 首次使用根据浏览器或系统语言自动切换简体中文与英文，可在「设置 → 外观配置」中手动切换，语言偏好随备份与云同步迁移。
  - 完整覆盖画廊、Agent 工作区、参数栏、参考图引用标签（`@图1` / `@Image 1`）、全部设置页、弹窗与运行时报错、公告卡片、应用内更新日志、自定义服务商「复制生成提示词」与默认模板，并同步提供英文文档与预览截图。
  - Windows 桌面客户端同步支持英文界面，覆盖 NSIS 安装与卸载向导、原生对话框、CLI 帮助输出、客户端报错以及随语言自动更新的英文 Skill。
- 任务详情与全屏预览新增底部跨任务切换条与快捷键支持（PR #183）。
  - 在画廊中打开任意状态任务（含已完成、失败与生成中任务）详情后，可通过底部切换条或键盘 `←` / `→` 在当前筛选结果间循环切换，同时保留图片区内的组内翻页。
  - 在全屏预览中顶部继续显示组内页码与左右切图，底部提供跨任务切换条并支持 `Ctrl` / `Shift` 加方向键跨任务浏览有图结果，切图与切任务均实时同步底层详情。
  - Agent 模式仅在当前单个回合的多任务间切换；可在「设置 → 习惯配置」中随时关闭跨任务切换条，该偏好随备份与云同步迁移。

### 修复

- 修复在初始默认配置下仅导入服务商或配置列表（不含偏好设置）时可能重置本机外观与偏好设置的问题。

### 贡献

- @volker-fr 通过 PR #182 贡献了英文界面与 i18next 国际化基础实现，特此感谢。
- @volker-fr 通过 PR #183 贡献了跨批次画廊浏览方案，特此感谢。

---

## v0.10.0 (2026-12-13)

### Added

- Added bilingual Chinese and English localization support (PR #182).
  - Automatically matches your browser or system language on first launch, with manual switching in “Settings → Appearance” and migration via backups and cloud sync.
  - Covers Gallery, Agent workspace, parameter controls, reference image mention tags (`@Image 1`), all settings tabs, dialogs, runtime error messages, announcement cards, in-app release notes, custom provider “Copy generation prompt” and default JSON template, plus English docs and localized preview screenshots.
  - Localized the Windows desktop app, including the NSIS installer/uninstaller, native dialogs, CLI help output, desktop errors, and a bundled English Skill that updates automatically when starting up or switching languages.
- Added a bottom task switcher bar and keyboard shortcuts to task details and full-screen previews (PR #183).
  - When opening any task from the Gallery (including completed, failed, and running tasks), use the bottom switcher bar or the left and right arrow keys to cycle through filtered results while keeping in-task image pagination.
  - In full-screen previews, in-group navigation stays at the top and sides while the bottom switcher bar and `Ctrl` / `Shift` with arrow keys cycle across tasks with images, staying in sync with the underlying task details.
  - Agent mode limits switching to tasks within the same turn. You can turn off the switcher bar in “Settings → Preferences”, and this preference migrates with backups and cloud sync.

### Fixed

- Fixed an issue where importing providers or profiles without preferences on an initial default setup could reset local appearance and preference settings.

### Contributors

- Thanks to @volker-fr for contributing the English UI and i18next localization foundation in PR #182.
- Thanks to @volker-fr for contributing the cross-batch gallery browsing proposal in PR #183.
