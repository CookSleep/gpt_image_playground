## v0.10.3（2026-12-15）

### 新增

- Seedream 5.5 放开总像素上限至 8,294,400（1:1 最高 2880×2880，16:9 最高 3840×2160），并在尺寸选择中新增 4K 快捷档位；选择具体比例时按对应像素宽高发送，自动比例模式下因上游接口不支持 4K 档位而置灰提示，切回自动比例时自动回退至 2K。

### 修复

- 修复触屏设备上轻点尺寸弹窗中的禁用按钮时，提示气泡容易立即消失且关闭后状态未重置的问题。
- 修复 Seedream 模式下通过 CLI 仅修改 `aspect_ratio` 时未同步更新已保存 `size` 的问题。

---

## v0.10.3 (2026-12-15)

### Added

- Raised the Seedream 5.5 total pixel limit to 8,294,400 (up to 2880×2880 at 1:1 and 3840×2160 at 16:9) and added a 4K resolution tier in the size picker; selecting a specific aspect ratio sends the computed pixel dimensions, while auto aspect ratio disables 4K with a tooltip and falls back to 2K when switching back.

### Fixed

- Fixed an issue on touch devices where tapping a disabled button in the size picker could dismiss its tooltip immediately or fail to reset tooltip state after closing.
- Fixed an issue where updating only `aspect_ratio` for Seedream via the CLI did not sync the saved `size` parameter.
