## v0.10.3（2026-12-17）

### 新增

- Seedream 5.5 放开总像素上限至 8,294,400（1:1 最高 2880×2880，16:9 最高 3840×2160），并在尺寸选择中新增 4K 快捷档位；选择具体比例时按对应像素宽高发送，自动比例模式下因上游接口不支持 4K 档位而置灰提示，切回自动比例时自动回退至 2K。
- 「sub2api（异步）」新增支持 Grok 图像模型（如 Grok Imagine Image 2.0），文生图与参考图编辑均通过异步 JSON 接口提交，支持比例、分辨率与质量参数，默认以 JPEG 输出，并在开启本地透明背景时自动读取原图后输出 PNG。
- 网页版新增 `/en/` 英文静态入口，并补全中英文页面的 SEO 元数据、社交分享预览图、`robots.txt` 与站点地图；语言设为自动时，访问 `/en/` 默认以英文界面加载。

### 修复

- 修复触屏设备上轻点尺寸弹窗中的禁用按钮时，提示气泡容易立即消失且关闭后状态未重置的问题。
- 修复 Seedream 模式下通过 CLI 仅修改 `aspect_ratio` 时未同步更新已保存 `size` 的问题。
- 修复获取模型列表时未按当前环境代理状态与供应商代理能力统一判断，导致部分配置下误走或绕过 `/api-proxy/` 代理的问题。

---

## v0.10.3 (2026-12-17)

### Added

- Raised the Seedream 5.5 total pixel limit to 8,294,400 (up to 2880×2880 at 1:1 and 3840×2160 at 16:9) and added a 4K resolution tier in the size picker; selecting a specific aspect ratio sends the computed pixel dimensions, while auto aspect ratio disables 4K with a tooltip and falls back to 2K when switching back.
- Added Grok image model support (such as Grok Imagine Image 2.0) to “sub2api (async)”, submitting both generation and reference-image edits via async JSON requests with aspect ratio, resolution, and quality parameters, outputting JPEG by default and decoding the source image before saving PNG when local transparent background is enabled.
- Added a dedicated `/en/` English web entry point along with bilingual SEO metadata, social preview images, `robots.txt`, and a sitemap; when language is set to auto, visiting `/en/` loads the interface in English by default.

### Fixed

- Fixed an issue on touch devices where tapping a disabled button in the size picker could dismiss its tooltip immediately or fail to reset tooltip state after closing.
- Fixed an issue where updating only `aspect_ratio` for Seedream via the CLI did not sync the saved `size` parameter.
- Fixed an issue where fetching model lists did not consistently respect environment proxy availability, locked proxy settings, or provider proxy support, which could misroute or bypass `/api-proxy/`.
