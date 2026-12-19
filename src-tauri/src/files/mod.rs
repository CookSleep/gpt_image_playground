//! 保存文件：保存对话框和目录选择都在 Rust 侧弹出，前端只能写入用户刚在对话框中选择的位置，
//! 不开放写任意路径的命令。文件内容以二进制 IPC 请求体分块传输：先在目标目录中创建临时文件，
//! 逐块追加，写完后改名为目标文件。整个文件一次传输时，WebView2 浏览器进程会为几百 MB 的请求体占用数 GB 内存
mod download_dir;
pub use download_dir::*;

use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::{self, ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

use crate::fs_util;
use crate::i18n::{self, is_en, t};
use crate::storage::{self, StorageState};

/// 本次运行中用户选择过的保存目录，前端凭序号写入，无法借此写入其他目录
#[derive(Default)]
pub struct SaveDirs(Mutex<Vec<PathBuf>>);

#[derive(Serialize)]
pub struct SaveDir {
    token: usize,
    path: String,
}

fn body<'a>(request: &'a Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes),
        _ => Err(t("请求体必须是二进制", "Request body must be binary").into()),
    }
}

const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// 只接受单个合法的 Windows 文件名：防止借 ../、盘符或绝对路径写到所选位置之外，
/// 也避免写入 NUL 等设备，或因尾随点、空格被系统悄悄改名。“.”和“..”由尾随点规则排除
fn is_plain_file_name(name: &str) -> bool {
    // 保留名带扩展名同样无效，例如 nul.txt；主名末尾的空格会被系统忽略
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    !name.is_empty()
        && name.chars().count() <= 255
        && !name.ends_with(['.', ' '])
        && !name.contains(|c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        && !RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(stem))
}

fn check_name(name: &str) -> Result<(), String> {
    if !is_plain_file_name(name) {
        return Err(i18n::err("文件名不合法", "Invalid file name", name));
    }
    Ok(())
}

fn in_data_dir_error() -> &'static str {
    t(
        "不能选择应用数据目录。",
        "Cannot choose the app data folder.",
    )
}

/// 保存位置不能落在数据目录内，否则可能覆盖 data.db 或混入孤儿清理的范围。
/// 无法消解的“..”一律视为在数据目录内
fn in_data_dir(path: &Path, data_dir: &Path) -> bool {
    let path = fs_util::normalize(path);
    path.components().any(|c| c == Component::ParentDir)
        || path.starts_with(fs_util::normalize(data_dir))
}

/// 存储不可用时仍按约定位置判断，保证保存命令不会写进数据目录
fn data_root(state: &State<'_, StorageState>) -> Option<PathBuf> {
    match &state.0 {
        Ok(storage) => Some(storage.root().to_path_buf()),
        Err(_) => storage::data_dir().ok(),
    }
}

fn check_outside(path: &Path, data_dir: Option<&Path>) -> Result<(), String> {
    match data_dir {
        Some(dir) if in_data_dir(path, dir) => Err(in_data_dir_error().into()),
        _ => Ok(()),
    }
}

/// 写入完成后的去向
enum Target {
    /// 保存对话框选中的路径，对话框已确认覆盖
    Replace(PathBuf),
    /// 登记目录中的文件名，已有同名文件时加序号
    Unique(PathBuf, String),
}

struct PendingWrite {
    tmp: NamedTempFile,
    target: Target,
}

/// 进行中的分块写入。临时文件建在目标目录中，提交时同卷改名；记录被丢弃时临时文件随之删除，
/// 页面重载和应用退出时全部丢弃，前端中途出错或重载不会留下临时文件
#[derive(Default)]
pub struct Writes(Mutex<(u32, HashMap<u32, PendingWrite>)>);

impl Writes {
    fn lock(&self) -> MutexGuard<'_, (u32, HashMap<u32, PendingWrite>)> {
        self.0.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// 在 dir 中创建临时文件，返回前端凭以追加和提交的序号
    fn begin(&self, dir: &Path, target: Target) -> io::Result<u32> {
        let tmp = tempfile::Builder::new()
            .prefix(".gpt-image-playground-")
            .suffix(".tmp")
            .tempfile_in(dir)?;
        let mut guard = self.lock();
        guard.0 = guard.0.wrapping_add(1);
        let id = guard.0;
        guard.1.insert(id, PendingWrite { tmp, target });
        Ok(id)
    }

    /// 追加一块；写入失败时丢弃整个记录
    fn write(&self, id: u32, bytes: &[u8]) -> Result<(), String> {
        let mut guard = self.lock();
        let pending = guard.1.get_mut(&id).ok_or_else(write_gone)?;
        if let Err(err) = pending.tmp.write_all(bytes) {
            guard.1.remove(&id);
            return Err(i18n::err("写入失败", "Write failed", err));
        }
        Ok(())
    }

    /// 把临时文件改名为目标文件，返回实际写入的路径；失败时临时文件随之删除，用户原有的同名文件不受影响
    fn commit(&self, id: u32) -> Result<PathBuf, String> {
        let pending = self.lock().1.remove(&id).ok_or_else(write_gone)?;
        match pending.target {
            Target::Replace(path) => match pending.tmp.persist(&path) {
                Ok(_) => Ok(path),
                Err(err) => Err(if is_en() {
                    format!("Failed to write {}: {}", path.display(), err.error)
                } else {
                    format!("写入 {} 失败：{}", path.display(), err.error)
                }),
            },
            Target::Unique(dir, name) => persist_unique(pending.tmp, &dir, &name).map_err(|err| {
                if is_en() {
                    format!("Failed to write {name}: {err}")
                } else {
                    format!("写入 {name} 失败：{err}")
                }
            }),
        }
    }

    fn abort(&self, id: u32) {
        self.lock().1.remove(&id);
    }

    /// 页面重载和应用退出时调用：丢弃全部未提交的写入，删除临时文件
    pub fn clear(&self) {
        self.lock().1.clear();
    }
}

fn write_gone() -> &'static str {
    t(
        "保存已中断，请重试",
        "Save was interrupted. Please try again.",
    )
}

/// 目录中已有同名文件时依次改用“名称 (2).扩展名”“名称 (3).扩展名”……，不覆盖用户已有的文件。
/// 改名本身拒绝覆盖，挑选名称与写入之间不会被其他程序抢先
fn persist_unique(mut tmp: NamedTempFile, dir: &Path, name: &str) -> io::Result<PathBuf> {
    for path in fs_util::unique_candidates(dir, OsStr::new(name), false) {
        match tmp.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(err) if err.error.kind() == ErrorKind::AlreadyExists => tmp = err.file,
            Err(err) => return Err(err.error),
        }
    }
    Err(io::Error::new(
        ErrorKind::AlreadyExists,
        t("同名文件过多", "Too many files with the same name"),
    ))
}

/// 弹出保存对话框，在所选位置开始一次分块写入，返回写入序号；用户取消时返回 None。对话框自带覆盖确认
#[tauri::command]
pub async fn save_file(
    window: WebviewWindow,
    state: State<'_, StorageState>,
    writes: State<'_, Writes>,
    name: String,
) -> Result<Option<u32>, String> {
    check_name(&name)?;
    let filter_suffix = t("文件", "File");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let ext = Path::new(&name)
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_string);
        let dialog = window.dialog().file();
        #[cfg(not(target_os = "android"))]
        let dialog = dialog.set_parent(&window);
        let dialog = dialog.set_file_name(&name);
        match ext {
            Some(ext) => {
                dialog.add_filter(format!("{} {filter_suffix}", ext.to_uppercase()), &[&ext])
            }
            None => dialog,
        }
        .blocking_save_file()
    })
    .await
    .map_err(|err| i18n::err("保存对话框异常结束", "Save dialog exited unexpectedly", err))?;
    let Some(path) = fs_util::into_path(picked)? else {
        return Ok(None);
    };
    let data_dir = data_root(&state);
    let dir = path.parent().unwrap_or(Path::new(".")).to_path_buf();
    tokio::task::block_in_place(|| {
        check_outside(&dir, data_dir.as_deref())?;
        writes.begin(&dir, Target::Replace(path)).map_err(|err| {
            if is_en() {
                format!(
                    "Could not create temporary file in {}: {err}",
                    dir.display()
                )
            } else {
                format!("无法在 {} 中创建临时文件：{err}", dir.display())
            }
        })
    })
    .map(Some)
}

/// 记下目录供 save_dir_begin 使用，返回前端凭以写入的序号；同一目录复用已有序号，列表不会随保存次数增长
fn register_dir(dirs: &SaveDirs, path: PathBuf) -> Result<SaveDir, String> {
    let mut list = dirs
        .0
        .lock()
        .map_err(|_| t("保存目录列表不可用", "Save folder list is unavailable").to_string())?;
    let token = match list.iter().position(|p| *p == path) {
        Some(idx) => idx,
        None => {
            list.push(path.clone());
            list.len() - 1
        }
    };
    Ok(SaveDir {
        token,
        path: path.display().to_string(),
    })
}

/// 弹出目录选择框，记下所选目录供 save_dir_begin 使用；用户取消时返回 None
#[tauri::command]
pub async fn save_dir_pick(
    window: WebviewWindow,
    state: State<'_, StorageState>,
    dirs: State<'_, SaveDirs>,
) -> Result<Option<SaveDir>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || fs_util::pick_folder(window, None))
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
    let data_dir = data_root(&state);
    tokio::task::block_in_place(|| check_outside(&path, data_dir.as_deref()))?;
    register_dir(&dirs, path).map(Some)
}

/// 在 save_dir_pick 或 download_dir_use 登记的目录中开始一次分块写入，返回写入序号；
/// 提交时已有同名文件则加序号
#[tauri::command]
pub async fn save_dir_begin(
    dirs: State<'_, SaveDirs>,
    writes: State<'_, Writes>,
    token: usize,
    name: String,
) -> Result<u32, String> {
    check_name(&name)?;
    let dir = dirs
        .0
        .lock()
        .ok()
        .and_then(|list| list.get(token).cloned())
        .ok_or_else(|| t("保存目录无效", "Invalid save folder").to_string())?;
    tokio::task::block_in_place(|| {
        writes
            .begin(&dir, Target::Unique(dir.clone(), name.clone()))
            .map_err(|err| {
                if is_en() {
                    format!("Failed to create {name}: {err}")
                } else {
                    format!("创建 {name} 失败：{err}")
                }
            })
    })
}

/// 把请求体追加到写入序号（x-id 头）对应的临时文件
#[tauri::command]
pub async fn save_write(writes: State<'_, Writes>, request: Request<'_>) -> Result<(), String> {
    let bytes = body(&request)?;
    let id = crate::ipc_header(&request, "x-id")
        .parse::<u32>()
        .map_err(|_| write_gone().to_string())?;
    // 请求体借用自 IPC 消息，block_in_place 原地写入，不必再复制一份
    tokio::task::block_in_place(|| writes.write(id, bytes))
}

/// 写完全部分块后调用，返回实际写入的完整路径
#[tauri::command]
pub async fn save_commit(writes: State<'_, Writes>, id: u32) -> Result<String, String> {
    tokio::task::block_in_place(|| writes.commit(id)).map(|path| path.display().to_string())
}

/// 前端出错时调用，删除临时文件；序号不存在时什么也不做
#[tauri::command]
pub async fn save_abort(writes: State<'_, Writes>, id: u32) -> Result<(), String> {
    tokio::task::block_in_place(|| writes.abort(id));
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn rejects_paths_in_file_name() {
        assert!(is_plain_file_name("backup_2026-10-09.zip"));
        assert!(is_plain_file_name("收藏 图片.png"));
        assert!(is_plain_file_name("console.png"));
        assert!(is_plain_file_name("com10.png"));
        assert!(is_plain_file_name(&"图".repeat(255)));
        let long = "a".repeat(256);
        for name in [
            "a?.png",
            "a\u{1}.png",
            "a\tb.png",
            "con",
            "NUL.txt",
            "Com1.tar.gz",
            "lpt9",
            "aux .png",
            "a.zip.",
            "a.zip ",
            &long,
            "",
            ".",
            "..",
            "../a.zip",
            "a/b.zip",
            "a\\b.zip",
            "C:a.zip",
            "C:\\a.zip",
        ] {
            assert!(!is_plain_file_name(name), "{name}");
        }
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn chunked_write_replaces_existing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.zip");
        fs::write(&path, b"old").unwrap();
        let writes = Writes::default();
        let id = writes
            .begin(dir.path(), Target::Replace(path.clone()))
            .unwrap();
        writes.write(id, b"ne").unwrap();
        // 提交前原有文件不变，临时文件在同一目录中
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        writes.write(id, b"w").unwrap();
        assert_eq!(writes.commit(id).unwrap(), path);
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(entries(dir.path()), ["a.zip"]);
        // 提交后序号失效
        assert_eq!(writes.write(id, b"x").unwrap_err(), write_gone());
        assert_eq!(writes.commit(id).unwrap_err(), write_gone());
    }

    #[test]
    fn abort_and_clear_remove_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let writes = Writes::default();
        let target = || Target::Unique(dir.path().to_path_buf(), "a.zip".into());
        let a = writes.begin(dir.path(), target()).unwrap();
        let b = writes.begin(dir.path(), target()).unwrap();
        let c = writes.begin(dir.path(), target()).unwrap();
        assert_ne!(a, b);
        writes.write(a, b"x").unwrap();
        writes.abort(a);
        writes.abort(a);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        writes.clear();
        assert!(entries(dir.path()).is_empty());
        assert_eq!(writes.commit(b).unwrap_err(), write_gone());
        assert_eq!(writes.write(c, b"x").unwrap_err(), write_gone());
    }

    #[test]
    fn commit_failure_keeps_target_and_removes_temp() {
        let dir = tempfile::tempdir().unwrap();
        // 目标路径被目录占用，改名失败
        let path = dir.path().join("a.zip");
        fs::create_dir(&path).unwrap();
        let writes = Writes::default();
        let id = writes
            .begin(dir.path(), Target::Replace(path.clone()))
            .unwrap();
        writes.write(id, b"x").unwrap();
        assert!(writes.commit(id).is_err());
        assert!(path.is_dir());
        assert_eq!(entries(dir.path()), ["a.zip"]);
    }

    #[test]
    fn detects_paths_in_data_dir() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        fs::create_dir_all(data.join("images")).unwrap();
        assert!(in_data_dir(&data, &data));
        assert!(in_data_dir(&data.join("images"), &data));
        assert!(in_data_dir(&data.join("new").join("sub"), &data));
        // 经“..”绕回数据目录
        assert!(in_data_dir(
            &dir.path().join("other").join("..").join("data"),
            &data
        ));
        assert!(!in_data_dir(&dir.path().join("downloads"), &data));
        assert!(!in_data_dir(dir.path(), &data));
        // 仅名称前缀相同不算
        assert!(!in_data_dir(&dir.path().join("data2"), &data));
        assert_eq!(
            check_outside(&data.join("images"), Some(&data)).unwrap_err(),
            in_data_dir_error()
        );
        assert!(check_outside(&data, None).is_ok());
    }

    #[test]
    fn register_dir_reuses_token() {
        let dirs = SaveDirs::default();
        let a = register_dir(&dirs, PathBuf::from("C:\\a")).unwrap();
        let b = register_dir(&dirs, PathBuf::from("C:\\b")).unwrap();
        let again = register_dir(&dirs, PathBuf::from("C:\\a")).unwrap();
        assert_eq!((a.token, b.token, again.token), (0, 1, 0));
        assert_eq!(dirs.0.lock().unwrap().len(), 2);
    }

    #[test]
    fn numbers_duplicate_names() {
        let dir = tempfile::tempdir().unwrap();
        let writes = Writes::default();
        let save = |name: &str, bytes: &[u8]| {
            let target = Target::Unique(dir.path().to_path_buf(), name.into());
            let id = writes.begin(dir.path(), target).unwrap();
            writes.write(id, bytes).unwrap();
            let path = writes.commit(id).unwrap();
            path.file_name().unwrap().to_string_lossy().into_owned()
        };
        let names: Vec<_> = (0..3u8).map(|i| save("a.zip", &[i])).collect();
        assert_eq!(names, ["a.zip", "a (2).zip", "a (3).zip"]);
        // 已有文件不被覆盖
        assert_eq!(fs::read(dir.path().join("a.zip")).unwrap(), [0]);
        assert_eq!(fs::read(dir.path().join("a (3).zip")).unwrap(), [2]);
        assert_eq!(save("noext", b""), "noext");
        assert_eq!(save("noext", b""), "noext (2)");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 5);
    }
}
