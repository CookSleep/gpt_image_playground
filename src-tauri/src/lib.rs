mod cli;
mod close_watch;
mod data_dir;
mod diagnostics;
mod files;
mod fs_util;
mod http;
mod i18n;
mod migrate;
mod proxy;
mod storage;
mod update;

use tauri::Manager;

/// 命令行程序的入口（`src/bin/cli.rs`），见 `cli::command`
pub fn run_cli() -> std::process::ExitCode {
    cli::command::run()
}

pub(crate) fn ipc_header<'a>(request: &'a tauri::ipc::Request<'_>, name: &str) -> &'a str {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
}

#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_cooksleep_gpt_1image_1playground_MainApplication_initRustlsPlatformVerifier<
    'local,
>(
    mut env: jni::EnvUnowned<'local>,
    _application: jni::objects::JObject<'local>,
    context: jni::objects::JObject<'local>,
) {
    use jni::errors::ThrowRuntimeExAndDefault;

    env.with_env(|env| rustls_platform_verifier::android::init_with_env(env, context))
        .resolve::<ThrowRuntimeExAndDefault>();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 日志、存储和 WebView2 都使用数据目录，需最先确定；有待迁移的更改时在此完成迁移
    #[cfg(not(target_os = "android"))]
    data_dir::prepare();
    // API 请求和更新插件的 reqwest 都不带加密实现，使用进程默认的 ring（更新插件检查时也会按需安装同一个）
    let _ = rustls::crypto::ring::default_provider().install_default();
    let builder = tauri::Builder::default();
    // 单实例和窗口状态只适用于桌面平台
    #[cfg(not(target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }));
    // 紧随 single-instance 注册：第二个实例在此之前已退出，不会与已有实例同时写日志文件
    let builder = builder
        .plugin(diagnostics::plugin())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // 只供 Rust 侧的保存命令弹出对话框，不向前端开放插件命令
        .plugin(tauri_plugin_dialog::init());
    #[cfg(not(target_os = "android"))]
    let builder = builder
        // 边框由 tauri.conf.json 决定（不用系统边框，见 src/components/TitleBar.tsx），不跟随保存的旧值
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        .difference(tauri_plugin_window_state::StateFlags::DECORATIONS),
                )
                .build(),
        );
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        // 插件的初始化脚本会替换 window.Notification，前端沿用 Web Notification 的调用即可发出系统通知
        .plugin(tauri_plugin_notification::init())
        // 只供 Rust 侧的更新命令使用，不向前端开放插件命令
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            storage::commands::tasks_get_all,
            storage::commands::task_put,
            storage::commands::task_delete,
            storage::commands::tasks_clear,
            storage::commands::tasks_commit_deletion,
            storage::commands::conversations_get_all,
            storage::commands::conversation_put,
            storage::commands::conversations_clear,
            storage::commands::conversations_replace,
            storage::commands::conversations_update,
            storage::commands::image_get,
            storage::commands::image_meta,
            storage::commands::image_dimensions_update,
            storage::commands::image_put,
            storage::commands::image_delete,
            storage::commands::images_clear,
            storage::commands::image_ids,
            storage::commands::image_paths,
            storage::commands::image_stats,
            storage::commands::thumbnail_get,
            storage::commands::thumbnail_put,
            storage::commands::kv_get_all,
            storage::commands::kv_set,
            storage::commands::kv_remove,
            storage::commands::storage_info,
            storage::commands::storage_open_dir,
            data_dir::data_dir_notice,
            data_dir::data_dir_pick,
            data_dir::data_dir_change,
            diagnostics::log_set_enabled,
            diagnostics::log_open_dir,
            files::save_file,
            files::save_dir_pick,
            files::save_dir_begin,
            files::save_write,
            files::save_commit,
            files::save_abort,
            files::download_dir_get,
            files::download_dir_pick,
            files::download_dir_use,
            files::download_dir_open,
            files::download_dir_migrate,
            http::http_send,
            http::http_read,
            http::http_cancel,
            i18n::set_language,
            proxy::proxy_get,
            proxy::proxy_set,
            update::update_ready,
            update::update_download,
            update::update_install,
            close_watch::close_ack,
            cli::cli_ready,
            cli::cli_progress,
            cli::cli_respond,
            cli::skill::skill_info,
            cli::skill::skill_install,
            cli::skill::skill_remove,
            cli::skill::skill_open_dir,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                close_watch::on_close_requested(window);
            }
        })
        .manage(files::SaveDirs::default())
        .manage(files::Writes::default())
        .manage(files::MigrateSource::default())
        .manage(data_dir::PickedDir::default())
        .manage(http::Requests::default())
        .manage(cli::Cli::default())
        // 页面重载（含开发时的热重载）后旧页面的请求已无人读取，立即断开；未提交的保存也无人继续，删除临时文件；
        // 等待旧页面回复的命令行命令也中断
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                webview.state::<http::Requests>().clear();
                webview.state::<files::Writes>().clear();
                webview.state::<cli::Cli>().reset();
            }
        })
        .setup(|app| {
            #[cfg(target_os = "android")]
            data_dir::prepare_android(app.path().app_data_dir()?)?;
            data_dir::log_notice();
            // 安装版由 NSIS 注册协议。开发版只在设置了 GPT_IMAGE_PLAYGROUND_REGISTER_DEEP_LINK 时才注册，
            // 注册会把 HKCU 下的协议改为指向当前开发版程序，覆盖安装版的注册；
            // 之后需重装正式版，或删除 HKCU\Software\Classes\gpt-image-playground，才能恢复
            #[cfg(all(debug_assertions, windows))]
            if std::env::var_os("GPT_IMAGE_PLAYGROUND_REGISTER_DEEP_LINK").is_some() {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(err) = app.deep_link().register_all() {
                    log::error!("注册 deep link 协议失败：{err}");
                }
            }
            // 存储需在主窗口创建前就绪，前端加载后立即会读取任务和图片
            let state = storage::init();
            // WebView2 数据放在数据目录的 webview/ 下，随数据目录走；数据目录不可用时用默认位置，不影响窗口创建
            let webview_dir = state
                .0
                .as_ref()
                .ok()
                .map(|s| s.root().join("webview"))
                .filter(|dir| match std::fs::create_dir_all(dir) {
                    Ok(()) => true,
                    Err(err) => {
                        log::warn!("无法创建 WebView 数据目录，改用默认位置：{err}");
                        false
                    }
                });
            // 代理设置需在主窗口创建前生效，前端加载后立即可能发出请求
            app.manage(proxy::Proxy::load(&state));
            app.manage(state);
            cli::start(app.handle());
            let info = app.package_info().clone();
            tauri::async_runtime::spawn_blocking(move || {
                update::cleanup(&info.name, &info.version)
            });
            // WebView2 在页面加载出来之前是白色背景，深色模式下启动会白闪。页面只跟随系统主题，
            // 创建窗口时就按系统主题设为 body 的背景色（bg-gray-50 / dark:bg-gray-950）；窗口建好后再设置为时已晚。
            // 读取失败时按浅色处理
            #[cfg(windows)]
            let dark = windows_registry::CURRENT_USER
                .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
                .and_then(|key| key.get_u32("AppsUseLightTheme"))
                .is_ok_and(|light| light == 0);
            #[cfg(not(windows))]
            let dark = false;
            let bg = if dark {
                tauri::window::Color(3, 7, 18, 255)
            } else {
                tauri::window::Color(249, 250, 251, 255)
            };
            // 主窗口在 tauri.conf.json 中设为 create: false，改由代码创建以便拦截新窗口。
            // 外部链接由前端转给系统浏览器，其余 target="_blank" 和 window.open 一律拒绝，避免出现不受管理的 WebView2 弹窗
            let builder = tauri::WebviewWindowBuilder::from_config(
                app.handle(),
                &app.config().app.windows[0],
            )?
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .background_color(bg);
            match webview_dir {
                Some(dir) => builder.data_directory(dir).build()?,
                None => builder.build()?,
            };
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("启动应用失败")
        // 退出时不会析构托管状态，保存中途关闭窗口需在此删除临时文件
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<files::Writes>().clear();
            }
        });
}
