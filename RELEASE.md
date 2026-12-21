## v0.10.4（2026-12-21）

### 新增

- 任务详情页新增图片编辑历史树与独立预览弹窗（PR #187）。
  - 已完成任务的图片存在上游编辑来源或下游衍生编辑（包含有后续编辑的源图）时，在任务详情中展示「编辑历史」入口并统计版本与分支数量，隐私模式下自动过滤隐藏任务。
  - 点击入口打开独立弹窗，桌面端采用左览右树布局、移动端采用上览下树布局，以圆角层级连线树展示完整修改链路并高亮当前预览路径；同一批量任务的多张输出图横向合并在同一个节点卡片内。
  - 弹窗内点选任意节点或批量缩略图仅切换当前预览，避免误触跳转；预览区复用任务详情的图片舞台，支持比例与尺寸角标、多图翻页双向联动、下载单图与下载全部、点击开灯箱及右键菜单，确认后可一键跳转到对应任务详情与输出位置。
- 「设置 → 习惯配置」新增「在输入框模型列表中显示全部配置」开关（PR #188）。
  - 开启后，首页输入框的模型列表会直接显示所有 API 配置及其模型，无需在各配置中逐一勾选展示；该偏好同步支持备份导入、云同步以及桌面客户端 CLI 与内置 Skill。
  - 同步优化首页模型下拉列表的键盘交互，按 `Escape` 关闭或选定模型后会自动将焦点归还触发按钮。

### 贡献

- @volker-fr 通过 PR #187 贡献了图片编辑历史树功能的基础实现，特此感谢。
- @volker-fr 通过 PR #188 贡献了首页输入框模型列表快速切换全部配置的方案，特此感谢。

---

## v0.10.4 (2026-12-21)

### Added

- Added an image edit history tree and dedicated preview modal to task details (PR #187).
  - When a completed image has upstream edits or downstream derived edits (including source images with follow-up edits), task details display an “Edit history” entry summarizing version and branch counts while respecting privacy mode filtering.
  - Opening the entry launches a standalone modal (split preview and tree on desktop, stacked preview and vertical tree on mobile) that renders the full edit lineage with rounded branch connectors, highlights the active preview path, and groups multi-output batch results horizontally within a single node card.
  - Selecting any node or batch thumbnail switches the preview in place without accidental navigation; the preview pane shares the task detail image stage with aspect ratio and size badges, synced multi-image pagination, single and batch download buttons, click-to-lightbox, and context menu support, plus a button to jump directly to the corresponding task details and output slot.
- Added a “Show all configurations in the model picker” toggle in “Settings → Preferences” (PR #188).
  - When enabled, the home screen model picker lists all API configurations and their models without having to opt in each configuration individually; the preference also works with backups, cloud sync, desktop CLI settings, and bundled Skills.
  - Improved keyboard handling in the home screen model picker so pressing `Escape` or selecting a model returns focus cleanly to the trigger button.

### Contributors

- Thanks to @volker-fr for contributing the initial image edit tree implementation in PR #187.
- Thanks to @volker-fr for contributing the proposal to switch across all configurations from the home model picker in PR #188.
