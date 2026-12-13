//! 数据目录迁移复制、校验、清理与进度跟踪

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::time::Duration;

use crate::fs_util::{self, SystemDirs};
use crate::i18n::{self, is_en, t};
use crate::migrate;

#[cfg(windows)]
use super::dialog;
use super::validate::{check_target, write_pointer};

/// Progress::cancel 的取值：0 进行中，1 已取消，2 已开始切换、不能再取消
pub(super) const COMMITTED: i32 = 2;

#[derive(Default)]
pub(super) struct Progress {
    pub(super) done: AtomicU64,
    pub(super) total: AtomicU64,
    /// Windows 的 BOOL，直接交给 CopyFileExW 轮询，大文件复制到一半也能取消；取值见 COMMITTED
    pub(super) cancel: AtomicI32,
    pub(super) finished: AtomicBool,
}

impl Progress {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed) == 1
    }
}

fn cancelled() -> io::Error {
    io::Error::new(ErrorKind::Interrupted, t("已取消", "Canceled"))
}

/// 复制单个文件，目标已存在时报错；复制过程中按字节更新进度，单个大文件也不会长时间停在同一进度
#[cfg(windows)]
fn copy_file(src: &Path, dst: &Path, progress: &Progress) -> io::Result<()> {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Storage::FileSystem::{
        CopyFileExW, COPYPROGRESSROUTINE_PROGRESS, COPY_FILE_FAIL_IF_EXISTS,
        LPPROGRESS_ROUTINE_CALLBACK_REASON, PROGRESS_CONTINUE,
    };

    struct Ctx<'a> {
        progress: &'a Progress,
        start: u64,
    }

    unsafe extern "system" fn report(
        _total: i64,
        transferred: i64,
        _stream_size: i64,
        _stream_transferred: i64,
        _stream: u32,
        _reason: LPPROGRESS_ROUTINE_CALLBACK_REASON,
        _src: HANDLE,
        _dst: HANDLE,
        data: *const c_void,
    ) -> COPYPROGRESSROUTINE_PROGRESS {
        let ctx = unsafe { &*(data as *const Ctx) };
        ctx.progress
            .done
            .store(ctx.start + transferred as u64, Ordering::Relaxed);
        PROGRESS_CONTINUE
    }

    let ctx = Ctx {
        progress,
        start: progress.done.load(Ordering::Relaxed),
    };
    let ok = unsafe {
        CopyFileExW(
            fs_util::wide(src).as_ptr(),
            fs_util::wide(dst).as_ptr(),
            Some(report),
            &ctx as *const Ctx as *const c_void,
            progress.cancel.as_ptr(),
            COPY_FILE_FAIL_IF_EXISTS,
        )
    };
    if ok != 0 {
        return Ok(());
    }
    let err = io::Error::last_os_error();
    // ERROR_REQUEST_ABORTED：已取消，CopyFileExW 会删除未复制完的目标文件
    if err.raw_os_error() == Some(1235) {
        return Err(cancelled());
    }
    Err(err)
}

#[cfg(not(windows))]
fn copy_file(src: &Path, dst: &Path, _progress: &Progress) -> io::Result<()> {
    migrate::copy_file(src, dst)
}

/// 把文件内容写入磁盘（FlushFileBuffers 需要写权限）；只读文件临时去掉只读属性
pub(super) fn sync_file(path: &Path) -> io::Result<()> {
    let err = match fs::OpenOptions::new().write(true).open(path) {
        Ok(file) => return file.sync_all(),
        Err(err) => err,
    };
    let mut perms = fs::metadata(path)?.permissions();
    if err.kind() != ErrorKind::PermissionDenied || !perms.readonly() {
        return Err(err);
    }
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(path, perms.clone())?;
    let result = fs::OpenOptions::new()
        .write(true)
        .open(path)
        .and_then(|file| file.sync_all());
    perms.set_readonly(true);
    fs::set_permissions(path, perms)?;
    result
}

/// 逐个复制文件、核对大小并写入磁盘；遇到链接、复制失败或用户取消时立即返回错误
fn copy_tree(from: &Path, to: &Path, progress: &Progress) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if progress.cancelled() {
            return Err(cancelled());
        }
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        let meta = fs::symlink_metadata(&src)?;
        if meta.file_type().is_symlink() {
            let msg = if is_en() {
                format!(
                    "Cannot copy symbolic link in data folder: {}",
                    fs_util::shown(&src)
                )
            } else {
                format!("数据目录中有符号链接，无法复制：{}", fs_util::shown(&src))
            };
            return Err(io::Error::other(msg));
        }
        if meta.is_dir() {
            fs::create_dir(&dst)?;
            copy_tree(&src, &dst, progress)?;
            continue;
        }
        let start = progress.done.load(Ordering::Relaxed);
        copy_file(&src, &dst, progress).map_err(|err| match err.kind() {
            ErrorKind::Interrupted => err,
            kind => {
                let msg = if is_en() {
                    format!("Failed to copy {}: {err}", fs_util::shown(&src))
                } else {
                    format!("复制 {} 失败：{err}", fs_util::shown(&src))
                };
                io::Error::new(kind, msg)
            }
        })?;
        if fs::metadata(&dst)?.len() != meta.len() {
            let msg = if is_en() {
                format!("File size mismatch after copying {}", fs_util::shown(&src))
            } else {
                format!("{} 复制后大小不一致", fs_util::shown(&src))
            };
            return Err(io::Error::other(msg));
        }
        sync_file(&dst).map_err(|err| {
            let msg = if is_en() {
                format!("Failed to flush {} to disk: {err}", fs_util::shown(&dst))
            } else {
                format!("{} 写入磁盘失败：{err}", fs_util::shown(&dst))
            };
            io::Error::new(err.kind(), msg)
        })?;
        progress.done.store(start + meta.len(), Ordering::Relaxed);
    }
    Ok(())
}

/// 删除新目录中本次复制的内容。created 为本次新建的目录（由深到浅，第一个是新目录本身），为空表示新目录原本就有：
/// 本次新建的整个删除，上级只删空目录；原本就有的空目录只清空。删不干净时返回给用户的说明
fn discard(to: &Path, created: &[PathBuf]) -> Option<String> {
    let result = if created.is_empty() {
        fs::read_dir(to).and_then(|entries| {
            entries
                .flatten()
                .try_for_each(|entry| fs_util::remove_any(&entry.path()))
        })
    } else {
        fs::remove_dir_all(to)
    };
    for dir in created.iter().skip(1) {
        let _ = fs::remove_dir(dir);
    }
    result.err().map(|err| {
        log::warn!("新目录中未复制完的文件未能删除：{err}");
        t(
            "新目录中有未复制完的文件，可以删除。",
            "Incomplete files remain in the new folder and can be deleted.",
        )
        .to_string()
    })
}

/// 迁移失败：reason 为 None 表示用户取消；leftover 为新目录中未能删除的副本的说明
#[derive(Debug, PartialEq)]
pub(super) struct Failure {
    pub(super) reason: Option<String>,
    pub(super) leftover: Option<String>,
}

impl Failure {
    pub(super) fn new(reason: impl Into<String>) -> Self {
        Self {
            reason: Some(reason.into()),
            leftover: None,
        }
    }

    pub(super) fn cancelled() -> Self {
        Self {
            reason: None,
            leftover: None,
        }
    }

    fn discarding(mut self, to: &Path, created: &[PathBuf]) -> Self {
        self.leftover = discard(to, created);
        self
    }
}

/// 复制并校验，返回本次新建的目录；失败时已删除本次复制的内容
fn copy_verified(
    from: &Path,
    to: &Path,
    base: &Path,
    progress: &Progress,
) -> Result<Vec<PathBuf>, Failure> {
    check_target(to, from, base, &SystemDirs::default()).map_err(Failure::new)?;
    let stats = migrate::dir_stats(from, false);
    progress.total.store(stats.bytes, Ordering::Relaxed);
    let created: Vec<PathBuf> = to
        .ancestors()
        .take_while(|dir| !dir.exists())
        .map(Path::to_path_buf)
        .collect();
    if let Err(err) = fs::create_dir_all(to) {
        return Err(Failure::new(i18n::err(
            "无法创建新目录",
            "Could not create the new folder",
            err,
        ))
        .discarding(to, &created));
    }
    // 规范化为带 \\?\ 前缀的绝对路径，支持超过 260 个字符的长路径
    let result = from.canonicalize().and_then(|src| {
        copy_tree(&src, &to.canonicalize()?, progress)?;
        if migrate::dir_stats(to, false) != stats {
            return Err(io::Error::other(t(
                "复制结果与原目录不一致",
                "Copied data does not match the original folder",
            )));
        }
        Ok(())
    });
    match result {
        Ok(()) => Ok(created),
        Err(err) if err.kind() == ErrorKind::Interrupted => {
            Err(Failure::cancelled().discarding(to, &created))
        }
        Err(err) => Err(Failure::new(err.to_string()).discarding(to, &created)),
    }
}

/// 复制、校验、写入指向文件（内容为确认时记下的 pointer，保证与标记第 4 行一致），最后删除原目录。
/// 返回原目录未能完全删除时的说明
pub(super) fn change(
    base: &Path,
    from: &Path,
    to: &Path,
    pointer: Option<&str>,
    progress: &Progress,
) -> Result<Option<String>, Failure> {
    let created = copy_verified(from, to, base, progress)?;
    // 之后不能再取消；取消标志已设置时按取消处理，保证进度框显示的状态与结果一致
    if progress
        .cancel
        .compare_exchange(0, COMMITTED, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return Err(Failure::cancelled().discarding(to, &created));
    }
    if let Err(err) = write_pointer(base, pointer) {
        let failure = Failure::new(i18n::err(
            "无法写入数据目录设置",
            "Could not save data folder setting",
            err,
        ));
        return Err(failure.discarding(to, &created));
    }
    Ok(fs::remove_dir_all(from).err().map(|err| err.to_string()))
}

/// 等待发起更改的旧进程退出，以及 WebView2 的浏览器进程释放 lockfile（它们在主程序退出后才陆续退出）
#[cfg(windows)]
pub(super) fn wait_previous(
    pid: Option<u32>,
    from: &Path,
    progress: &Progress,
) -> Result<(), Failure> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };

    // 打不开说明进程已经退出
    let handle = pid.map_or(std::ptr::null_mut(), |pid| unsafe {
        OpenProcess(PROCESS_SYNCHRONIZE, 0, pid)
    });
    if !handle.is_null() {
        let mut exited = false;
        for _ in 0..300 {
            if unsafe { WaitForSingleObject(handle, 100) } == WAIT_OBJECT_0 {
                exited = true;
                break;
            }
            if progress.cancelled() {
                break;
            }
        }
        unsafe { CloseHandle(handle) };
        if progress.cancelled() {
            return Err(Failure::cancelled());
        }
        if !exited {
            log::warn!("原来的客户端进程 30 秒内没有退出");
            return Err(Failure::new(t(
                "客户端未能及时退出",
                "The previous app instance did not exit in time",
            )));
        }
    }
    let lockfile = from.join("webview").join("EBWebView").join("lockfile");
    for _ in 0..150 {
        if progress.cancelled() {
            return Err(Failure::cancelled());
        }
        match fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&lockfile)
        {
            // ERROR_SHARING_VIOLATION
            Err(err) if err.raw_os_error() == Some(32) => {
                std::thread::sleep(Duration::from_millis(100))
            }
            _ => return Ok(()),
        }
    }
    log::warn!("WebView2 15 秒内没有释放原数据目录");
    Err(Failure::new(t(
        "原数据目录仍被占用",
        "The previous data folder is still in use",
    )))
}

#[cfg(not(windows))]
pub(super) fn wait_previous(
    _pid: Option<u32>,
    _from: &Path,
    _progress: &Progress,
) -> Result<(), Failure> {
    Ok(())
}

/// 在后台线程迁移；超过半秒未完成时在主线程显示进度框（此时还没有创建任何窗口）
pub(super) fn with_progress(
    progress: &Progress,
    work: impl FnOnce() -> Result<Option<String>, Failure> + Send,
) -> Result<Option<String>, Failure> {
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            let result = work();
            progress.finished.store(true, Ordering::Release);
            result
        });
        for _ in 0..10 {
            if worker.is_finished() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        #[cfg(windows)]
        if !worker.is_finished() {
            dialog::progress(progress);
        }
        worker.join().unwrap_or_else(|_| {
            Err(Failure::new(t(
                "迁移线程异常结束",
                "Migration thread exited unexpectedly",
            )))
        })
    })
}
