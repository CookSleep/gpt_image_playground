# Building the Android APK

The project can produce an Android APK through Tauri. The arm64 debug APK has been verified. Android store signing is not configured.

## Requirements

- Node.js and npm
- Rust toolchain with the `aarch64-linux-android` target
- JDK 17
- Android SDK Platform 37, Build Tools, Platform Tools, and NDK

Example environment setup in Windows PowerShell:

```powershell
$env:ANDROID_HOME = 'D:\Tools\AndroidSDK'
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\28.2.13676358"
rustup target add aarch64-linux-android
```

After installing the project dependencies, the generated Gradle project is located at `src-tauri/gen/android`. Run this during initial setup or after changing the Tauri configuration:

```powershell
npm install
npm run tauri -- android init
```

The build scripts read and update `.env.android.local` at the repository root. They save Android SDK, NDK, Java, Gradle user directory, and signing settings. On the first run they ask for missing paths. For a Release build, enter an existing keystore path or leave it empty to let `keytool` generate one under `.android/`. `keytool` securely prompts for passwords, which the script then saves in the local config for reuse. Saved signing settings can be reused or updated.

Create a signing keystore with the JDK `keytool`. The command prompts for passwords:

```powershell
keytool -genkeypair -v -keystore "$env:USERPROFILE\gpt-image-playground-release.jks" `
  -alias gpt-image-playground -keyalg RSA -keysize 2048 -validity 10000
```

`.env.android.local` and `.android/` are ignored by Git. The configuration stores passwords in plain text on this computer. Keep the keystore and this configuration file private. The generated keystore must be retained for future updates and upgrade installs. Do not commit or share them.

## Build an APK

Run `scripts/build-android.bat` on Windows and choose Debug or Release. On macOS, Linux, or Git Bash, run `bash scripts/build-android.sh`. Settings are saved in `.env.android.local`. Release mode signs and verifies the APK with Android SDK `apksigner`.

You can also build a debug APK directly:

```powershell
npm run tauri -- android build --debug --apk --target aarch64
```

`--target aarch64` builds a Debug APK for arm64 devices. In Release mode, the script signs Gradle's unsigned APK and writes a versioned APK here:

```text
src-tauri/gen/android/app/build/outputs/apk/universal/release/GPT-Image-Playground-android-arm64-v0.10.3.apk
```

The Debug APK output is:

```text
src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

Connect an Android device or start an emulator, then install the APK:

```powershell
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r `
  'src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk'
```

The build command runs `npm run build` first. The Gradle project configuration under `src-tauri/gen/android` is versioned. SDK paths, Gradle caches, and build outputs remain local.

## Current limitations

- The verified artifact is a debug APK, about 151 MB. A release key and app store publishing workflow are not configured.
- The APK includes only the arm64 Rust library and targets arm64 Android devices.
- Android folder selection is not available yet. Generated images are saved in the app's private storage.
- Emulator verification covered app launch and the parameter menu. Calling image services requires network access and a configured provider API.
