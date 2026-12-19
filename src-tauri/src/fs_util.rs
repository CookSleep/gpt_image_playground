//! 底层路径与文件系统辅助函数：路径规范化、包含关系判断、显示路径格式化、
//! Windows 宽字符编码、重名序号生成、文件/目录删除、系统目录列表与目录选择对话框。
use std::ffi::OsStr;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
#[cfg(not(target_os = "android"))]
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_dialog::FilePath;

/// 目录可能尚不存在：规范化最近的已存在上级，再接上其余部分
pub(crate) fn normalize(path: &Path) -> PathBuf {
    let mut existing = path;
    let mut rest = Vec::new();
    loop {
        if let Ok(real) = existing.canonicalize() {
            return rest.iter().rev().fold(real, |acc, name| acc.join(name));
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name);
                existing = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// 两个已规范化的目录相同或一个位于另一个之中
pub(crate) fn is_nested(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

/// 提示中去掉规范化带来的 \\?\ 前缀，便于用户查找
pub(crate) fn shown(path: &Path) -> String {
    let raw = path.display().to_string();
    match raw.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string(),
    }
}

/// 编码为以 0 结尾的 UTF-16 切片，供 Windows 宽字符 API 使用
#[cfg(windows)]
pub(crate) fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

/// 删除文件或文件夹；只读文件先去掉只读属性
pub(crate) fn remove_any(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() {
        return fs::remove_dir_all(path);
    }
    match fs::remove_file(path) {
        Err(err) if err.kind() == ErrorKind::PermissionDenied && meta.permissions().readonly() => {
            let mut perms = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            fs::set_permissions(path, perms)?;
            fs::remove_file(path)
        }
        other => other,
    }
}

/// 按重名编号规则依次生成候选路径：原名，再依次为“名称 (2).扩展名”……（文件夹为“名称 (2)”），最多到 999
pub(crate) fn unique_candidates<'a>(
    dir: &'a Path,
    name: &'a OsStr,
    is_dir: bool,
) -> impl Iterator<Item = PathBuf> + 'a {
    let base = Path::new(name);
    let (stem, ext) = match (is_dir, base.file_stem(), base.extension()) {
        (false, Some(stem), Some(ext)) => (stem.to_string_lossy(), Some(ext.to_string_lossy())),
        _ => (name.to_string_lossy(), None),
    };
    std::iter::once(dir.join(name)).chain((2..=999).map(move |n| match &ext {
        Some(ext) => dir.join(format!("{stem} ({n}).{ext}")),
        None => dir.join(format!("{stem} ({n})")),
    }))
}

pub(crate) fn into_path(picked: Option<FilePath>) -> Result<Option<PathBuf>, String> {
    picked
        .map(|p| {
            p.into_path().map_err(|err| {
                crate::i18n::err(
                    "无法识别所选路径",
                    "Could not recognize the selected path",
                    err,
                )
            })
        })
        .transpose()
}

#[cfg(not(target_os = "android"))]
pub(crate) fn pick_folder(
    window: WebviewWindow,
    start: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let dialog = window.dialog().file();
    #[cfg(not(target_os = "android"))]
    let dialog = dialog.set_parent(&window);
    let picked = match start {
        Some(dir) => dialog.set_directory(dir),
        None => dialog,
    }
    .blocking_pick_folder();
    into_path(picked)
}

#[cfg(target_os = "android")]
pub(crate) fn pick_folder(
    _window: WebviewWindow,
    _start: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    Err(crate::i18n::t(
        "Android 暂不支持选择文件夹。",
        "Folder selection is not available on Android.",
    )
    .into())
}

/// 已规范化的系统目录：protected（用户主目录、AppData 下的 Roaming 和 Local）及其上级不能迁移；
/// 已知文件夹（下载、图片等）可以迁移内容，但保留文件夹本身，包含已知文件夹的上级目录不能迁移；
/// system（Windows、Program Files、ProgramData、临时文件夹）和 cloud（OneDrive）只用于限制数据目录的位置
#[derive(Default)]
pub(crate) struct SystemDirs {
    pub protected: Vec<PathBuf>,
    pub known: Vec<PathBuf>,
    pub system: Vec<PathBuf>,
    pub cloud: Vec<PathBuf>,
}

fn env_paths(names: &[&str]) -> Vec<PathBuf> {
    names
        .iter()
        .filter_map(std::env::var_os)
        .filter(|value| !value.is_empty())
        .map(|value| normalize(Path::new(&value)))
        .collect()
}

/// 只靠环境变量就能确定的系统目录，启动时（还没有 AppHandle）也能使用；不含已知文件夹
pub(crate) fn env_dirs() -> SystemDirs {
    let mut system = env_paths(&[
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ProgramData",
    ]);
    system.push(normalize(&std::env::temp_dir()));
    SystemDirs {
        protected: env_paths(&["USERPROFILE", "APPDATA", "LOCALAPPDATA"]),
        known: Vec::new(),
        system,
        cloud: env_paths(&["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]),
    }
}

pub(crate) fn system_dirs<R: Runtime>(app: &AppHandle<R>) -> SystemDirs {
    let path = app.path();
    let mut dirs = env_dirs();
    #[allow(unused_mut)]
    let mut known = vec![
        path.download_dir(),
        path.picture_dir(),
        path.document_dir(),
        path.video_dir(),
        path.audio_dir(),
        path.public_dir(),
    ];
    #[cfg(not(target_os = "android"))]
    known.push(path.desktop_dir());
    dirs.known = known
        .into_iter()
        .flatten()
        .map(|dir| normalize(&dir))
        .collect();
    dirs.protected.extend(
        [path.home_dir(), path.data_dir(), path.local_data_dir()]
            .into_iter()
            .flatten()
            .map(|dir| normalize(&dir)),
    );
    dirs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_nested_dirs() {
        let a = Path::new(r"C:\图片");
        assert!(is_nested(a, a));
        assert!(is_nested(a, &a.join("子目录")));
        assert!(is_nested(&a.join("子目录"), a));
        assert!(!is_nested(a, Path::new(r"C:\图片2")));
        assert!(!is_nested(a, Path::new(r"D:\图片")));
    }

    #[test]
    fn strips_verbatim_prefix_in_shown() {
        assert_eq!(shown(Path::new(r"\\?\C:\图片\a.png")), r"C:\图片\a.png");
        assert_eq!(
            shown(Path::new(r"\\?\UNC\server\share\a.png")),
            r"\\server\share\a.png"
        );
        assert_eq!(shown(Path::new(r"D:\data")), r"D:\data");
    }

    #[test]
    fn generates_unique_candidates() {
        let dir = Path::new("out");
        let file: Vec<_> = unique_candidates(dir, OsStr::new("a.png"), false)
            .take(3)
            .collect();
        assert_eq!(
            file,
            [
                dir.join("a.png"),
                dir.join("a (2).png"),
                dir.join("a (3).png")
            ]
        );
        let no_ext: Vec<_> = unique_candidates(dir, OsStr::new("noext"), false)
            .take(2)
            .collect();
        assert_eq!(no_ext, [dir.join("noext"), dir.join("noext (2)")]);
        let folder: Vec<_> = unique_candidates(dir, OsStr::new("v1.0"), true)
            .take(2)
            .collect();
        assert_eq!(folder, [dir.join("v1.0"), dir.join("v1.0 (2)")]);
        assert_eq!(
            unique_candidates(dir, OsStr::new("a.png"), false).count(),
            999
        );
    }
}
