---
name: readme-screenshots
description: >-
  Generate or refresh unified desktop and mobile README preview screenshots
  (Chinese and English) for GPT Image Playground using the bundled demo
  fixture. Use when updating README screenshots, switching demo models, or
  capturing updated UI after visual changes.
---

# README Preview Screenshots

生成 `README.md` 与 `README.en.md` 使用的中英文界面预览截图（输出至 `docs/images/`，共 12 张）：

- **桌面端**（`example_pc_1..4`）：`1600×800` @ `2x` → `3200×1600`
- **移动端**（`example_mb_1..2`）：`390×812` @ `3x` → `1170×2436`

内置脱敏素材位于 [resources/demo-fixture/](./resources/demo-fixture/)，文案与默认模型配置位于 [references/demo-copy.json](./references/demo-copy.json)。脚本会自动以本地内置字体启动临时 Vite 服务并驱动无头 Chrome / Edge 截屏，结束后清理临时文件。

## 用法

在仓库根目录运行：

```bash
node .agents/skills/readme-screenshots/scripts/capture-readme-screenshots.mjs
```

常用参数：

- `--locale <all|zh-CN|en>`：生成语言范围（默认 `all`）
- `--image-model <id>`：画廊展示模型（默认取 `demo-copy.json`）
- `--text-model <id>`：Agent 展示模型（默认取 `demo-copy.json`）
- `--url <url>`：复用已运行的 Vite 开发服务器
- `--browser <path>`：手动指定 Chrome / Edge 路径

生成后目视检查 `docs/images/example_*.jpg` 与 `docs/images/example_*.en.jpg` 的布局、文案与尺寸是否正常。
