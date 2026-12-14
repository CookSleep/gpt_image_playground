## v0.10.1（2026-12-14）

### 修复

- 修复多设备云同步中的若干一致性问题。
  - 修复升级版本新增同步偏好字段后，未修改设置的设备首次同步可能覆盖另一台设备已修改语言、主题等全局偏好的问题。
  - 修复仅切换 Agent 对话分支查看历史记录时，同步可能覆盖另一台设备新增聊天轮次的问题。
  - 修复首次同步时空白默认占位配置可能干扰其他设备已有密钥，以及远端删除最后一个有效配置后未正确移除的问题。
  - 修复本地重新上传相同参考图清除过期来源链接后，再次同步或云端整理快照时旧链接重新恢复的问题。
- 修复导出 ZIP 备份时可能将中断残留的未引用孤立图片一并打包的问题，并优化桌面客户端导出时的图片检索效率。
- 修复 Google 原生接口开启流式预览时，已收到完整最终图片后连接异常中断仍判定任务失败并丢失结果的问题。
- 修复详情弹窗与全屏预览的联动交互及排版问题。
  - 修复从搜索框进入详情再打开全屏预览后焦点退回搜索框导致方向键快捷键失效的问题，并统一将全屏预览接入顶层弹窗层。
  - 修复任务详情页打开图片右键菜单后通过方向键切换任务时菜单未关闭，以及触屏收起全屏图片菜单时可能顺带退出全屏的问题。
  - 修复参考图加载中或加载失败时全屏底部「编辑图片」按钮仍可点击却无响应的问题，以及缺失参考图加载失败后无法关闭预览的问题。
  - 修复手机横屏打开多任务详情弹窗时跨任务导航条挤出底部信息与操作区的问题。
- 修复触屏长按导航提示按钮点外部关闭后无法再次长按弹出提示，以及数字输入框触顶失焦后再次聚焦仍残留旧上限提示的问题。
- 修复英文界面下的数处本地化显示细节，包括 `sub2api (async)` 模型说明残留中文、分享默认或新配置导入后名称变回中文，以及切换语言后「设置 → 关于」已显示的更新检查错误未随之切换的问题。
- 修复自定义供应商仅配置 `excluded` 数值排除规则时 CLI 查询参数未返回离散可选值，以及通过 CLI `profile save` 新建 Responses 模式配置时未默认开启流式传输的问题，并补充 `profile fetch-models --append` 的帮助与 Skill 说明。

---

## v0.10.1 (2026-12-14)

### Fixed

- Fixed several multi-device cloud sync consistency issues.
  - Fixed an issue where upgrading to a version with newly added synced preference fields could cause an unmodified device's first sync to overwrite another device's updated language, theme, or other global preferences.
  - Fixed an issue where simply switching branches to view Agent conversation history could overwrite new chat turns added on another device during sync.
  - Fixed an issue where an empty default placeholder profile on first sync could interfere with another device's saved API key, and where deleting the last active profile remotely failed to remove it on receiving devices.
  - Fixed an issue where locally re-uploading an identical reference image to clear an expired source URL could have the old URL restored on subsequent syncs or after remote snapshot compaction.
- Fixed an issue where exporting a ZIP backup could include unreferenced orphaned images left behind by interrupted operations, and improved image lookup efficiency when exporting in the desktop app.
- Fixed an issue where Google native streaming previews could still fail and discard the final image if the connection dropped after the complete result had already arrived.
- Fixed task detail and full-screen preview interaction and layout issues.
  - Fixed an issue where opening a full-screen preview after searching returned focus to the search box and broke arrow-key navigation, and moved the full-screen preview onto the top dialog layer.
  - Fixed an issue where switching tasks with arrow keys left an open image context menu visible for the previous image, and where dismissing a custom image menu on touch devices could also close the full-screen preview.
  - Fixed an issue where the “Edit image” button remained clickable with no effect while a reference image was loading or failed to load, and where a missing reference image failed to provide a way to close the preview.
  - Fixed an issue where the task switcher bar could push the task info and action buttons out of view in mobile landscape task details.
- Fixed an issue where long-pressing a tooltip button again after tapping outside to dismiss failed to reopen the tooltip, and where a bounded number input retained its upper-limit tooltip after blurring and refocusing.
- Fixed several English localization details, including leftover Chinese text in the `sub2api (async)` model description, shared default or new configurations reverting to Chinese names on import, and previously shown update check errors in “Settings → About” not updating after switching languages.
- Fixed an issue where CLI parameter queries omitted discrete allowed values when custom provider rules only specified `excluded` values, and where creating a Responses profile via `profile save` did not enable image streaming by default; also clarified `profile fetch-models --append` behavior in CLI help and bundled Skills.
