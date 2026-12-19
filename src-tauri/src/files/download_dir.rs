//! 默认保存地址：只能经 Rust 侧的目录选择框更改，前端只能读取用于显示；
//! 更改后可把原地址中的内容迁移到新地址，原地址由 Rust 侧记下，前端不能指定
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::data_dir;
use crate::fs_util::{self, SystemDirs};
use crate::i18n::{self, is_en, t};
use crate::migrate::{self, MoveReport};
use crate::storage::{Storage, StorageState};

use super::{check_outside, in_data_dir, register_dir, SaveDir, SaveDirs};

const DOWNLOAD_DIR_KEY: &str = "download_dir";

/// 用户未在设置中更改时的默认保存地址：优先使用安装程序写入 <数据目录>/download-dir.txt 的目录
/// （一行绝对路径，UTF-8；相对路径或位于数据目录内时忽略），否则为安装目录下的 downloads/，不随数据目录的位置变化。
/// 开发版改用 src-tauri/ 下已被 git 忽略的 dev-downloads/
fn initial_download_dir(data_dir: &Path, base: &Path) -> PathBuf {
    #[cfg(target_os = "android")]
    return data_dir.join("downloads");

    #[cfg(not(target_os = "android"))]
    {
        let from_installer = fs::read_to_string(data_dir.join("download-dir.txt"))
            .ok()
            .map(|text| {
                let line = text.trim_start_matches('\u{feff}').lines().next();
                PathBuf::from(line.unwrap_or_default().trim())
            })
            .filter(|path| path.is_absolute() && !in_data_dir(path, data_dir));
        if let Some(dir) = from_installer {
            return dir;
        }
        let name = if cfg!(debug_assertions) {
            "dev-downloads"
        } else {
            "downloads"
        };
        base.join(name)
    }
}

fn storage<'a>(state: &'a State<'_, StorageState>) -> Result<&'a Storage, String> {
    state.0.as_deref().map_err(|err| err.message.clone())
}

/// 默认保存地址保存在 meta 表中，前端没有写 meta 的命令，只能经 download_dir_pick 的目录选择框更改。
/// 会访问数据库和磁盘，调用方需在阻塞线程中执行
fn download_dir(storage: &Storage) -> Result<PathBuf, String> {
    let saved = storage
        .meta_get(DOWNLOAD_DIR_KEY)
        .map_err(|err| err.message)?;
    if let Some(dir) = saved {
        return Ok(PathBuf::from(dir));
    }
    let base = data_dir::base_dir().map_err(|err| {
        i18n::err(
            "无法定位安装目录",
            "Could not locate installation folder",
            err,
        )
    })?;
    Ok(initial_download_dir(storage.root(), &base))
}

/// 不存在时创建，并实际创建临时文件探测权限，提前发现目录不可写或所在磁盘已移除
fn ensure_writable(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    tempfile::tempfile_in(dir)?;
    Ok(())
}

#[tauri::command]
pub async fn download_dir_get(state: State<'_, StorageState>) -> Result<String, String> {
    let storage = storage(&state)?;
    let dir = tokio::task::block_in_place(|| download_dir(storage))?;
    Ok(dir.display().to_string())
}

/// 更改默认保存地址后待迁移的原目录，由 download_dir_pick 记下，前端无法指定其他目录
#[derive(Default)]
pub struct MigrateSource(Mutex<Option<PathBuf>>);

fn nested() -> &'static str {
    t(
        "新旧地址不能互相包含。",
        "The old and new locations cannot be inside each other.",
    )
}
fn contains_data() -> &'static str {
    t(
        "原地址里有应用数据或程序文件。",
        "The previous location contains app data or program files.",
    )
}
fn system_dir() -> &'static str {
    t(
        "原地址是磁盘根目录、用户文件夹或系统文件夹。",
        "The previous location is a drive root, user folder, or system folder.",
    )
}

/// 不能迁移的原因，参数均已规范化；数据目录只按包含关系判断（原地址在数据目录内另由 check_outside 拦截）
fn migration_block(
    from: &Path,
    to: &Path,
    data_dir: &Path,
    dirs: &SystemDirs,
) -> Option<&'static str> {
    if from.parent().is_none()
        || dirs.protected.iter().any(|dir| dir.starts_with(from))
        || dirs
            .known
            .iter()
            .any(|dir| dir != from && dir.starts_with(from))
    {
        return Some(system_dir());
    }
    if fs_util::is_nested(from, data_dir) {
        return Some(contains_data());
    }
    if fs_util::is_nested(from, to) {
        return Some(nested());
    }
    None
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousDir {
    path: String,
    files: u64,
    bytes: u64,
    /// 不能迁移的原因
    blocked: Option<&'static str>,
    /// 原地址是系统已知文件夹，迁移后保留文件夹本身
    keep_source: bool,
}

#[derive(Serialize)]
pub struct DirChange {
    path: String,
    /// 原地址中有文件时返回，供前端询问是否迁移
    previous: Option<PreviousDir>,
}

/// 原地址存在且有文件时返回其统计；与新地址相同或位于数据目录内时返回 None。会遍历原目录，调用方需放在 block_in_place 中
fn previous_dir(old: &Path, new: &Path, data_dir: &Path, dirs: &SystemDirs) -> Option<PreviousDir> {
    let (old_real, new_real) = (fs_util::normalize(old), fs_util::normalize(new));
    if old_real == new_real || !old.is_dir() || in_data_dir(old, data_dir) {
        return None;
    }
    let blocked = migration_block(&old_real, &new_real, &fs_util::normalize(data_dir), dirs);
    let keep_source = dirs.known.contains(&old_real);
    // 不能迁移时不遍历（可能是整个磁盘），只告知原因
    let stats = match blocked {
        Some(_) => migrate::DirStats::default(),
        None => migrate::dir_stats(old, keep_source),
    };
    if blocked.is_none() && stats.files == 0 {
        return None;
    }
    Some(PreviousDir {
        path: old.display().to_string(),
        files: stats.files,
        bytes: stats.bytes,
        blocked,
        keep_source,
    })
}

/// 迁移前再次确认可以迁移，返回是否保留原文件夹本身
fn check_migration(
    from: &Path,
    to: &Path,
    data_dir: &Path,
    dirs: &SystemDirs,
) -> Result<bool, String> {
    check_outside(from, Some(data_dir))?;
    check_outside(to, Some(data_dir))?;
    let from_real = fs_util::normalize(from);
    if let Some(reason) = migration_block(
        &from_real,
        &fs_util::normalize(to),
        &fs_util::normalize(data_dir),
        dirs,
    ) {
        return Err(reason.into());
    }
    Ok(dirs.known.contains(&from_real))
}

/// 弹出目录选择框更改默认保存地址，返回新地址，原地址中有文件时附上其统计；用户取消时返回 None
#[tauri::command]
pub async fn download_dir_pick(
    window: WebviewWindow,
    state: State<'_, StorageState>,
    source: State<'_, MigrateSource>,
) -> Result<Option<DirChange>, String> {
    // 之前记下的待迁移地址一律作废，取消选择或出错时也不能再迁移
    source
        .0
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .take();
    let storage = storage(&state)?;
    let dirs = fs_util::system_dirs(window.app_handle());
    let old = tokio::task::block_in_place(|| download_dir(storage))?;
    // 从当前地址开始选择；目录不存在时由系统决定起始位置
    let start = Some(old.clone()).filter(|d| d.is_dir());
    let picked = tauri::async_runtime::spawn_blocking(move || fs_util::pick_folder(window, start))
        .await
        .map_err(|err| {
            i18n::err(
                "目录选择框异常结束",
                "Folder picker exited unexpectedly",
                err,
            )
        })??;
    let Some(path) = picked else {
        return Ok(None);
    };
    let previous = tokio::task::block_in_place(|| {
        check_outside(&path, Some(storage.root()))?;
        storage
            .meta_set(DOWNLOAD_DIR_KEY, &path.display().to_string())
            .map_err(|err| {
                i18n::err(
                    "保存默认保存地址失败",
                    "Failed to save default save location",
                    err.message,
                )
            })?;
        Ok::<_, String>(previous_dir(&old, &path, storage.root(), &dirs))
    })?;
    *source.0.lock().unwrap_or_else(|err| err.into_inner()) = previous
        .as_ref()
        .filter(|p| p.blocked.is_none())
        .map(|_| old);
    Ok(Some(DirChange {
        path: path.display().to_string(),
        previous,
    }))
}

/// 把上次更改前的原地址中的全部内容移动到当前默认保存地址，移空后删除原目录本身（系统已知文件夹除外）
#[tauri::command]
pub async fn download_dir_migrate(
    app: AppHandle,
    state: State<'_, StorageState>,
    source: State<'_, MigrateSource>,
) -> Result<MoveReport, String> {
    let storage = storage(&state)?;
    let from = source
        .0
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .take()
        .ok_or_else(|| {
            t(
                "没有待迁移的原地址，请重新更改默认保存地址",
                "No previous location to move from. Please choose the default save location again.",
            )
            .to_string()
        })?;
    let dirs = fs_util::system_dirs(&app);
    let (to, keep_source) = tokio::task::block_in_place(|| {
        let to = download_dir(storage)?;
        let keep = check_migration(&from, &to, storage.root(), &dirs)?;
        Ok::<_, String>((to, keep))
    })?;
    tauri::async_runtime::spawn_blocking(move || migrate::move_contents(&from, &to, keep_source))
        .await
        .map_err(|err| i18n::err("迁移异常结束", "Move exited unexpectedly", err))?
        .map_err(|err| i18n::err("迁移失败", "Move failed", err))
}

/// “默认地址”模式下保存前调用：确认默认保存地址可写，并像 save_dir_pick 一样登记，之后用 save_dir_begin 写入
#[tauri::command]
pub async fn download_dir_use(
    state: State<'_, StorageState>,
    dirs: State<'_, SaveDirs>,
) -> Result<SaveDir, String> {
    let storage = storage(&state)?;
    let dir = tokio::task::block_in_place(|| {
        let dir = download_dir(storage)?;
        // 纵深防御：meta 中的值只能经 download_dir_pick 写入，写入前仍再确认不在数据目录内
        check_outside(&dir, Some(storage.root()))?;
        ensure_writable(&dir).map_err(|err| {
            log::warn!("默认保存地址不可用（{}）：{err}", dir.display());
            if is_en() {
                format!(
                    "Default save location is unavailable: {}. Choose another folder in “Settings → Preferences”, or switch to “Ask each time”.",
                    dir.display()
                )
            } else {
                format!(
                    "默认保存地址不可用：{}。请在「设置 → 习惯配置」中重新选择，或改为“每次询问”。",
                    dir.display()
                )
            }
        })?;
        Ok::<_, String>(dir)
    })?;
    register_dir(&dirs, dir)
}

/// 只打开默认保存地址本身，不存在时先创建
#[tauri::command]
pub async fn download_dir_open(state: State<'_, StorageState>) -> Result<(), String> {
    let storage = Arc::clone(state.0.as_ref().map_err(|err| err.message.clone())?);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = download_dir(&storage)?;
        fs::create_dir_all(&dir).map_err(|err| {
            if is_en() {
                format!("Could not create {}: {err}", dir.display())
            } else {
                format!("无法创建 {}：{err}", dir.display())
            }
        })?;
        tauri_plugin_opener::open_path(&dir, None::<&str>).map_err(|err| {
            i18n::err(
                "打开默认保存地址失败",
                "Could not open default save location",
                err,
            )
        })
    })
    .await
    .map_err(|err| {
        i18n::err(
            "打开默认保存地址异常结束",
            "Opening default save location exited unexpectedly",
            err,
        )
    })?
}

#[cfg(test)]
mod tests {
    use super::super::in_data_dir_error;
    use super::*;

    #[test]
    fn initial_download_dir_prefers_installer_file() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        fs::create_dir_all(&data).unwrap();
        let fallback = dir.path().join(if cfg!(debug_assertions) {
            "dev-downloads"
        } else {
            "downloads"
        });
        assert_eq!(initial_download_dir(&data, dir.path()), fallback);
        // 相对路径不可信，忽略
        fs::write(data.join("download-dir.txt"), "downloads").unwrap();
        assert_eq!(initial_download_dir(&data, dir.path()), fallback);
        // 指向数据目录内（含尚不存在的子目录）时忽略
        for inside in [data.clone(), data.join("images"), data.join("x").join("y")] {
            fs::write(data.join("download-dir.txt"), inside.display().to_string()).unwrap();
            assert_eq!(
                initial_download_dir(&data, dir.path()),
                fallback,
                "{}",
                inside.display()
            );
        }
        let picked = dir.path().join("图片 下载");
        fs::write(
            data.join("download-dir.txt"),
            format!("\u{feff}{}\r\nignored", picked.display()),
        )
        .unwrap();
        assert_eq!(initial_download_dir(&data, dir.path()), picked);
    }

    #[test]
    fn previous_dir_and_migration_checks() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let old = root.path().join("old");
        let new = root.path().join("new");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(old.join("empty")).unwrap();
        fs::create_dir_all(&new).unwrap();
        let dirs = SystemDirs::default();
        // 没有文件、不存在、与新地址相同时不询问
        assert!(previous_dir(&old, &new, &data, &dirs).is_none());
        assert!(previous_dir(&root.path().join("missing"), &new, &data, &dirs).is_none());
        fs::write(old.join("a.png"), b"abc").unwrap();
        assert!(previous_dir(&old, &old, &data, &dirs).is_none());
        let prev = previous_dir(&old, &new, &data, &dirs).unwrap();
        assert_eq!(
            (prev.files, prev.bytes, prev.blocked, prev.keep_source),
            (1, 3, None, false)
        );
        assert_eq!(check_migration(&old, &new, &data, &dirs), Ok(false));
        // 新地址在原地址内，或原地址在新地址内，都拒绝迁移
        let inner = old.join("inner");
        fs::create_dir_all(&inner).unwrap();
        let outer = root.path().join("outer");
        let old2 = outer.join("old2");
        fs::create_dir_all(&old2).unwrap();
        fs::write(old2.join("b.png"), b"b").unwrap();
        assert_eq!(
            previous_dir(&old, &inner, &data, &dirs).unwrap().blocked,
            Some(nested())
        );
        assert_eq!(
            previous_dir(&old2, &outer, &data, &dirs).unwrap().blocked,
            Some(nested())
        );
        assert_eq!(
            check_migration(&old, &inner, &data, &dirs).unwrap_err(),
            nested()
        );
        assert_eq!(
            check_migration(&old2, &outer, &data, &dirs).unwrap_err(),
            nested()
        );
        assert_eq!(
            check_migration(&old, &old, &data, &dirs).unwrap_err(),
            nested()
        );
        // 原地址是数据目录的上级（例如安装目录）：拒绝，且不遍历统计
        let prev = previous_dir(root.path(), &new, &data, &dirs).unwrap();
        assert_eq!((prev.blocked, prev.files), (Some(contains_data()), 0));
        assert_eq!(
            check_migration(root.path(), &new, &data, &dirs).unwrap_err(),
            contains_data()
        );
        // 数据目录内的位置不参与迁移
        assert_eq!(
            check_migration(&old, &data.join("images"), &data, &dirs).unwrap_err(),
            in_data_dir_error()
        );
        fs::write(data.join("x.png"), b"x").unwrap();
        assert!(previous_dir(&data, &new, &data, &dirs).is_none());
        // 用户主目录及其上级拒绝；已知文件夹可以迁移，但保留文件夹本身
        let sys = SystemDirs {
            protected: vec![fs_util::normalize(&old)],
            known: vec![fs_util::normalize(&old2)],
            system: vec![],
            cloud: vec![],
        };
        assert_eq!(
            previous_dir(&old, &new, &data, &sys).unwrap().blocked,
            Some(system_dir())
        );
        assert_eq!(
            check_migration(&old, &new, &data, &sys).unwrap_err(),
            system_dir()
        );
        let prev = previous_dir(&old2, &new, &data, &sys).unwrap();
        assert_eq!((prev.blocked, prev.keep_source), (None, true));
        assert_eq!(check_migration(&old2, &new, &data, &sys), Ok(true));
    }

    #[cfg(windows)]
    #[test]
    fn blocks_drive_roots_and_home_ancestors() {
        let dirs = SystemDirs {
            protected: vec![
                PathBuf::from(r"C:\Users\me"),
                PathBuf::from(r"C:\Users\me\AppData\Roaming"),
                PathBuf::from(r"C:\Users\me\AppData\Local"),
            ],
            known: vec![PathBuf::from(r"D:\Shell\Pictures")],
            system: vec![],
            cloud: vec![],
        };
        let data = Path::new(r"D:\Apps\GIP\data");
        let to = Path::new(r"E:\新地址");
        for from in [
            r"C:\",
            r"D:\",
            r"\\?\C:\",
            r"C:\Users",
            r"C:\Users\me",
            r"C:\Users\me\AppData",
            r"C:\Users\me\AppData\Local",
            r"D:\Shell",
        ] {
            assert_eq!(
                migration_block(Path::new(from), to, data, &dirs),
                Some(system_dir()),
                "{from}"
            );
        }
        for from in [r"D:\Apps", r"D:\Apps\GIP"] {
            assert_eq!(
                migration_block(Path::new(from), to, data, &dirs),
                Some(contains_data()),
                "{from}"
            );
        }
        for from in [
            r"C:\Users\me\Pictures",
            r"D:\Apps\GIP\downloads",
            r"D:\图片",
            r"D:\Shell\Pictures",
            r"C:\Users\me\AppData\Local\Temp\x",
        ] {
            assert_eq!(
                migration_block(Path::new(from), to, data, &dirs),
                None,
                "{from}"
            );
        }
    }

    #[test]
    fn ensure_writable_creates_missing_dir() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a").join("b");
        ensure_writable(&target).unwrap();
        // 探测用的临时文件不留在目录中
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        // 路径被普通文件占用时报错
        let blocked = dir.path().join("file");
        fs::write(&blocked, b"").unwrap();
        assert!(ensure_writable(&blocked).is_err());
    }
}
