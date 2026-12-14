## v0.10.2（2026-12-14）

### 变更

- 设置页桌面端侧栏宽度改为按当前语言最长标签自适应，收紧中文界面下的多余留白，并在切换标签时保持侧栏宽度稳定不抖动。
- 精简云同步基线升级与预置配置回退、Google 流式断流兜底及全屏预览焦点相关的内部实现。

### 修复

- 修复触屏设备上点击外部关闭气泡提示后，多处界面提示需再次触发两次才能重新显示的问题。
- 修复自定义服务商仅排除个别压缩率值时，参数提示气泡与 CLI 参数查询展开过多离散数值的问题。

---

## v0.10.2 (2026-12-14)

### Changed

- Changed the desktop settings sidebar to adapt its width to the longest tab label in the current language, reducing excess whitespace in Chinese while keeping the sidebar width stable when switching tabs.
- Simplified internal implementations for cloud sync baseline upgrades and preset fallbacks, Google stream interruption handling, and lightbox focus management.

### Fixed

- Fixed an issue on touch devices where dismissing a tooltip by tapping outside required two attempts to show it again across multiple UI controls.
- Fixed an issue where excluding individual compression values in a custom provider could expand excessively long discrete value lists in parameter tooltips and CLI parameter queries.
