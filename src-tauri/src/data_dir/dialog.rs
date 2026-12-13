//! 启动时（还没有窗口）使用的系统 TaskDialog

use std::path::Path;
use std::sync::atomic::Ordering;

use windows_sys::core::HRESULT;
use windows_sys::Win32::Foundation::{HWND, LPARAM, S_FALSE, S_OK, WPARAM};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::UI::Controls::{
    TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TDE_CONTENT, TDF_ALLOW_DIALOG_CANCELLATION,
    TDF_CALLBACK_TIMER, TDF_SHOW_PROGRESS_BAR, TDM_CLICK_BUTTON, TDM_ENABLE_BUTTON,
    TDM_SET_PROGRESS_BAR_POS, TDM_SET_PROGRESS_BAR_RANGE, TDM_UPDATE_ELEMENT_TEXT,
    TDN_BUTTON_CLICKED, TDN_CREATED, TDN_TIMER, TD_WARNING_ICON,
};
use windows_sys::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, SendMessageW, IDCANCEL};

use crate::fs_util::wide;
use crate::i18n::{is_en, t};

use super::transfer::{Progress, COMMITTED};
use super::validate::{InvalidKind, Problem};
use super::Choice;

const TITLE: &str = "GPT Image Playground";

fn size(bytes: u64) -> String {
    let mb = bytes as f64 / 1024.0 / 1024.0;
    if mb >= 1024.0 {
        return format!("{:.2} GB", mb / 1024.0);
    }
    format!("{mb:.1} MB")
}

type TaskDialogIndirect = unsafe extern "system" fn(
    *const TASKDIALOGCONFIG,
    *mut i32,
    *mut i32,
    *mut windows_sys::core::BOOL,
) -> HRESULT;

/// TaskDialogIndirect 只在 6.0 版通用控件中提供（应用的清单已声明），动态查找：
/// 静态导入时，没有清单的程序（例如单元测试）会因找不到入口点而无法启动
fn task_dialog() -> Option<TaskDialogIndirect> {
    let proc = unsafe {
        let lib = LoadLibraryW(wide("comctl32.dll").as_ptr());
        if lib.is_null() {
            return None;
        }
        GetProcAddress(lib, c"TaskDialogIndirect".as_ptr().cast())
    }?;
    // 窗口尚未创建，tao 还没设置 DPI 感知；先设置，避免对话框在高 DPI 屏幕上模糊
    unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    Some(unsafe {
        std::mem::transmute::<unsafe extern "system" fn() -> isize, TaskDialogIndirect>(proc)
    })
}

fn set_content(hwnd: HWND, text: &str) {
    let text = wide(text);
    unsafe {
        SendMessageW(
            hwnd,
            TDM_UPDATE_ELEMENT_TEXT as u32,
            TDE_CONTENT as usize,
            text.as_ptr() as isize,
        )
    };
}

unsafe extern "system" fn callback(
    hwnd: HWND,
    msg: u32,
    _wparam: WPARAM,
    _lparam: LPARAM,
    data: isize,
) -> HRESULT {
    let progress = unsafe { &*(data as *const Progress) };
    match msg as i32 {
        // 进度按千分比显示
        TDN_CREATED => unsafe {
            SendMessageW(hwnd, TDM_SET_PROGRESS_BAR_RANGE as u32, 0, 1000 << 16);
        },
        TDN_TIMER => {
            if progress.finished.load(Ordering::Acquire) {
                unsafe { PostMessageW(hwnd, TDM_CLICK_BUTTON as u32, IDCANCEL as usize, 0) };
                return S_OK;
            }
            let state = progress.cancel.load(Ordering::Relaxed);
            if state == COMMITTED {
                unsafe { SendMessageW(hwnd, TDM_ENABLE_BUTTON as u32, IDCANCEL as usize, 0) };
            }
            let (done, total) = (
                progress.done.load(Ordering::Relaxed),
                progress.total.load(Ordering::Relaxed),
            );
            if state == 1 || total == 0 {
                return S_OK;
            }
            let permille = (done.min(total) * 1000 / total) as usize;
            unsafe { SendMessageW(hwnd, TDM_SET_PROGRESS_BAR_POS as u32, permille, 0) };
            let text = if is_en() {
                format!(
                    "Copied {} / {} ({}%)",
                    size(done),
                    size(total),
                    permille / 10
                )
            } else {
                format!(
                    "已复制 {} / {}（{}%）",
                    size(done),
                    size(total),
                    permille / 10
                )
            };
            set_content(hwnd, &text);
        }
        TDN_BUTTON_CLICKED => {
            if progress.finished.load(Ordering::Acquire) {
                return S_OK;
            }
            // 已开始切换时不能再取消；否则等迁移线程删除已复制的内容，结束后再关闭
            unsafe { SendMessageW(hwnd, TDM_ENABLE_BUTTON as u32, IDCANCEL as usize, 0) };
            if progress
                .cancel
                .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Relaxed)
                .is_ok()
            {
                set_content(hwnd, t("正在取消…", "Canceling..."));
            }
            return S_FALSE;
        }
        _ => {}
    }
    S_OK
}

pub(super) fn progress(progress: &Progress) {
    let Some(task_dialog) = task_dialog() else {
        return;
    };
    let title = wide(TITLE);
    let heading = wide(t("正在更改数据目录", "Changing Data Folder"));
    let content = wide(t("正在准备…", "Preparing..."));
    let footer = wide(t(
        "完成后自动打开。",
        "The app will open automatically when finished.",
    ));
    let cancel_label = wide(t("取消", "Cancel"));
    let buttons = [TASKDIALOG_BUTTON {
        nButtonID: IDCANCEL,
        pszButtonText: cancel_label.as_ptr(),
    }];
    let config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        dwFlags: TDF_SHOW_PROGRESS_BAR | TDF_CALLBACK_TIMER | TDF_ALLOW_DIALOG_CANCELLATION,
        pszWindowTitle: title.as_ptr(),
        pszMainInstruction: heading.as_ptr(),
        pszContent: content.as_ptr(),
        pszFooter: footer.as_ptr(),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        pfCallback: Some(callback),
        lpCallbackData: progress as *const Progress as isize,
        ..Default::default()
    };
    let result = unsafe {
        task_dialog(
            &config,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result != S_OK {
        eprintln!("[data-dir] 无法显示进度框：0x{result:08X}");
    }
}

/// 显示带自定义按钮的提示，返回所点按钮的序号（从 0 开始）；关闭对话框时返回 None
fn choose(heading: &str, content: &str, footer: &str, buttons: &[&str]) -> Option<usize> {
    let task_dialog = task_dialog()?;
    let (title, heading, content, footer) =
        (wide(TITLE), wide(heading), wide(content), wide(footer));
    let labels: Vec<Vec<u16>> = buttons.iter().map(wide).collect();
    let items: Vec<TASKDIALOG_BUTTON> = labels
        .iter()
        .enumerate()
        .map(|(idx, label)| TASKDIALOG_BUTTON {
            nButtonID: 100 + idx as i32,
            pszButtonText: label.as_ptr(),
        })
        .collect();
    let mut config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        pszWindowTitle: title.as_ptr(),
        pszMainInstruction: heading.as_ptr(),
        pszContent: content.as_ptr(),
        pszFooter: footer.as_ptr(),
        cButtons: items.len() as u32,
        pButtons: items.as_ptr(),
        nDefaultButton: 100,
        ..Default::default()
    };
    config.Anonymous1.pszMainIcon = TD_WARNING_ICON;
    let mut clicked = 0;
    let result = unsafe {
        task_dialog(
            &config,
            &mut clicked,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result != S_OK {
        return None;
    }
    usize::try_from(clicked - 100)
        .ok()
        .filter(|idx| *idx < buttons.len())
}

/// 指向的目录无法使用：重试、改用默认目录（再确认一次）或退出
pub(super) fn ask(problem: &Problem, default: &Path) -> Choice {
    let sep = t("：", ": ");
    let (heading, content, footer) = match problem {
        Problem::Missing(dir) => (
            t("找不到数据目录", "Data Folder Not Found"),
            t(
                "存储设备可能未连接。",
                "The storage device may be disconnected.",
            )
            .to_string(),
            format!("{}{sep}{}", t("数据目录", "Data folder"), dir.display()),
        ),
        Problem::Invalid { reason, kind, path } => {
            let label = match kind {
                InvalidKind::Pointer => t("设置文件", "Settings file"),
                InvalidKind::DataDir => t("数据目录", "Data folder"),
            };
            (
                t("数据目录设置无效", "Invalid Data Folder Setting"),
                reason.clone(),
                format!("{label}{sep}{}", path.display()),
            )
        }
    };
    let buttons = [
        t("重试", "Retry"),
        t("改用默认目录", "Use Default Folder"),
        t("退出", "Exit"),
    ];
    let confirm_buttons = [t("改用默认目录", "Use Default Folder"), t("返回", "Back")];
    loop {
        match choose(heading, &content, &footer, &buttons) {
            // 无法显示对话框：本次使用默认目录，指向文件不动
            None if task_dialog().is_none() => return Choice::Skip,
            Some(0) => return Choice::Retry,
            Some(1) => {
                let old = match problem {
                    Problem::Missing(dir) => Some(dir),
                    Problem::Invalid {
                        kind: InvalidKind::DataDir,
                        path,
                        ..
                    } => Some(path),
                    Problem::Invalid { .. } => None,
                };
                let footer = match old {
                    Some(old) => format!(
                        "{}{sep}{}\n{}{sep}{}",
                        t("原数据目录", "Previous data folder"),
                        old.display(),
                        t("默认目录", "Default folder"),
                        default.display()
                    ),
                    None => format!(
                        "{}{sep}{}",
                        t("默认目录", "Default folder"),
                        default.display()
                    ),
                };
                let confirm = choose(
                    t("改用默认目录？", "Use Default Folder?"),
                    t(
                        "原目录中的图片和设置不会转移。",
                        "Images and settings in the previous folder will not be moved.",
                    ),
                    &footer,
                    &confirm_buttons,
                );
                if confirm == Some(0) {
                    return Choice::UseDefault;
                }
            }
            _ => return Choice::Exit,
        }
    }
}
