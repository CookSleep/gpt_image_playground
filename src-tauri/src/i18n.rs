//! 客户端 Rust 侧的界面语言：供启动前原生对话框、文件对话框过滤器、命令报错与命令行程序使用。
//! 默认跟随系统语言；前端切换语言时经 `set_language` 同步到内存并缓存到 `%APPDATA%\<bundle_id>\language`，
//! 启动时数据目录尚未打开或不可访问时也能沿用用户上次的语言偏好，数据目录可用后再以 `data.db` 为准。
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension};

const BUNDLE_ID: &str = "com.cooksleep.gpt-image-playground";
const LANGUAGE_FILE: &str = "language";
const KV_KEY: &str = "playground-language";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    Zh,
    En,
}

impl Lang {
    pub fn is_en(self) -> bool {
        self == Lang::En
    }

    pub fn pick<'a>(self, zh: &'a str, en: &'a str) -> &'a str {
        if self.is_en() {
            en
        } else {
            zh
        }
    }
}

/// 0 = Zh, 1 = En
static CURRENT: AtomicU8 = AtomicU8::new(0);

#[cfg(test)]
std::thread_local! {
    static TEST_LANG: std::cell::Cell<Option<Lang>> = const { std::cell::Cell::new(None) };
}

pub fn current() -> Lang {
    #[cfg(test)]
    if let Some(lang) = TEST_LANG.with(|cell| cell.get()) {
        return lang;
    }
    if CURRENT.load(Ordering::Relaxed) == 1 {
        Lang::En
    } else {
        Lang::Zh
    }
}

pub fn is_en() -> bool {
    current().is_en()
}

pub fn t<'a>(zh: &'a str, en: &'a str) -> &'a str {
    current().pick(zh, en)
}

/// 统一带原因详情的中英文错误拼接（中文用全角冒号，英文用 `: `）
pub fn err(zh: &str, en: &str, detail: impl fmt::Display) -> String {
    if is_en() {
        format!("{en}: {detail}")
    } else {
        format!("{zh}：{detail}")
    }
}

pub fn set_current(lang: Lang) {
    CURRENT.store(if lang.is_en() { 1 } else { 0 }, Ordering::Relaxed);
}

/// 按语言标签解析最终语言：en / en-* 为英文，其余为简体中文
pub fn resolve_tag(tag: &str) -> Lang {
    let lower = tag.trim().to_ascii_lowercase();
    if lower == "en" || lower.starts_with("en-") {
        Lang::En
    } else {
        Lang::Zh
    }
}

/// 若调用方显式传入语言标签则按该标签，否则沿用当前语言
pub fn lang_for(override_lang: Option<&str>) -> Lang {
    match override_lang {
        Some(tag) => resolve_tag(tag),
        None => current(),
    }
}

/// 解析保存的语言模式：`Some(Some(lang))` 为固定语言，`Some(None)` 为跟随系统，`None` 为无效值
pub fn parse_mode(raw: &str) -> Option<Option<Lang>> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower == "auto" {
        return Some(None);
    }
    if lower == "zh" || lower.starts_with("zh-") {
        return Some(Some(Lang::Zh));
    }
    if lower == "en" || lower.starts_with("en-") {
        return Some(Some(Lang::En));
    }
    None
}

fn resolve_mode(raw: &str, system: Lang) -> Option<Lang> {
    parse_mode(raw).map(|fixed| fixed.unwrap_or(system))
}

/// 读取当前系统界面语言：中文（含简繁）为 Zh，其余为 En，与前端 `detectBrowserLanguage` 一致
#[cfg(windows)]
pub fn system_lang() -> Lang {
    use windows_sys::Win32::Globalization::GetUserDefaultUILanguage;
    // LANG_CHINESE (primary language ID = 0x04)
    let id = unsafe { GetUserDefaultUILanguage() };
    if (id & 0x3ff) == 0x04 {
        Lang::Zh
    } else {
        Lang::En
    }
}

#[cfg(not(windows))]
pub fn system_lang() -> Lang {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                continue;
            }
            return if trimmed.to_ascii_lowercase().starts_with("zh") {
                Lang::Zh
            } else {
                Lang::En
            };
        }
    }
    Lang::En
}

fn saved_mode_path() -> Option<PathBuf> {
    let dir = std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("XDG_CONFIG_HOME"))
        .filter(|v| !v.is_empty())?;
    Some(PathBuf::from(dir).join(BUNDLE_ID).join(LANGUAGE_FILE))
}

fn read_saved_mode(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

fn write_saved_mode(path: &Path, mode: &str) {
    if read_saved_mode(path).as_deref() == Some(mode) {
        return;
    }
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let _ = fs::write(path, mode);
}

/// 启动初期或 CLI 入口调用：优先读取缓存的语言模式，否则按系统界面语言确定
pub fn init_from_saved() {
    let sys = system_lang();
    let lang = saved_mode_path()
        .and_then(|p| read_saved_mode(&p))
        .and_then(|raw| resolve_mode(&raw, sys))
        .unwrap_or(sys);
    set_current(lang);
}

/// 数据目录可用后以 `data.db` 中保存的语言设置为准（支持便携版跨设备迁移）
pub fn refresh_from_db(data_dir: &Path) {
    let Some(mode) = read_db_mode(data_dir) else {
        return;
    };
    if let Some(lang) = resolve_mode(&mode, system_lang()) {
        set_current(lang);
    }
}

fn read_db_mode(data_dir: &Path) -> Option<String> {
    let db = data_dir.join("data.db");
    if !db.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(200));
    conn.query_row("SELECT value FROM kv WHERE key = ?1", [KV_KEY], |row| {
        row.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
}

/// 前端切换语言模式或解析后的界面语言时同步到 Rust 侧；`persist` 为 false 时仅更新内存，不覆写本地缓存
#[tauri::command]
pub fn set_language(mode: String, language: String, persist: Option<bool>) {
    set_current(resolve_tag(&language));
    if !persist.unwrap_or(true) {
        return;
    }
    let trimmed = mode.trim();
    if parse_mode(trimmed).is_some() {
        if let Some(path) = saved_mode_path() {
            write_saved_mode(&path, trimmed);
        }
    }
}

#[cfg(test)]
pub fn with_lang<T>(lang: Lang, f: impl FnOnce() -> T) -> T {
    struct Reset(Option<Lang>);
    impl Drop for Reset {
        fn drop(&mut self) {
            TEST_LANG.with(|cell| cell.set(self.0));
        }
    }
    let prev = TEST_LANG.with(|cell| {
        let prev = cell.get();
        cell.set(Some(lang));
        prev
    });
    let _reset = Reset(prev);
    f()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_language_modes_and_tags() {
        assert_eq!(resolve_tag("en"), Lang::En);
        assert_eq!(resolve_tag("en-US"), Lang::En);
        assert_eq!(resolve_tag("EN"), Lang::En);
        assert_eq!(resolve_tag("zh-CN"), Lang::Zh);
        assert_eq!(resolve_tag("fr"), Lang::Zh);

        assert_eq!(resolve_mode("auto", Lang::En), Some(Lang::En));
        assert_eq!(resolve_mode("auto", Lang::Zh), Some(Lang::Zh));
        assert_eq!(resolve_mode("en", Lang::Zh), Some(Lang::En));
        assert_eq!(resolve_mode("zh-CN", Lang::En), Some(Lang::Zh));
        assert_eq!(resolve_mode("unknown", Lang::En), None);
    }

    #[test]
    fn reads_language_mode_from_sqlite_db() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_db_mode(dir.path()), None);
        let storage = crate::storage::Storage::open(dir.path()).unwrap();
        assert_eq!(read_db_mode(dir.path()), None);
        storage.kv_set(KV_KEY, "en").unwrap();
        assert_eq!(read_db_mode(dir.path()).as_deref(), Some("en"));
        storage.kv_set(KV_KEY, "auto").unwrap();
        assert_eq!(read_db_mode(dir.path()).as_deref(), Some("auto"));
    }

    #[test]
    fn with_lang_isolates_thread_language() {
        with_lang(Lang::En, || {
            assert!(is_en());
            assert_eq!(t("中文", "English"), "English");
            with_lang(Lang::Zh, || {
                assert!(!is_en());
                assert_eq!(t("中文", "English"), "中文");
            });
            assert!(is_en());
        });
    }
}
