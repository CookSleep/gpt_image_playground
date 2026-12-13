//! 驱动器属性、数据目录指向文件读写与目标位置校验

use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Component, Path, PathBuf, Prefix};

use crate::fs_util::{self, SystemDirs};
use crate::i18n::{self, is_en, t};

use super::default_dir;

pub(super) const POINTER: &str = "data-dir";

pub(super) fn network() -> &'static str {
    t("不支持网络位置。", "Network locations are not supported.")
}
pub(super) fn root() -> &'static str {
    t("不能使用磁盘根目录。", "Cannot use a drive root.")
}
pub(super) fn protected() -> &'static str {
    t(
        "不能使用用户文件夹或 AppData。",
        "Cannot use the user profile folder or AppData.",
    )
}
pub(super) fn known() -> &'static str {
    t(
        "不能直接使用下载、图片、文档等系统文件夹，可以在里面新建一个。",
        "Cannot use system folders like Downloads, Pictures, or Documents directly; create a subfolder inside instead.",
    )
}
pub(super) fn system() -> &'static str {
    t(
        "不能使用 Windows、Program Files 等系统位置。",
        "Cannot use system locations such as Windows or Program Files.",
    )
}
pub(super) fn cloud() -> &'static str {
    t(
        "不能使用 OneDrive 等云同步文件夹。",
        "Cannot use cloud-synced folders such as OneDrive.",
    )
}
pub(super) fn in_install() -> &'static str {
    t(
        "不能使用安装目录，卸载时可能被删除。",
        "Cannot use the installation folder because it may be deleted on uninstall.",
    )
}
pub(super) fn same() -> &'static str {
    t(
        "与当前数据目录相同。",
        "This is already the current data folder.",
    )
}
pub(super) fn nested() -> &'static str {
    t(
        "不能与当前数据目录互相包含。",
        "Cannot be inside or contain the current data folder.",
    )
}
pub(super) fn not_empty() -> &'static str {
    t("请选择一个空文件夹。", "Please choose an empty folder.")
}

fn disk(path: &Path) -> Option<u8> {
    match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                Some(letter.to_ascii_uppercase())
            }
            _ => None,
        },
        _ => None,
    }
}

/// UNC 路径、映射的网络驱动器等网络位置：SQLite 在网络文件系统上容易损坏
pub(super) fn is_network(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    match prefix.kind() {
        Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::DeviceNS(_) => true,
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => is_remote_drive(letter),
        Prefix::Verbatim(_) => false,
    }
}

#[cfg(windows)]
fn is_remote_drive(letter: u8) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let root = fs_util::wide(format!("{}:\\", letter as char));
    // DRIVE_REMOTE
    unsafe { GetDriveTypeW(root.as_ptr()) == 4 }
}

#[cfg(not(windows))]
fn is_remote_drive(_letter: u8) -> bool {
    false
}

/// 规范化后忽略大小写比较完整路径
pub(super) fn same_path(a: &Path, b: &Path) -> bool {
    let full = |path: &Path| fs_util::normalize(path).to_string_lossy().to_lowercase();
    full(a) == full(b)
}

/// 盘符对应的设备是否为可移动设备：GetDriveTypeW 为 DRIVE_REMOVABLE（U 盘），或者总线类型为 USB
/// （报告为固定磁盘的 USB 移动硬盘、移动固态硬盘）。查询失败一律按不可移动处理
#[cfg(windows)]
pub(super) fn is_removable_drive(letter: u8) -> bool {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        BusTypeUsb, CreateFileW, GetDriveTypeW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Ioctl::{
        PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_QUERY_PROPERTY,
        STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_QUERY,
    };
    use windows_sys::Win32::System::IO::DeviceIoControl;

    let root = fs_util::wide(format!("{}:\\", letter as char));
    // DRIVE_REMOVABLE
    if unsafe { GetDriveTypeW(root.as_ptr()) } == 2 {
        return true;
    }
    // 打开卷设备只为查询属性，不需要读写权限
    let volume = fs_util::wide(format!("\\\\.\\{}:", letter as char));
    let handle = unsafe {
        CreateFileW(
            volume.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return false;
    }
    let query = STORAGE_PROPERTY_QUERY {
        PropertyId: StorageDeviceProperty,
        QueryType: PropertyStandardQuery,
        AdditionalParameters: [0],
    };
    // 描述符后面跟着厂商、型号等字符串，留足空间；这里只读取固定部分的 BusType
    #[repr(C)]
    struct Output {
        desc: STORAGE_DEVICE_DESCRIPTOR,
        extra: [u8; 1024],
    }
    let mut out: Output = unsafe { std::mem::zeroed() };
    let mut returned = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_STORAGE_QUERY_PROPERTY,
            &query as *const STORAGE_PROPERTY_QUERY as *const c_void,
            size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            &mut out as *mut Output as *mut c_void,
            size_of::<Output>() as u32,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    unsafe { CloseHandle(handle) };
    let filled = std::mem::offset_of!(STORAGE_DEVICE_DESCRIPTOR, BusType) + 4;
    ok != 0 && returned as usize >= filled && out.desc.BusType == BusTypeUsb
}

#[cfg(not(windows))]
pub(super) fn is_removable_drive(_letter: u8) -> bool {
    false
}

/// 安装目录是否在可移动设备上
pub(super) fn removable_base(base: &Path) -> bool {
    disk(base).is_some_and(is_removable_drive)
}

/// 指向文件中记录的文本：新目录是默认位置时为 None（删除指向文件）。
/// 只有安装在可移动设备上、且新目录与安装目录同盘时才省略盘符，U 盘换了盘符也能找到；
/// 普通安装写完整路径，整个安装文件夹挪到别的盘后数据目录仍然有效
pub(super) fn pointer_text(base: &Path, to: &Path, removable: bool) -> Option<String> {
    if fs_util::normalize(to) == fs_util::normalize(&default_dir(base)) {
        return None;
    }
    let text = to.display().to_string();
    match (disk(base), disk(to)) {
        (Some(a), Some(b)) if removable && a == b && text.as_bytes().get(1) == Some(&b':') => {
            Some(text[2..].to_string())
        }
        _ => Some(text),
    }
}

/// 省略了盘符的路径补上安装目录的盘符
pub(super) fn parse_pointer(base: &Path, line: &str) -> PathBuf {
    if line.starts_with('\\') && !line.starts_with("\\\\") {
        if let Some(Component::Prefix(prefix)) = base.components().next() {
            let mut path = prefix.as_os_str().to_owned();
            path.push(line);
            return PathBuf::from(path);
        }
    }
    PathBuf::from(line)
}

/// 指向文件的第一行；不存在时为 None
pub(super) fn read_pointer(base: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(base.join(POINTER)) {
        Ok(text) => Ok(Some(
            text.trim_start_matches('\u{feff}')
                .lines()
                .next()
                .unwrap_or_default()
                .trim()
                .to_string(),
        )),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

/// 无效指向涉及的对象类型，供启动对话框区分展示标签和是否展示原目录
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum InvalidKind {
    Pointer,
    DataDir,
}

/// 指向文件指向的目录无法使用的原因
#[derive(Debug, PartialEq)]
pub(super) enum Problem {
    /// 目录不存在或无法访问，例如存储设备未连接
    Missing(PathBuf),
    /// 指向文件损坏，或指向的位置不能用作数据目录；kind、path 说明涉及的文件或目录
    Invalid {
        reason: String,
        kind: InvalidKind,
        path: PathBuf,
    },
}

/// 读取 data-dir 确定数据目录；不存在时为默认位置
pub(super) fn resolve(base: &Path, dirs: &SystemDirs) -> Result<PathBuf, Problem> {
    let pointer = base.join(POINTER);
    let invalid = |reason: String, kind, path: &Path| Problem::Invalid {
        reason,
        kind,
        path: path.to_path_buf(),
    };
    let line = match read_pointer(base) {
        Ok(None) => return Ok(default_dir(base)),
        Ok(Some(line)) => line,
        Err(err) => {
            return Err(invalid(
                i18n::err(
                    "无法读取数据目录设置",
                    "Could not read data folder setting",
                    err,
                ),
                InvalidKind::Pointer,
                &pointer,
            ));
        }
    };
    let dir = parse_pointer(base, &line);
    if !dir.is_absolute() {
        return Err(invalid(
            t(
                "数据目录设置中记录的不是有效的文件夹路径。",
                "The saved data folder setting does not contain a valid folder path.",
            )
            .into(),
            InvalidKind::Pointer,
            &pointer,
        ));
    }
    if is_network(&dir) {
        return Err(invalid(
            t(
                "数据目录位于网络位置，不支持。",
                "Network locations are not supported for the data folder.",
            )
            .into(),
            InvalidKind::DataDir,
            &dir,
        ));
    }
    if !dir.is_dir() {
        return Err(Problem::Missing(dir));
    }
    let real = fs_util::normalize(&dir);
    if let Some(reason) = location_block(&real, &fs_util::normalize(base), dirs) {
        let msg = if is_en() {
            format!("The data folder is in an unsupported location. {reason}")
        } else {
            format!("数据目录位于不支持的位置。{reason}")
        };
        return Err(invalid(msg, InvalidKind::DataDir, &dir));
    }
    Ok(dir)
}

/// 写入并落盘后再改名，避免断电留下损坏或空的文件；任一步失败时删除临时文件
pub(super) fn write_atomic(path: &Path, text: &str) -> io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let mut file = fs::File::create(&tmp)?;
    let written = file
        .write_all(text.as_bytes())
        .and_then(|()| file.sync_all());
    // Windows 下需先关闭文件句柄再删除或改名
    drop(file);
    if let Err(err) = written.and_then(|()| fs::rename(&tmp, path)) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// 写入指向文件；text 为 None 时删除（新目录是默认位置）
pub(super) fn write_pointer(base: &Path, text: Option<&str>) -> io::Result<()> {
    let pointer = base.join(POINTER);
    match text {
        Some(text) => write_atomic(&pointer, text),
        None => match fs::remove_file(&pointer) {
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
            other => other,
        },
    }
}

/// 位置本身不能作为数据目录的原因，参数均已规范化；不检查是否为空，也不涉及当前数据目录
fn location_block(dir: &Path, base: &Path, dirs: &SystemDirs) -> Option<&'static str> {
    if is_network(dir) {
        return Some(network());
    }
    if dir.parent().is_none() {
        return Some(root());
    }
    if dirs.protected.iter().any(|d| d.starts_with(dir)) {
        return Some(protected());
    }
    if dirs.known.iter().any(|d| d.starts_with(dir)) {
        return Some(known());
    }
    if dirs.system.iter().any(|d| fs_util::is_nested(d, dir)) {
        return Some(system());
    }
    if dirs.cloud.iter().any(|d| fs_util::is_nested(d, dir)) {
        return Some(cloud());
    }
    if fs_util::is_nested(dir, base) && dir != default_dir(base) {
        return Some(in_install());
    }
    None
}

/// 不能作为新数据目录的原因，参数均已规范化
pub(super) fn target_block(
    to: &Path,
    current: &Path,
    base: &Path,
    dirs: &SystemDirs,
) -> Option<&'static str> {
    if to == current {
        return Some(same());
    }
    // 当前数据目录可能在安装目录下（默认位置），这时优先说明包含关系
    let install_msg = in_install();
    match location_block(to, base, dirs) {
        Some(reason) if reason == install_msg && fs_util::is_nested(to, current) => Some(nested()),
        None if fs_util::is_nested(to, current) => Some(nested()),
        other => other,
    }
}

/// 新数据目录必须是绝对路径、为空或不存在，且不违反 target_block 中的规则
pub(super) fn check_target(
    to: &Path,
    current: &Path,
    base: &Path,
    dirs: &SystemDirs,
) -> Result<(), String> {
    let real = fs_util::normalize(to);
    if !to.is_absolute() || real.components().any(|c| c == Component::ParentDir) {
        return Err(t("请选择一个文件夹。", "Please choose a folder.").into());
    }
    if is_network(to) {
        return Err(network().into());
    }
    let base = fs_util::normalize(base);
    if let Some(reason) = target_block(&real, &fs_util::normalize(current), &base, dirs) {
        return Err(reason.into());
    }
    if to.exists() && !to.is_dir() {
        return Err(t("请选择一个文件夹。", "Please choose a folder.").into());
    }
    match fs::read_dir(to).map(|mut entries| entries.next().is_none()) {
        Ok(true) => Ok(()),
        Ok(false) => Err(not_empty().into()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(i18n::err(
            "无法读取所选文件夹",
            "Could not read the selected folder",
            err,
        )),
    }
}
