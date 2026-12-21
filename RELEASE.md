## v0.10.6（2026-12-21）

### 变更

- 提取公共的截断文本气泡组件并复用到设置中的 Skill 路径等位置，文本未截断时不再弹出多余气泡。

### 修复

- 修复手机横屏或矮屏视口下编辑历史树被预览区挤出可视区域的问题，现在可纵向滚动完整查看与切换历史节点。
- 修复极窄屏幕下编辑历史预览底部模型名被压缩至不可见、参考图胶囊与详情按钮重叠的问题。
- 修复截断文本气泡展开后再次点击未能收起，以及打开编辑历史弹窗时底层详情气泡可能残留的问题。
- 修复长文本气泡在上下空间均不足时容易超出视口底部的问题，改为优先向空间更大的一侧展开并保持在视口范围内。

---

## v0.10.6 (2026-12-21)

### Changed

- Extracted a shared truncated-text tooltip component and reused it for the Skill path in Settings so tooltips only appear when text is actually truncated.

### Fixed

- Fixed an issue where the edit history tree could be pushed out of view on mobile landscape or short viewports by enabling vertical scrolling to browse and switch nodes.
- Fixed an issue on narrow mobile screens where the model name in the edit history preview footer collapsed and the reference badge overlapped the details button.
- Fixed tooltips staying open when tapping truncated text again or lingering above the edit history modal when opened from task details.
- Fixed long-text tooltips overflowing past the bottom of the viewport by preferring the side with more space and clamping the vertical position within viewport bounds.
