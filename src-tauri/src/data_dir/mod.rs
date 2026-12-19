//! 数据目录的位置：默认为安装目录下的 data/（开发版为 src-tauri/dev-data/），可在设置中更改。
//! 更改后的位置写在安装目录的 data-dir 文件中：一行路径，UTF-8；
//! 安装在可移动设备上且与安装目录同盘时省略盘符（以 \ 开头），U 盘换了盘符也能找到；其他情况写完整路径。
//! 更改流程：设置页选好新目录并确认后，写入 data-dir.pending 并重启；下次启动时在初始化日志、存储和窗口之前，
//! 把原目录完整复制到新目录、逐个核对大小并写入磁盘，全部成功后才改写 data-dir、删除原目录。
//! WebView2 的数据目录只能在创建时指定，运行中 SQLite 和 WebView2 也锁着各自的文件，所以只在启动时迁移。
//! 任何一步失败都删除新目录中本次复制的内容、继续使用原目录，并在启动后提示原因

#[cfg(windows)]
mod dialog;
#[cfg(test)]
mod tests;
mod transfer;
mod validate;

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::fs_util::{self, SystemDirs};
use crate::i18n::{self, is_en, t};
use crate::migrate;

use transfer::{change, wait_previous, with_progress, Failure, Progress};
use validate::{
    check_target, parse_pointer, pointer_text, read_pointer, removable_base, resolve, same_path,
    write_atomic, Problem, POINTER,
};

/// 已确认、待下次启动迁移：原目录、新目录、发起更改的进程号、迁移完成后要写入的指向文件内容
/// （新目录是默认位置时为空行，表示删除指向文件），各占一行
const PENDING: &str = "data-dir.pending";
/// 迁移开始前由 PENDING 改名而来，迁移结束后删除；启动时仍存在说明上次迁移中途程序意外退出
const RUNNING: &str = "data-dir.migrating";
/// 迁移期间独占打开，防止同时启动的第二个实例也去迁移
const LOCK: &str = "data-dir.lock";

static CURRENT: OnceLock<PathBuf> = OnceLock::new();
static CUSTOM: AtomicBool = AtomicBool::new(false);
static NOTICES: Mutex<Vec<Notice>> = Mutex::new(Vec::new());

/// 启动时确定数据目录的结果，前端加载后取走并提示。kind 为 success 或 warning；
/// message 是一句话结论（可含 **加粗**），paths 为 [标签, 路径]，details 为原因或补充说明，每项一段
#[derive(Debug, Clone, Serialize)]
pub struct Notice {
    kind: &'static str,
    title: String,
    message: String,
    paths: Vec<(String, String)>,
    details: Vec<String>,
}

fn notice(
    kind: &'static str,
    title: &str,
    message: &str,
    paths: &[(&str, &Path)],
    details: Vec<String>,
) -> Option<Notice> {
    Some(Notice {
        kind,
        title: title.into(),
        message: message.into(),
        paths: paths
            .iter()
            .map(|(label, path)| (label.to_string(), path.display().to_string()))
            .collect(),
        details,
    })
}

/// 发布版为 exe 所在目录；debug 构建（含 tauri dev）为 src-tauri/
pub fn base_dir() -> io::Result<PathBuf> {
    if cfg!(debug_assertions) {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    }
    let exe = std::env::current_exe()?;
    exe.parent().map(Path::to_path_buf).ok_or_else(|| {
        io::Error::other(t(
            "无法确定程序所在目录",
            "Could not determine application folder",
        ))
    })
}

fn default_dir(base: &Path) -> PathBuf {
    base.join(if cfg!(debug_assertions) {
        "dev-data"
    } else {
        "data"
    })
}

/// 本次运行使用的数据目录：prepare 之后固定不变；之前（或单元测试中）为默认位置
pub fn current() -> io::Result<PathBuf> {
    if let Some(dir) = CURRENT.get() {
        return Ok(dir.clone());
    }
    base_dir().map(|base| default_dir(&base))
}

fn run_pending(base: &Path, current: &Path) -> (PathBuf, Option<Notice>) {
    let failed = |failure: Failure, to: &Path| {
        let (title, mut details) = match failure.reason {
            None => (
                t("已取消更改数据目录", "Data folder change canceled"),
                vec![],
            ),
            Some(reason) => (
                t("更改数据目录失败", "Failed to change data folder"),
                vec![i18n::err("原因", "Reason", reason)],
            ),
        };
        details.extend(failure.leftover);
        let mut rows = vec![(t("原目录", "Previous folder"), current)];
        if !to.as_os_str().is_empty() {
            rows.push((t("新目录", "New folder"), to));
        }
        let notice = notice(
            "warning",
            title,
            t(
                "数据仍在原目录。",
                "Your data remains in the previous folder.",
            ),
            &rows,
            details,
        );
        (current.to_path_buf(), notice)
    };
    let (pending, running) = (base.join(PENDING), base.join(RUNNING));
    // 先改名再迁移：中途程序意外退出时，下次启动不会重复迁移，而是提示上次未完成
    if let Err(err) = fs::rename(&pending, &running) {
        let _ = fs::remove_file(&pending);
        return failed(Failure::new(err.to_string()), Path::new(""));
    }
    let text = fs::read_to_string(&running).unwrap_or_default();
    // 用 split 而不是 lines：第 4 行为空（迁到默认目录）时也要读出来
    let mut lines = text.split('\n').map(|line| line.trim_end_matches('\r'));
    let from = PathBuf::from(lines.next().unwrap_or_default());
    let to = PathBuf::from(lines.next().unwrap_or_default());
    let pid = lines.next().and_then(|line| line.trim().parse().ok());
    // 第 4 行是确认时算好的指向文件内容（空行表示删除）；旧格式没有这一行时现算
    // 空行只在新目录确实是默认目录时才表示删除；3 行旧格式以换行结尾时 split 也会读出空的第 4 行
    let pointer = match lines.next() {
        Some(line) if !line.is_empty() || same_path(&to, &default_dir(base)) => {
            (!line.is_empty()).then(|| line.to_string())
        }
        _ => pointer_text(base, &to, removable_base(base)),
    };
    let result = if from.as_os_str().is_empty()
        || to.as_os_str().is_empty()
        || fs_util::normalize(&from) != fs_util::normalize(current)
    {
        Err(Failure::new(t(
            "数据目录在确认更改后发生了变化",
            "The data folder changed after the move was confirmed",
        )))
    } else {
        let progress = Progress::default();
        with_progress(&progress, || {
            wait_previous(pid, &from, &progress)?;
            change(base, &from, &to, pointer.as_deref(), &progress)
        })
    };
    let _ = fs::remove_file(&running);
    match result {
        Ok(None) => {
            let msg = t("数据目录已更改", "Data folder changed");
            let notice = notice("success", msg, msg, &[], vec![]);
            (to, notice)
        }
        Ok(Some(detail)) => {
            log::warn!("原数据目录未能完全删除：{detail}");
            let notice = notice(
                "warning",
                t("数据目录已更改", "Data folder changed"),
                t(
                    "原目录未能清理完成，可以手动删除。",
                    "The previous folder could not be completely removed and can be deleted manually.",
                ),
                &[
                    (t("新目录", "New folder"), &to),
                    (t("原目录", "Previous folder"), &from),
                ],
                vec![],
            );
            (to, notice)
        }
        Err(failure) => failed(failure, &to),
    }
}

/// 上次迁移中途意外退出时的提示。写指向文件是最后一步：启动时读到的指向文件原始内容（询问“改用默认目录”之前记下）
/// 与标记第 4 行完全相同，才说明已经写好；不能按路径推断，同名换盘、省略盘符时都无法区分原目录和新目录
fn interrupted(
    base: &Path,
    dir: &Path,
    pointer: &io::Result<Option<String>>,
    text: &str,
) -> Option<Notice> {
    // 用 split 而不是 lines：第 4 行为空（迁到默认目录）时也要读出来，与没有第 4 行的旧格式区分
    let mut lines = text.split('\n').map(|line| line.trim_end_matches('\r'));
    let from = Path::new(lines.next().unwrap_or_default());
    let to = Path::new(lines.next().unwrap_or_default());
    let expected = lines.nth(1);
    let rows = [
        (t("原目录", "Previous folder"), from),
        (t("新目录", "New folder"), to),
    ];
    let title = t(
        "上次更改数据目录未完成",
        "Previous data folder change did not finish",
    );
    let (Some(expected), Ok(raw)) = (expected, pointer) else {
        return notice(
            "warning",
            title,
            t(
                "无法确定是否已复制完成。请比较两个目录中的文件，确认新目录完整后再删除原目录。",
                "Could not confirm whether copying finished. Compare both folders and make sure the new folder is complete before deleting the previous one.",
            ),
            &rows,
            vec![],
        );
    };
    let written = match raw {
        None => expected.is_empty() && same_path(to, &default_dir(base)),
        Some(line) => !expected.is_empty() && line == expected,
    };
    if !written {
        return notice(
            "warning",
            title,
            t(
                "数据仍在原目录，新目录可以删除。",
                "Your data remains in the previous folder. The new folder can be deleted.",
            ),
            &rows,
            vec![],
        );
    }
    // 已写好：本次实际用上了指向文件记录的目录，才能提示原目录可以删除（唯一的入口）
    let recorded = match raw {
        None => default_dir(base),
        Some(line) => parse_pointer(base, line),
    };
    if same_path(dir, &recorded) {
        return notice(
            "warning",
            t("数据目录已更改", "Data folder changed"),
            t(
                "已切换到新目录，原目录可以删除。",
                "Switched to the new folder. The previous folder can be deleted.",
            ),
            &rows,
            vec![],
        );
    }
    notice(
        "warning",
        title,
        t(
            "数据已复制到新目录，但新目录现在无法访问。请勿删除原目录。",
            "Data was copied to the new folder, but it is currently inaccessible. Do not delete the previous folder.",
        ),
        &rows,
        vec![],
    )
}

/// 指向的目录无法使用时的选择
#[derive(Debug, Clone, Copy, PartialEq)]
enum Choice {
    Retry,
    /// 删除指向文件，改用默认目录
    UseDefault,
    /// 无法弹出对话框时：本次使用默认目录，指向文件保持不动
    Skip,
    Exit,
}

/// 迁移期间独占打开锁文件，关闭时自动删除
fn lock(base: &Path) -> io::Result<fs::File> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_DELETE_ON_CLOSE
        opts.share_mode(0).custom_flags(0x0400_0000);
    }
    opts.open(base.join(LOCK))
}

/// 确定数据目录，有待迁移的更改时先完成迁移。指向的目录无法使用时由 ask 询问用户
fn startup(
    base: &Path,
    dirs: &SystemDirs,
    ask: &mut dyn FnMut(&Problem) -> Choice,
) -> (PathBuf, Vec<Notice>) {
    // 询问中可能删除指向文件，先记下原始内容供判断上次中断的迁移
    let pointer = read_pointer(base);
    let default = default_dir(base);
    let mut notices = Vec::new();
    // 原来指向的目录，改用默认目录后写进提示，方便用户找回
    let recorded = match &pointer {
        Ok(Some(line)) => parse_pointer(base, line),
        _ => PathBuf::new(),
    };
    let rows: Vec<(&str, &Path)> = [
        (t("原数据目录", "Previous data folder"), recorded.as_path()),
        (t("默认目录", "Default folder"), default.as_path()),
    ]
    .into_iter()
    .filter(|(_, path)| !path.as_os_str().is_empty())
    .collect();
    let mut dir = loop {
        match resolve(base, dirs) {
            Ok(dir) => break dir,
            Err(problem) => match ask(&problem) {
                Choice::Retry => continue,
                Choice::UseDefault => {
                    let _ = fs::remove_file(base.join(POINTER));
                    notices.extend(notice(
                        "warning",
                        t("已改用默认数据目录", "Switched to default data folder"),
                        t(
                            "原目录中的图片和设置不会转移。",
                            "Images and settings in the previous folder will not be moved.",
                        ),
                        &rows,
                        vec![],
                    ));
                    break default.clone();
                }
                Choice::Skip => {
                    notices.extend(notice(
                        "warning",
                        t(
                            "本次使用默认数据目录",
                            "Using default data folder for this session",
                        ),
                        match problem {
                            Problem::Missing(_) => t(
                                "找不到原数据目录，本次使用默认目录。重新连接存储设备后，重启即可恢复。",
                                "Could not find the previous data folder, so the default folder is used for this session. Reconnect the storage device and restart to restore it.",
                            ),
                            Problem::Invalid { .. } => t(
                                "原数据目录设置无效，本次使用默认目录。",
                                "The previous data folder setting is invalid, so the default folder is used for this session.",
                            ),
                        },
                        &rows,
                        vec![],
                    ));
                    break default.clone();
                }
                Choice::Exit => std::process::exit(0),
            },
        }
    };
    // 数据目录确定后，若其中已有 data.db，以库中保存的语言设置为准（支持便携版跨设备）
    i18n::refresh_from_db(&dir);
    let running = base.join(RUNNING);
    if !base.join(PENDING).exists() && !running.exists() {
        return (dir, notices);
    }
    match lock(base) {
        // ERROR_SHARING_VIOLATION：同时启动的另一个实例正在迁移并显示进度，本实例直接退出
        Err(err) if cfg!(windows) && err.raw_os_error() == Some(32) => std::process::exit(0),
        Err(err) => {
            let _ = fs::remove_file(base.join(PENDING));
            let detail = if is_en() {
                format!("Reason: Cannot write to installation folder ({err})")
            } else {
                format!("原因：无法写入安装目录（{err}）")
            };
            notices.extend(notice(
                "warning",
                t("更改数据目录失败", "Failed to change data folder"),
                t(
                    "数据仍在原目录。",
                    "Your data remains in the previous folder.",
                ),
                &[(t("原目录", "Previous folder"), &dir)],
                vec![detail],
            ));
        }
        Ok(_lock) => {
            if let Ok(text) = fs::read_to_string(&running) {
                notices.extend(interrupted(base, &dir, &pointer, &text));
                let _ = fs::remove_file(&running);
            }
            if base.join(PENDING).exists() {
                let (next, result) = run_pending(base, &dir);
                dir = next;
                notices.extend(result);
            }
        }
    }
    (dir, notices)
}

/// 启动时最先调用
pub fn prepare() {
    i18n::init_from_saved();
    let Ok(base) = base_dir() else {
        return;
    };
    let default = default_dir(&base);
    #[cfg(windows)]
    let mut ask = |problem: &Problem| dialog::ask(problem, &default);
    #[cfg(not(windows))]
    let mut ask = |_: &Problem| Choice::Skip;
    let (dir, notices) = startup(&base, &fs_util::env_dirs(), &mut ask);
    CUSTOM.store(
        fs_util::normalize(&dir) != fs_util::normalize(&default),
        Ordering::Relaxed,
    );
    let _ = CURRENT.set(dir);
    for notice in &notices {
        eprintln!("[data-dir] {} {}", notice.message, notice.details.join(" "));
    }
    *NOTICES.lock().unwrap_or_else(|err| err.into_inner()) = notices;
}

#[cfg(target_os = "android")]
pub fn prepare_android(base: PathBuf) -> io::Result<()> {
    i18n::init_from_saved();
    let dir = base.join("data");
    fs::create_dir_all(&dir)?;
    i18n::refresh_from_db(&dir);
    let _ = CURRENT.set(dir);
    Ok(())
}

/// 启动后记入日志（prepare 时日志尚未初始化）
pub fn log_notice() {
    for notice in NOTICES.lock().unwrap_or_else(|err| err.into_inner()).iter() {
        if notice.kind == "warning" {
            log::warn!(
                "{}：{} {}",
                notice.title,
                notice.message,
                notice.details.join(" ")
            );
        }
    }
}

#[derive(Serialize)]
pub struct Startup {
    notices: Vec<Notice>,
    /// 数据目录不是默认位置：存储不可用时前端只建议更改数据目录，不建议重装
    custom: bool,
}

/// 启动时确定数据目录的提示，只返回一次
#[tauri::command]
pub fn data_dir_notice() -> Startup {
    Startup {
        notices: std::mem::take(&mut *NOTICES.lock().unwrap_or_else(|err| err.into_inner())),
        custom: CUSTOM.load(Ordering::Relaxed),
    }
}

/// 已选择、待确认的新数据目录，前端无法指定其他目录
#[derive(Default)]
pub struct PickedDir(Mutex<Option<PathBuf>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDirChange {
    from: String,
    to: String,
    files: u64,
    bytes: u64,
    /// 不能使用所选目录的原因
    blocked: Option<String>,
}

/// 弹出目录选择框选择新数据目录，校验通过后返回原目录、新目录与数据大小；用户取消时返回 None
#[tauri::command]
pub async fn data_dir_pick(
    window: WebviewWindow,
    picked: State<'_, PickedDir>,
) -> Result<Option<DataDirChange>, String> {
    picked
        .0
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .take();
    let base = base_dir().map_err(|err| {
        i18n::err(
            "无法定位安装目录",
            "Could not locate installation folder",
            err,
        )
    })?;
    let from = current()
        .map_err(|err| i18n::err("无法定位数据目录", "Could not locate data folder", err))?;
    let dirs = fs_util::system_dirs(window.app_handle());
    let start = from.parent().map(Path::to_path_buf);
    let chosen = tauri::async_runtime::spawn_blocking(move || fs_util::pick_folder(window, start))
        .await
        .map_err(|err| {
            i18n::err(
                "目录选择框异常结束",
                "Folder picker exited unexpectedly",
                err,
            )
        })??;
    let Some(to) = chosen else {
        return Ok(None);
    };
    let checked = tokio::task::block_in_place(|| {
        check_target(&to, &from, &base, &dirs).map(|()| migrate::dir_stats(&from, false))
    });
    let (stats, blocked) = match checked {
        Ok(stats) => {
            *picked.0.lock().unwrap_or_else(|err| err.into_inner()) = Some(to.clone());
            (stats, None)
        }
        Err(reason) => (migrate::DirStats::default(), Some(reason)),
    };
    Ok(Some(DataDirChange {
        from: from.display().to_string(),
        to: to.display().to_string(),
        files: stats.files,
        bytes: stats.bytes,
        blocked,
    }))
}

/// 确认更改：记下待迁移的新目录并重启，由下次启动完成迁移
#[tauri::command]
pub async fn data_dir_change(app: AppHandle, picked: State<'_, PickedDir>) -> Result<(), String> {
    let to = picked
        .0
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .take()
        .ok_or_else(|| {
            t(
                "没有待确认的新数据目录，请重新选择。",
                "No pending data folder change. Please choose a folder again.",
            )
            .to_string()
        })?;
    let base = base_dir().map_err(|err| {
        i18n::err(
            "无法定位安装目录",
            "Could not locate installation folder",
            err,
        )
    })?;
    let from = current()
        .map_err(|err| i18n::err("无法定位数据目录", "Could not locate data folder", err))?;
    let dirs = fs_util::system_dirs(&app);
    tokio::task::block_in_place(|| {
        check_target(&to, &from, &base, &dirs)?;
        let text = format!(
            "{}\n{}\n{}\n{}",
            from.display(),
            to.display(),
            std::process::id(),
            pointer_text(&base, &to, removable_base(&base)).unwrap_or_default()
        );
        write_atomic(&base.join(PENDING), &text).map_err(|err| {
            if is_en() {
                format!(
                    "Could not start changing the data folder. Make sure the installation folder is writable and try again. ({err})"
                )
            } else {
                format!("无法开始更改数据目录，请确认安装目录可以写入后重试。（{err}）")
            }
        })
    })?;
    // 触发正常退出流程（单实例锁、未完成的保存等在 Exit 事件中清理），随后启动新进程
    app.request_restart();
    Ok(())
}
