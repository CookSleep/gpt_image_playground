use super::transfer::{sync_file, COMMITTED};
use super::validate::{cloud, in_install, nested, not_empty, same, write_pointer};
#[cfg(windows)]
use super::validate::{
    is_network, is_removable_drive, known, network, protected, root, system, target_block,
};
use super::*;

fn base_with_data() -> (tempfile::TempDir, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let data = default_dir(root.path());
    fs::create_dir_all(data.join("images").join("ab")).unwrap();
    fs::write(data.join("data.db"), b"db").unwrap();
    fs::write(data.join("images").join("ab").join("x.png"), b"png").unwrap();
    (root, data)
}

fn none() -> SystemDirs {
    SystemDirs::default()
}

fn all_text(notice: &Notice) -> String {
    format!(
        "{} {} {}",
        notice.title,
        notice.message,
        notice.details.join(" ")
    )
}

#[test]
fn resolves_pointer() {
    let (root, data) = base_with_data();
    let base = root.path();
    assert_eq!(resolve(base, &none()), Ok(data.clone()));
    let other = tempfile::tempdir().unwrap();
    let other = other.path().join("其他 位置");
    fs::create_dir_all(&other).unwrap();
    fs::write(
        base.join(POINTER),
        format!("\u{feff}{}\r\n", other.display()),
    )
    .unwrap();
    assert_eq!(resolve(base, &none()), Ok(other.clone()));
    // 指向的目录不存在
    let missing = other.join("missing");
    fs::write(base.join(POINTER), missing.display().to_string()).unwrap();
    assert_eq!(resolve(base, &none()), Err(Problem::Missing(missing)));
    // 损坏（相对路径、空文件、乱码）
    for text in ["relative\\dir", "", "\u{fffd}\u{fffd}"] {
        fs::write(base.join(POINTER), text).unwrap();
        assert!(
            matches!(resolve(base, &none()), Err(Problem::Invalid { .. })),
            "{text}"
        );
    }
    fs::write(base.join(POINTER), [0xff, 0xfe, 0x00]).unwrap();
    assert!(matches!(
        resolve(base, &none()),
        Err(Problem::Invalid { .. })
    ));
    // 指向安装目录中的其他位置、或云同步文件夹：不合规
    let inside = base.join("inside");
    fs::create_dir_all(&inside).unwrap();
    fs::write(base.join(POINTER), inside.display().to_string()).unwrap();
    assert!(
        matches!(resolve(base, &none()), Err(Problem::Invalid { reason, .. }) if reason.contains(in_install()))
    );
    fs::write(base.join(POINTER), other.display().to_string()).unwrap();
    let cloud_dirs = SystemDirs {
        cloud: vec![fs_util::normalize(other.parent().unwrap())],
        ..SystemDirs::default()
    };
    assert!(
        matches!(resolve(base, &cloud_dirs), Err(Problem::Invalid { reason, .. }) if reason.contains(cloud()))
    );
}

/// 与安装目录同盘时指向文件省略盘符，读取时补上安装目录的盘符
#[cfg(windows)]
#[test]
fn pointer_omits_drive_on_same_disk() {
    let base = Path::new(r"E:\Apps\GIP");
    // 可移动设备：与安装目录同盘时省略盘符
    assert_eq!(
        pointer_text(base, Path::new(r"E:\GIP 数据"), true).as_deref(),
        Some(r"\GIP 数据")
    );
    assert_eq!(
        pointer_text(base, Path::new(r"D:\GIP 数据"), true).as_deref(),
        Some(r"D:\GIP 数据")
    );
    // 普通安装：一律写完整路径
    assert_eq!(
        pointer_text(base, Path::new(r"E:\GIP 数据"), false).as_deref(),
        Some(r"E:\GIP 数据")
    );
    assert_eq!(pointer_text(base, &default_dir(base), true), None);
    assert_eq!(pointer_text(base, &default_dir(base), false), None);
    // 读取时继续兼容省略盘符的写法
    assert_eq!(
        parse_pointer(Path::new(r"F:\Apps\GIP"), r"\GIP 数据"),
        PathBuf::from(r"F:\GIP 数据")
    );
    assert_eq!(
        parse_pointer(base, r"D:\GIP 数据"),
        PathBuf::from(r"D:\GIP 数据")
    );
    assert_eq!(
        parse_pointer(base, r"\\server\share"),
        PathBuf::from(r"\\server\share")
    );
    // 实际读写一遍（临时目录与测试用的安装目录在同一个盘）
    let (root, _) = base_with_data();
    let new = root.path().with_extension("同盘");
    fs::create_dir_all(&new).unwrap();
    let text = pointer_text(root.path(), &new, true);
    write_pointer(root.path(), text.as_deref()).unwrap();
    let written = fs::read_to_string(root.path().join(POINTER)).unwrap();
    assert!(
        written.starts_with('\\') && !written.starts_with(r"\\"),
        "{written}"
    );
    assert_eq!(resolve(root.path(), &none()), Ok(new.clone()));
    fs::remove_dir(&new).unwrap();
}

/// C、D 盘（存在时）通常是固定磁盘，判为不可移动
#[cfg(windows)]
#[test]
fn local_disks_are_not_removable() {
    for letter in *b"CD" {
        if Path::new(&format!("{}:\\", letter as char)).exists() {
            assert!(!is_removable_drive(letter), "{}:", letter as char);
        }
    }
    // 不存在的盘符查询失败，按不可移动处理
    if !Path::new("Q:\\").exists() {
        assert!(!is_removable_drive(b'Q'));
    }
}

#[cfg(windows)]
#[test]
fn rejects_network_locations() {
    assert!(is_network(Path::new(r"\\server\share\gip")));
    assert!(is_network(Path::new(r"\\?\UNC\server\share\gip")));
    assert!(!is_network(Path::new(r"C:\gip")));
    let (root, data) = base_with_data();
    assert_eq!(
        check_target(
            Path::new(r"\\server\share\gip"),
            &data,
            root.path(),
            &none()
        )
        .unwrap_err(),
        network()
    );
    fs::write(root.path().join(POINTER), r"\\server\share\gip").unwrap();
    assert!(matches!(
        resolve(root.path(), &none()),
        Err(Problem::Invalid { .. })
    ));
}

#[test]
fn checks_target_rules() {
    let (root, data) = base_with_data();
    let base = root.path();
    let outside = tempfile::tempdir().unwrap();
    let new = outside.path().join("新数据");
    assert_eq!(check_target(&new, &data, base, &none()), Ok(()));
    fs::create_dir_all(&new).unwrap();
    assert_eq!(check_target(&new, &data, base, &none()), Ok(()));
    fs::write(new.join("a.txt"), b"a").unwrap();
    assert_eq!(
        check_target(&new, &data, base, &none()).unwrap_err(),
        not_empty()
    );
    assert_eq!(
        check_target(&new.join("a.txt"), &data, base, &none()).unwrap_err(),
        "请选择一个文件夹。"
    );
    assert!(check_target(Path::new("relative"), &data, base, &none()).is_err());
    assert_eq!(
        check_target(&data, &data, base, &none()).unwrap_err(),
        same()
    );
    for sub in [data.join("images"), data.join("new")] {
        assert_eq!(
            check_target(&sub, &data, base, &none()).unwrap_err(),
            nested()
        );
    }
    // 安装目录及其中除默认数据目录外的位置
    let other = outside.path().join("cur");
    fs::create_dir_all(&other).unwrap();
    assert_eq!(
        check_target(base, &other, base, &none()).unwrap_err(),
        in_install()
    );
    assert_eq!(
        check_target(&base.join("other"), &other, base, &none()).unwrap_err(),
        in_install()
    );
    // 当前在其他位置时可以改回默认位置（为空或不存在）
    fs::remove_dir_all(&data).unwrap();
    assert_eq!(check_target(&data, &other, base, &none()), Ok(()));
}

#[cfg(windows)]
#[test]
fn blocks_system_locations() {
    let dirs = SystemDirs {
        protected: vec![
            PathBuf::from(r"C:\Users\me"),
            PathBuf::from(r"C:\Users\me\AppData\Roaming"),
            PathBuf::from(r"C:\Users\me\AppData\Local"),
        ],
        known: vec![
            PathBuf::from(r"C:\Users\me\Pictures"),
            PathBuf::from(r"D:\Shell\图片"),
        ],
        system: vec![
            PathBuf::from(r"C:\Windows"),
            PathBuf::from(r"C:\Program Files"),
        ],
        cloud: vec![PathBuf::from(r"C:\Users\me\OneDrive")],
    };
    let current = Path::new(r"C:\Users\me\AppData\Local\GIP\data");
    let base = Path::new(r"C:\Users\me\AppData\Local\GIP");
    let cases = [
        (r"C:\", Some(root())),
        (r"\\?\D:\", Some(root())),
        (r"\\?\UNC\server\share\x", Some(network())),
        (r"C:\Users", Some(protected())),
        (r"C:\Users\me", Some(protected())),
        (r"C:\Users\me\AppData", Some(protected())),
        (r"C:\Users\me\AppData\Local", Some(protected())),
        (r"C:\Users\me\Pictures", Some(known())),
        (r"D:\Shell", Some(known())),
        (r"C:\Windows\x", Some(system())),
        (r"C:\Program Files\GIP", Some(system())),
        (r"C:\Users\me\OneDrive", Some(cloud())),
        (r"C:\Users\me\OneDrive\GIP", Some(cloud())),
        (r"C:\Users\me\AppData\Local\GIP\data", Some(same())),
        (r"C:\Users\me\AppData\Local\GIP\data\images", Some(nested())),
        (r"C:\Users\me\AppData\Local\GIP\other", Some(in_install())),
        (r"C:\Users\me\Pictures\GIP 数据", None),
        (r"C:\Users\me\AppData\Local\其他", None),
        (r"D:\GIP 数据", None),
    ];
    for (to, expected) in cases {
        assert_eq!(
            target_block(Path::new(to), current, base, &dirs),
            expected,
            "{to}"
        );
    }
}

#[test]
fn change_copies_switches_and_removes_old() {
    let (root, data) = base_with_data();
    let base = root.path();
    let outside = tempfile::tempdir().unwrap();
    let new = outside.path().join("a").join("新数据");
    let progress = Progress::default();
    let text = pointer_text(base, &new, false);
    assert_eq!(
        change(base, &data, &new, text.as_deref(), &progress),
        Ok(None)
    );
    assert!(!data.exists());
    assert_eq!(fs::read(new.join("data.db")).unwrap(), b"db");
    assert_eq!(
        fs::read(new.join("images").join("ab").join("x.png")).unwrap(),
        b"png"
    );
    assert_eq!(progress.done.load(Ordering::Relaxed), 5);
    assert_eq!(progress.cancel.load(Ordering::Relaxed), COMMITTED);
    assert_eq!(resolve(base, &none()), Ok(new.clone()));
    // 改回默认位置时删除指向文件
    assert_eq!(
        change(base, &new, &data, None, &Progress::default()),
        Ok(None)
    );
    assert!(!base.join(POINTER).exists());
    assert!(!new.exists());
    assert_eq!(resolve(base, &none()), Ok(data.clone()));
    assert_eq!(fs::read(data.join("data.db")).unwrap(), b"db");
}

/// 只读文件也能写入磁盘，复制后仍为只读
#[test]
fn syncs_readonly_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ro.bin");
    fs::write(&path, b"ro").unwrap();
    let mut perms = fs::metadata(&path).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms).unwrap();
    sync_file(&path).unwrap();
    let mut perms = fs::metadata(&path).unwrap().permissions();
    assert!(perms.readonly());
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(&path, perms).unwrap();
    assert!(sync_file(&dir.path().join("missing")).is_err());
    // 写指向文件：落盘后改名，不留临时文件
    write_atomic(&dir.path().join("p"), "abc").unwrap();
    assert_eq!(fs::read_to_string(dir.path().join("p")).unwrap(), "abc");
    assert!(!dir.path().join("p.tmp").exists());
}

/// 原子写入失败时清理临时文件，不残留 .tmp
#[test]
fn write_atomic_removes_tmp_on_failure() {
    let dir = tempfile::tempdir().unwrap();
    // 目标路径为已存在的目录，重命名覆盖必然失败
    let target = dir.path().join("occupied");
    fs::create_dir(&target).unwrap();
    assert!(write_atomic(&target, "abc").is_err());
    assert!(!dir.path().join("occupied.tmp").exists());
}

#[test]
fn change_rejects_non_empty_target() {
    let (root, data) = base_with_data();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("keep.txt"), b"keep").unwrap();
    let err = change(
        root.path(),
        &data,
        outside.path(),
        Some("x"),
        &Progress::default(),
    )
    .unwrap_err();
    assert_eq!(err, Failure::new(not_empty()));
    assert_eq!(fs::read(outside.path().join("keep.txt")).unwrap(), b"keep");
    assert!(data.join("data.db").exists());
    assert!(!root.path().join(POINTER).exists());
}

#[test]
fn cancel_discards_copy_and_keeps_old() {
    let (root, data) = base_with_data();
    let outside = tempfile::tempdir().unwrap();
    // 已存在的空目录只清空，不删除
    let progress = Progress::default();
    progress.cancel.store(1, Ordering::Relaxed);
    let err = change(root.path(), &data, outside.path(), Some("x"), &progress).unwrap_err();
    assert_eq!(err, Failure::cancelled());
    assert!(outside.path().is_dir());
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    assert!(data.join("images").join("ab").join("x.png").exists());
    assert!(!root.path().join(POINTER).exists());
    // 本次新建的多层目录全部删除，原本就有的上级保留
    let progress = Progress::default();
    progress.cancel.store(1, Ordering::Relaxed);
    let deep = outside.path().join("a").join("b").join("新数据");
    assert_eq!(
        change(root.path(), &data, &deep, Some("x"), &progress).unwrap_err(),
        Failure::cancelled()
    );
    assert!(!outside.path().join("a").exists());
    assert!(outside.path().is_dir());
}

/// 某个文件被独占打开无法读取：删除已复制的内容，原目录和指向文件保持不动
#[cfg(windows)]
#[test]
fn copy_failure_keeps_old_data() {
    use std::os::windows::fs::OpenOptionsExt;

    let (root, data) = base_with_data();
    let old = root.path().join("old");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join("data.db"), b"old").unwrap();
    fs::write(old.join("z.bin"), b"locked").unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(old.join("z.bin"))
        .unwrap();
    let outside = tempfile::tempdir().unwrap();
    let new = outside.path().join("新数据");
    let err = change(root.path(), &old, &new, Some("x"), &Progress::default())
        .unwrap_err()
        .reason
        .unwrap();
    drop(lock);
    assert!(err.contains("z.bin"), "{err}");
    assert!(!err.contains(r"\\?\"), "{err}");
    assert!(!new.exists());
    assert_eq!(fs::read(old.join("data.db")).unwrap(), b"old");
    assert_eq!(fs::read(old.join("z.bin")).unwrap(), b"locked");
    assert!(!root.path().join(POINTER).exists());
    assert!(data.exists());
}

/// 等待旧进程时取消、旧进程不存在时直接继续
#[cfg(windows)]
#[test]
fn wait_previous_honors_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let progress = Progress::default();
    assert_eq!(wait_previous(None, dir.path(), &progress), Ok(()));
    // 当前进程不会退出：取消后立即返回
    progress.cancel.store(1, Ordering::Relaxed);
    assert_eq!(
        wait_previous(Some(std::process::id()), dir.path(), &progress),
        Err(Failure::cancelled())
    );
    // lockfile 被占用且已取消
    use std::os::windows::fs::OpenOptionsExt;
    let lockfile = dir.path().join("webview").join("EBWebView");
    fs::create_dir_all(&lockfile).unwrap();
    let held = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .share_mode(0)
        .open(lockfile.join("lockfile"))
        .unwrap();
    assert_eq!(
        wait_previous(None, dir.path(), &progress),
        Err(Failure::cancelled())
    );
    drop(held);
    assert_eq!(
        wait_previous(None, dir.path(), &Progress::default()),
        Ok(())
    );
}

/// 上次迁移中途意外退出：按启动时指向文件的原始内容判断是否已完成，不重复迁移，标记清理
#[test]
fn startup_reports_interrupted_migration() {
    let (root, data) = base_with_data();
    let base = root.path();
    let outside = tempfile::tempdir().unwrap();
    let new = outside.path().join("新数据");
    let running = format!(
        "{}\n{}\n1\n{}",
        data.display(),
        new.display(),
        pointer_text(base, &new, false).unwrap()
    );
    let mut never = |_: &Problem| -> Choice { panic!("不应询问") };

    // 指向文件还没写：副本可以删除
    fs::write(base.join(RUNNING), &running).unwrap();
    let (dir, notices) = startup(base, &none(), &mut never);
    let notice = notices.into_iter().last();
    assert_eq!(dir, data);
    assert!(all_text(&notice.unwrap()).contains("可以删除"));
    assert!(!base.join(RUNNING).exists());

    // 指向文件已写好、新目录可用：迁移已完成
    fs::create_dir_all(&new).unwrap();
    write_pointer(base, pointer_text(base, &new, false).as_deref()).unwrap();
    fs::write(base.join(RUNNING), &running).unwrap();
    let (dir, notices) = startup(base, &none(), &mut never);
    let notice = notices.into_iter().last();
    assert_eq!(dir, new);
    assert!(all_text(&notice.unwrap()).contains("已切换到新目录"));
    assert!(data.join("data.db").exists());
    assert!(!base.join(RUNNING).exists() && !base.join(LOCK).exists());

    // 指向文件已写好但新目录无法访问：用户选择改用默认目录后，仍按原始内容判断为已完成，不能提示删除
    fs::remove_dir(&new).unwrap();
    fs::write(base.join(RUNNING), &running).unwrap();
    let mut asked = 0;
    let mut use_default = |problem: &Problem| {
        assert_eq!(*problem, Problem::Missing(new.clone()));
        asked += 1;
        if asked == 1 {
            Choice::Retry
        } else {
            Choice::UseDefault
        }
    };
    let (dir, notices) = startup(base, &none(), &mut use_default);
    assert_eq!(notices[0].title, "已改用默认数据目录");
    assert_eq!(notices[0].paths[0].1, new.display().to_string());
    let notice = notices.into_iter().last();
    assert_eq!(asked, 2);
    assert_eq!(dir, data);
    assert!(!base.join(POINTER).exists());
    let msg = all_text(&notice.unwrap());
    assert!(
        msg.contains("无法访问") && !msg.contains("可以删除"),
        "{msg}"
    );
}

fn interrupted_text(base: &Path, dir: &str, pointer: Option<&str>, marker: &str) -> String {
    let pointer = Ok(pointer.map(str::to_string));
    all_text(&interrupted(base, Path::new(dir), &pointer, marker).unwrap())
}

/// 是否已写好只看指向文件原文与标记第 4 行是否完全相同
#[test]
fn interrupted_compares_pointer_text() {
    // 同名换盘，原指向文件记录完整路径，复制中途崩溃
    let base = Path::new(r"C:\Apps\GIP");
    let marker = "D:\\GIP 数据\nE:\\GIP 数据\n1\nE:\\GIP 数据";
    let msg = interrupted_text(base, r"D:\GIP 数据", Some(r"D:\GIP 数据"), marker);
    assert!(
        msg.contains("数据仍在原目录") && !msg.contains("已切换到新目录"),
        "{msg}"
    );
    let msg = interrupted_text(base, r"E:\GIP 数据", Some(r"E:\GIP 数据"), marker);
    assert!(msg.contains("已切换到新目录"), "{msg}");

    // 同名换盘，原目录与安装目录同盘、指向文件省略盘符，复制中途崩溃
    let base = Path::new(r"D:\Apps\GIP");
    let msg = interrupted_text(base, r"D:\GIP 数据", Some(r"\GIP 数据"), marker);
    assert!(
        msg.contains("数据仍在原目录") && !msg.contains("已切换到新目录"),
        "{msg}"
    );

    // U 盘：迁移时是 E:，指向文件省略盘符；完成后再启动时 U 盘变成 F:
    let marker = "E:\\old\nE:\\GIP 数据\n1\n\\GIP 数据";
    let base = Path::new(r"F:\Apps\GIP");
    let msg = interrupted_text(base, r"F:\GIP 数据", Some(r"\GIP 数据"), marker);
    assert!(msg.contains("已切换到新目录"), "{msg}");
    // 已写好但这次没用上新目录（例如选了改用默认目录）：不能提示删除原目录
    let msg = interrupted_text(base, r"F:\Apps\GIP\data", Some(r"\GIP 数据"), marker);
    assert!(
        msg.contains("无法访问") && !msg.contains("可以删除"),
        "{msg}"
    );

    // 迁到默认目录：完成后指向文件已删除；未完成时指向文件仍是原目录
    let default = default_dir(base).display().to_string();
    let marker = "F:\\old\n".to_string() + &default + "\n1\n";
    let msg = interrupted_text(base, &default, None, &marker);
    assert!(msg.contains("已切换到新目录"), "{msg}");
    let msg = interrupted_text(base, r"F:\old", Some(r"\old"), &marker);
    assert!(msg.contains("数据仍在原目录"), "{msg}");

    // 旧格式（没有第 4 行）和指向文件读取失败：无法确定
    let msg = interrupted_text(base, r"F:\old", Some(r"\old"), "F:\\old\nE:\\new\n1");
    assert!(msg.contains("无法确定"), "{msg}");
    let failed: io::Result<Option<String>> = Err(io::Error::other("x"));
    let notice = interrupted(base, Path::new(r"F:\old"), &failed, &marker).unwrap();
    assert!(all_text(&notice).contains("无法确定"));
}

/// 指向文件读取失败时，提示中不显示空的原数据目录
#[test]
fn startup_hides_empty_recorded_dir() {
    let (root, data) = base_with_data();
    let base = root.path();
    fs::create_dir_all(base.join(POINTER)).unwrap();
    let (dir, notices) = startup(base, &none(), &mut |_: &Problem| Choice::Skip);
    assert_eq!(dir, data);
    assert_eq!(notices[0].paths.len(), 1);
    assert_eq!(notices[0].paths[0].0, "默认目录");
}

/// 指向的目录无法使用时：Skip 本次用默认目录但保留指向文件
#[test]
fn startup_skip_keeps_pointer() {
    let (root, data) = base_with_data();
    let base = root.path();
    fs::write(
        base.join(POINTER),
        base.join("x").join("missing").display().to_string(),
    )
    .unwrap();
    let (dir, notices) = startup(base, &none(), &mut |_: &Problem| Choice::Skip);
    assert_eq!(dir, data);
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].title, "本次使用默认数据目录");
    assert!(base.join(POINTER).exists());
}

/// 3 行旧格式以换行结尾：空的第 4 行不能当作删除指向文件，迁移后指向文件必须指向新目录
#[test]
fn run_pending_old_marker_with_trailing_newline() {
    let (root, data) = base_with_data();
    let base = root.path();
    let outside = tempfile::tempdir().unwrap();
    let new = outside.path().join("新数据");
    let marker = format!("{}\n{}\n0\n", data.display(), new.display());
    fs::write(base.join(PENDING), &marker).unwrap();
    let (dir, notice) = run_pending(base, &data);
    assert_eq!(dir, new);
    assert_eq!(notice.unwrap().kind, "success");
    assert!(base.join(POINTER).exists());
    assert_eq!(resolve(base, &none()), Ok(new.clone()));
    // 中断判断：空的第 4 行而新目录不是默认目录，指向文件不存在时不能判为已写好
    let pointer: io::Result<Option<String>> = Ok(None);
    let notice = interrupted(base, &data, &pointer, &marker).unwrap();
    assert!(all_text(&notice).contains("数据仍在原目录"));
}

/// 启动时执行待迁移的更改：成功后切换；原目录与标记不符时取消；标记文件都会清理
#[test]
fn run_pending_switches_or_keeps() {
    let (root, data) = base_with_data();
    let base = root.path();
    let outside = tempfile::tempdir().unwrap();
    let new = outside.path().join("新数据");
    let other = outside.path().join("other");
    fs::write(
        base.join(PENDING),
        format!("{}\n{}\n", other.display(), new.display()),
    )
    .unwrap();
    let (dir, notice) = run_pending(base, &data);
    assert_eq!(dir, data);
    let notice = notice.unwrap();
    assert!(all_text(&notice).contains("数据仍在原目录"));
    assert_eq!(notice.paths.len(), 2);
    assert!(!new.exists());
    assert!(!base.join(PENDING).exists() && !base.join(RUNNING).exists());

    fs::write(
        base.join(PENDING),
        format!(
            "{}\n{}\n0\n{}",
            data.display(),
            new.display(),
            pointer_text(base, &new, false).unwrap()
        ),
    )
    .unwrap();
    let (dir, notice) = run_pending(base, &data);
    assert_eq!(dir, new);
    assert_eq!(notice.unwrap().kind, "success");
    assert!(!data.exists());
    assert_eq!(resolve(base, &none()), Ok(new));
    assert!(!base.join(PENDING).exists() && !base.join(RUNNING).exists());
}

#[test]
fn english_notices_and_validation_messages() {
    crate::i18n::with_lang(crate::i18n::Lang::En, || {
        let (root, data) = base_with_data();
        let base = root.path();
        let outside = tempfile::tempdir().unwrap();
        let new = outside.path().join("new-data");
        assert_eq!(
            check_target(&data, &data, base, &none()).unwrap_err(),
            "This is already the current data folder."
        );
        fs::write(
            base.join(POINTER),
            base.join("x").join("missing").display().to_string(),
        )
        .unwrap();
        let (_dir, notices) = startup(base, &none(), &mut |_: &Problem| Choice::Skip);
        assert_eq!(
            notices[0].title,
            "Using default data folder for this session"
        );
        assert_eq!(notices[0].paths[0].0, "Previous data folder");
        assert_eq!(notices[0].paths[1].0, "Default folder");
        fs::remove_file(base.join(POINTER)).unwrap();

        fs::write(
            base.join(PENDING),
            format!(
                "{}\n{}\n0\n{}",
                data.display(),
                new.display(),
                pointer_text(base, &new, false).unwrap()
            ),
        )
        .unwrap();
        let (_dir, notice) = run_pending(base, &data);
        let notice = notice.unwrap();
        assert_eq!(notice.kind, "success");
        assert_eq!(notice.message, "Data folder changed");
    });
}
