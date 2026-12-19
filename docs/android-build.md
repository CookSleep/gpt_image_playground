# Android APK 构建

项目可通过 Tauri 生成 Android APK。当前已验证 arm64 调试包，尚未配置 Android 商店发布签名。

## 环境

- Node.js 与 npm
- Rust 工具链及 `aarch64-linux-android` 目标
- JDK 17
- Android SDK Platform 37、Build Tools、Platform Tools 与 NDK

Windows PowerShell 环境示例：

```powershell
$env:ANDROID_HOME = 'D:\Tools\AndroidSDK'
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\28.2.13676358"
rustup target add aarch64-linux-android
```

安装项目依赖后，生成的 Gradle 项目位于 `src-tauri/gen/android`。首次设置或 Tauri 配置变化时运行：

```powershell
npm install
npm run tauri -- android init
```

构建脚本会读取并更新仓库根目录的 `.env.android.local`，保存 Android SDK、NDK、Java、Gradle 用户目录以及签名配置。首次运行时会询问缺少的路径。正式版可以输入已有 keystore 路径，也可以留空让 `keytool` 自动在 `.android/` 中生成 keystore。生成时 `keytool` 会安全地交互询问密码，脚本随后将密码写入本地配置以便复用。已有签名配置可直接复用，也可以选择更新。

也可以手动创建签名密钥，命令会交互询问密码：

```powershell
keytool -genkeypair -v -keystore "$env:USERPROFILE\gpt-image-playground-release.jks" `
  -alias gpt-image-playground -keyalg RSA -keysize 2048 -validity 10000
```

`.env.android.local` 和 `.android/` 已被 Git 忽略，密码以明文保存在本机文件中。请妥善保管 keystore 和该配置文件，不要提交或分享。自动生成的 keystore 需要长期保留，后续版本必须使用同一个 keystore 才能覆盖安装和发布更新。

## 构建 APK

推荐运行 `scripts/build-android.bat`，交互选择 Debug 或 Release。macOS、Linux 和 Git Bash 可运行 `bash scripts/build-android.sh`。配置会保存在 `.env.android.local`。Release 模式会用 Android SDK 的 `apksigner` 签名并验证 APK。

也可以直接构建 Debug APK：

```powershell
npm run tauri -- android build --debug --apk --target aarch64
```

`--target aarch64` 构建 arm64 设备可用的 Debug APK。Release 脚本会在 Gradle 生成未签名 APK 后签名，并输出版本化 APK：

```text
src-tauri/gen/android/app/build/outputs/apk/universal/release/GPT-Image-Playground-android-arm64-v0.10.3.apk
```

Debug APK 产物路径为：

```text
src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

可连接 Android 设备或启动模拟器后安装：

```powershell
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r `
  'src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk'
```

构建命令会先运行 `npm run build`。`src-tauri/gen/android` 中的 Gradle 项目配置需要纳入版本控制，SDK 路径、Gradle 缓存和构建产物留在本机。

## 当前限制

- 当前验证的是调试 APK，体积约 151 MB，未配置发布密钥或商店发布流程。
- APK 仅包含 arm64 Rust 库，适用于 arm64 Android 设备。
- Android 文件夹选择暂不可用。生成图片保存到应用私有存储目录。
- 模拟器验证覆盖了应用启动和参数菜单显示。调用远程图像服务仍需设备具备可用网络和服务商 API 配置。
