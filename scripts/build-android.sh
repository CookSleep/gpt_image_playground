#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="$repo_root/.env.android.local"
cd "$repo_root"

if [[ -f "$env_file" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == *=* && "$line" != \#* ]] || continue
    key="${line%%=*}"
    value="${line#*=}"
    case "$key" in
      ANDROID_HOME|NDK_HOME|JAVA_HOME|GRADLE_USER_HOME|TAURI_ANDROID_KEYSTORE|TAURI_ANDROID_KEYSTORE_PASSWORD|TAURI_ANDROID_KEY_ALIAS|TAURI_ANDROID_KEY_PASSWORD)
        printf -v "$key" '%s' "$value"
        export "$key"
        ;;
    esac
  done < "$env_file"
fi

if [[ -z "${ANDROID_HOME:-}" ]]; then read -r -p 'Android SDK path: ' ANDROID_HOME; fi
if [[ -z "${NDK_HOME:-}" ]]; then read -r -p 'Android NDK path: ' NDK_HOME; fi
if [[ -z "${JAVA_HOME:-}" && -n "$(command -v java || true)" ]]; then JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v java)")")")"; fi
if [[ -z "${JAVA_HOME:-}" ]]; then read -r -p 'JDK path: ' JAVA_HOME; fi
if [[ -z "${GRADLE_USER_HOME:-}" ]]; then read -r -p 'Gradle user directory (press Enter for default): ' GRADLE_USER_HOME; fi
export ANDROID_HOME NDK_HOME
[[ -d "$ANDROID_HOME" ]] || { printf 'The Android SDK directory was not found.\n' >&2; exit 1; }
[[ -d "$NDK_HOME" ]] || { printf 'The Android NDK directory was not found.\n' >&2; exit 1; }
if [[ -n "${JAVA_HOME:-}" ]]; then export JAVA_HOME; [[ -d "$JAVA_HOME" ]] || { printf 'The JDK directory was not found.\n' >&2; exit 1; }; fi
if [[ -n "${GRADLE_USER_HOME:-}" ]]; then export GRADLE_USER_HOME; fi

printf 'Android build type\n1. Debug\n2. Release\n'
read -r -p 'Choose 1 or 2: ' build_type

if [[ "$build_type" == 2 && ( -z "${TAURI_ANDROID_KEYSTORE:-}" || ! -f "$TAURI_ANDROID_KEYSTORE" || "$(read -r -p 'Update saved signing settings? [y/N] ' answer && printf '%s' "$answer")" =~ ^[Yy]$ ) ]]; then
  read -r -p 'Keystore file path (press Enter to generate one): ' keystore_input
  read -r -p 'Key alias: ' TAURI_ANDROID_KEY_ALIAS
  [[ -n "$TAURI_ANDROID_KEY_ALIAS" ]] || { printf 'Key alias is required.\n' >&2; exit 1; }
  if [[ -n "$keystore_input" ]]; then
    [[ -f "$keystore_input" ]] || { printf 'The keystore file was not found.\n' >&2; exit 1; }
    TAURI_ANDROID_KEYSTORE="$(cd "$(dirname "$keystore_input")" && pwd)/$(basename "$keystore_input")"
  else
    [[ -n "$TAURI_ANDROID_KEY_ALIAS" && -n "$TAURI_ANDROID_KEYSTORE_PASSWORD" && -n "$TAURI_ANDROID_KEY_PASSWORD" ]] || { printf 'Alias and passwords are required to generate a keystore.\n' >&2; exit 1; }
    mkdir -p .android
    TAURI_ANDROID_KEYSTORE="$repo_root/.android/gpt-image-playground-release.jks"
    keytool_cmd="${JAVA_HOME:+$JAVA_HOME/bin/keytool}"
    keytool_cmd="${keytool_cmd:-keytool}"
    "$keytool_cmd" -genkeypair -keystore "$TAURI_ANDROID_KEYSTORE" -storetype JKS -alias "$TAURI_ANDROID_KEY_ALIAS" -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=GPT Image Playground, OU=Android, O=GPT Image Playground, L=Unknown, ST=Unknown, C=XX'
  fi
  read -r -s -p 'Keystore password: ' TAURI_ANDROID_KEYSTORE_PASSWORD
  printf '\n'
  read -r -s -p 'Key password: ' TAURI_ANDROID_KEY_PASSWORD
  printf '\n'
  export TAURI_ANDROID_KEYSTORE TAURI_ANDROID_KEY_ALIAS TAURI_ANDROID_KEYSTORE_PASSWORD TAURI_ANDROID_KEY_PASSWORD
fi

if [[ "$build_type" == 2 && ( -z "${TAURI_ANDROID_KEYSTORE_PASSWORD:-}" || -z "${TAURI_ANDROID_KEY_ALIAS:-}" || -z "${TAURI_ANDROID_KEY_PASSWORD:-}" ) ]]; then
  printf 'Saved signing settings are incomplete.\n' >&2
  exit 1
fi
if [[ "$build_type" == 2 && ! -f "${TAURI_ANDROID_KEYSTORE:-}" ]]; then
  printf 'The keystore file was not found.\n' >&2
  exit 1
fi

{
  printf '# Local Android build settings. Do not commit this file.\n'
  for key in ANDROID_HOME NDK_HOME JAVA_HOME GRADLE_USER_HOME TAURI_ANDROID_KEYSTORE TAURI_ANDROID_KEYSTORE_PASSWORD TAURI_ANDROID_KEY_ALIAS TAURI_ANDROID_KEY_PASSWORD; do
    if [[ -n "${!key:-}" ]]; then printf '%s=%s\n' "$key" "${!key}"; fi
  done
} > "$env_file"

args=(run tauri -- android build --apk --target aarch64)
case "$build_type" in
  1) args+=(--debug) ;;
  2) ;;
  *) printf 'Choose 1 for Debug or 2 for Release.\n' >&2; exit 1 ;;
esac

npm "${args[@]}"
if [[ "$build_type" == 2 ]]; then
  release_dir="$repo_root/src-tauri/gen/android/app/build/outputs/apk/universal/release"
  unsigned_apk="$release_dir/app-universal-release-unsigned.apk"
  version="$(node -p "JSON.parse(require('fs').readFileSync('package.json', 'utf8')).version")"
  signed_apk="$release_dir/GPT-Image-Playground-android-arm64-v${version}.apk"
  apksigner_dir="$(node -e '
    const fs = require("fs")
    const path = require("path")
    const root = process.env.ANDROID_HOME
    const versions = fs.readdirSync(path.join(root, "build-tools"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => {
        const a = left.split(".").map(Number)
        const b = right.split(".").map(Number)
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
          const diff = (b[i] || 0) - (a[i] || 0)
          if (diff) return diff
        }
        return 0
      })
    process.stdout.write(path.join(root, "build-tools", versions[0]))
  ')"
  apksigner="$apksigner_dir/apksigner"
  [[ -f "$apksigner" ]] || apksigner="$apksigner_dir/apksigner.bat"
  [[ -f "$unsigned_apk" ]] || { printf 'The unsigned release APK was not found.\n' >&2; exit 1; }
  "$apksigner" sign --ks "$TAURI_ANDROID_KEYSTORE" --ks-type JKS --ks-key-alias "$TAURI_ANDROID_KEY_ALIAS" --ks-pass env:TAURI_ANDROID_KEYSTORE_PASSWORD --key-pass env:TAURI_ANDROID_KEY_PASSWORD --out "$signed_apk" "$unsigned_apk"
  "$apksigner" verify --verbose "$signed_apk"
  printf 'Signed APK: %s\n' "$signed_apk"
else
  printf 'Debug APK build completed.\n'
fi
