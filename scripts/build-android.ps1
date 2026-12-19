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

if ($buildType -eq '2' -and (-not $env:TAURI_ANDROID_KEYSTORE -or (Read-Host 'Update saved signing settings? [y/N]') -match '^(y|yes)$')) {
  $keystore = Read-Host 'Keystore file path'
  if (-not (Test-Path -LiteralPath $keystore -PathType Leaf)) { throw 'The keystore file was not found.' }
  $env:TAURI_ANDROID_KEYSTORE = (Resolve-Path -LiteralPath $keystore).Path
  $env:TAURI_ANDROID_KEY_ALIAS = Read-Host 'Key alias'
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
Write-Host 'APK build completed.'
