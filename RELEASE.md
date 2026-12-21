## v0.10.7（2026-12-22）

### 变更

- 统一全站提示气泡交互规范：有主操作的按钮、链接与卡片内文本保持悬停或触屏长按查看提示；说明图标、实际参数徽章、解释禁用原因的控件以及无点击操作的静态截断文本统一支持点击与长按展开，长按触发时长统一为 500ms。
- 统一底层提示气泡实现并移除旧的输入栏提示封装，同时为更新弹窗的状态文字补充截断气泡提示。

### 修复

- 修复输入栏禁用提交按钮、添加图片、清空提示词与展开输入框按钮缺少触屏查看提示或键盘聚焦支持的问题。
- 修复输入栏参数提示、实际参数徽章与尺寸修正图标在点击外部关闭气泡后，再次点击无法重新弹出的问题。
- 修复尺寸弹窗的禁用选项在触屏滑动松手时误弹提示，以及任务卡片内点击实际参数徽章会误打开详情弹窗的问题。

---

## v0.10.7 (2026-12-22)

### Changed

- Unified tooltip interaction across the app: controls with primary actions keep hover and touch long-press tooltips, while info icons, actual-value badges, disabled controls explaining why they are unavailable, and static non-clickable truncated text support both click/tap and long-press, with a consistent 500ms long-press delay.
- Consolidated underlying tooltip logic and removed legacy input-bar tooltip wrappers, and replaced the native `title` attribute on the update modal status label with the shared truncated-text tooltip.

### Fixed

- Fixed the disabled submit button, add-image button, clear-prompt button, and expand-input button in the input bar missing touch or keyboard focus tooltip support.
- Fixed tooltips on input parameter hints, actual-value badges, and the clamped-size info icon failing to reopen after being dismissed by clicking or tapping outside.
- Fixed disabled options in the size picker falsely showing tooltips after scrolling on touch screens, and fixed clicking an actual-value badge on a task card unintentionally opening the task detail modal.
