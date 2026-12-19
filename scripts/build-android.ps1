$ErrorActionPreference = 'Stop'

Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
$envFile = Join-Path (Get-Location) '.env.android.local'
$configKeys = @(
  'ANDROID_HOME', 'NDK_HOME', 'JAVA_HOME', 'GRADLE_USER_HOME',
  'TAURI_ANDROID_KEYSTORE', 'TAURI_ANDROID_KEYSTORE_PASSWORD', 'TAURI_ANDROID_KEY_ALIAS', 'TAURI_ANDROID_KEY_PASSWORD'
)

if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile) {
    if ($line -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$' -and $Matches[1] -in $configKeys) {
      Set-Item "Env:$($Matches[1])" $Matches[2]
    }
  }
}

if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = Read-Host 'Android SDK path' }
if (-not $env:NDK_HOME) { $env:NDK_HOME = Read-Host 'Android NDK path' }
if (-not $env:JAVA_HOME) {
  $java = Get-Command java.exe -ErrorAction SilentlyContinue
  if ($java) { $env:JAVA_HOME = Split-Path (Split-Path $java.Source -Parent) -Parent }
}
if (-not $env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME = Read-Host 'Gradle user directory (press Enter for default)' }
if (-not (Test-Path -LiteralPath $env:ANDROID_HOME -PathType Container)) { throw 'The Android SDK directory was not found.' }
if (-not (Test-Path -LiteralPath $env:NDK_HOME -PathType Container)) { throw 'The Android NDK directory was not found.' }
if ($env:JAVA_HOME -and -not (Test-Path -LiteralPath $env:JAVA_HOME -PathType Container)) { throw 'The JDK directory was not found.' }

Write-Host 'Android build type'
Write-Host '1. Debug'
Write-Host '2. Release'
$buildType = Read-Host 'Choose 1 or 2'
if ($buildType -notin @('1', '2')) { throw 'Choose 1 for Debug or 2 for Release.' }

if ($buildType -eq '2' -and (-not $env:TAURI_ANDROID_KEYSTORE -or -not (Test-Path -LiteralPath $env:TAURI_ANDROID_KEYSTORE -PathType Leaf) -or (Read-Host 'Update saved signing settings? [y/N]') -match '^(y|yes)$')) {
  $keystore = Read-Host 'Keystore file path (press Enter to generate one)'
  $env:TAURI_ANDROID_KEY_ALIAS = Read-Host 'Key alias'
  if (-not $env:TAURI_ANDROID_KEY_ALIAS) { throw 'Key alias is required.' }

  if ($keystore) {
    if (-not (Test-Path -LiteralPath $keystore -PathType Leaf)) { throw 'The keystore file was not found.' }
    $env:TAURI_ANDROID_KEYSTORE = (Resolve-Path -LiteralPath $keystore).Path
  } else {
    $keystoreDir = Join-Path (Get-Location) '.android'
    New-Item -ItemType Directory -Path $keystoreDir -Force | Out-Null
    $env:TAURI_ANDROID_KEYSTORE = Join-Path $keystoreDir 'gpt-image-playground-release.jks'
    $keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { (Get-Command keytool.exe -ErrorAction Stop).Source }
    & $keytool -genkeypair -keystore $env:TAURI_ANDROID_KEYSTORE -storetype JKS -alias $env:TAURI_ANDROID_KEY_ALIAS -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=GPT Image Playground, OU=Android, O=GPT Image Playground, L=Unknown, ST=Unknown, C=XX'
    if ($LASTEXITCODE -ne 0) { throw 'Failed to generate the Android keystore.' }
  }

  $storePassword = Read-Host 'Keystore password' -AsSecureString
  $keyPassword = Read-Host 'Key password' -AsSecureString
  $storePasswordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($storePassword)
  $keyPasswordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($keyPassword)
  try {
    $env:TAURI_ANDROID_KEYSTORE_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($storePasswordPtr)
    $env:TAURI_ANDROID_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($keyPasswordPtr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($storePasswordPtr)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($keyPasswordPtr)
  }

}

if ($buildType -eq '2' -and (-not $env:TAURI_ANDROID_KEYSTORE_PASSWORD -or -not $env:TAURI_ANDROID_KEY_ALIAS -or -not $env:TAURI_ANDROID_KEY_PASSWORD)) {
  throw 'Saved signing settings are incomplete.'
}
if ($buildType -eq '2' -and -not (Test-Path -LiteralPath $env:TAURI_ANDROID_KEYSTORE -PathType Leaf)) { throw 'The keystore file was not found.' }
if ($buildType -eq '2') { $env:TAURI_ANDROID_KEYSTORE = (Resolve-Path -LiteralPath $env:TAURI_ANDROID_KEYSTORE).Path }

@(
  '# Local Android build settings. Do not commit this file.'
  foreach ($key in $configKeys) {
    if (Test-Path "Env:$key") { "$key=$((Get-Item "Env:$key").Value)" }
  }
) | Set-Content -LiteralPath $envFile -Encoding utf8

$buildArgs = @('run', 'tauri', '--', 'android', 'build', '--apk', '--target', 'aarch64')
if ($buildType -eq '1') { $buildArgs += '--debug' }
& npm.cmd @buildArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($buildType -eq '2') {
  $releaseDir = Join-Path (Get-Location) 'src-tauri/gen/android/app/build/outputs/apk/universal/release'
  $unsignedApk = Join-Path $releaseDir 'app-universal-release-unsigned.apk'
  $version = (Get-Content package.json | ConvertFrom-Json).version
  $signedApk = Join-Path $releaseDir "GPT-Image-Playground-android-arm64-v$version.apk"
  $buildTools = Get-ChildItem (Join-Path $env:ANDROID_HOME 'build-tools') -Directory | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
  $apksigner = Join-Path $buildTools.FullName 'apksigner.bat'
  if (-not (Test-Path -LiteralPath $unsignedApk -PathType Leaf)) { throw 'The unsigned release APK was not found.' }
  & $apksigner sign --ks $env:TAURI_ANDROID_KEYSTORE --ks-type JKS --ks-key-alias $env:TAURI_ANDROID_KEY_ALIAS --ks-pass env:TAURI_ANDROID_KEYSTORE_PASSWORD --key-pass env:TAURI_ANDROID_KEY_PASSWORD --out $signedApk $unsignedApk
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & $apksigner verify --verbose $signedApk
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Write-Host "Signed APK: $signedApk"
  exit 0
}

Write-Host 'Debug APK build completed.'
