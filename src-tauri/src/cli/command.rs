//! 命令行程序 `gpt-image-playground-cli`（安装为 `bin\gpt-image-playground.exe`，见 `src/bin/cli.rs`）：解析参数，
//! 连接正在运行的应用（见 `pipe`），发出与界面相同的操作，再输出给人看的文本或 `--json`。应用没有运行时直接失败。
//! - 每条命令一个管道连接，用完即退出；生图提交后先在 stderr 输出任务 ID，等到全部任务结束才返回，中途被中断时任务照常在应用中完成。
//! - 本机文件在这里处理：`--image` 的路径（相对路径按当前目录）读成 data URL 再交给应用；
//!   结果图片本来就是应用数据目录中的文件，应用返回其路径，`--output` 再复制一份到指定目录。
//! - `--json` 输出一行 JSON，非 ASCII 字符转义为 \uXXXX，在任何代码页的终端中读取都不会乱码；出错时原因一律写在 stderr。
//! - 退出码：0 成功，1 应用返回错误或连不上应用，2 用法错误。
use std::ffi::OsString;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use base64::Engine;
use serde_json::{json, Map, Value};

const USAGE: &str = "用法：
  gpt-image-playground generate <提示词> [--prompt <提示词>]… [--image <图片>]… [--size <尺寸>]
                                [--aspect-ratio <比例>] [--resolution <档位>]
                                [--quality <质量>] [--complexity auto|low|medium|high] [-n <{count}>]
                                [--format png|jpeg|webp|svg|gif] [--frames <{frames}>] [--frame-duration <{duration}>]
                                [--compression <{compression}>] [--moderation auto|low] [--transparent] [--output <目录>] [--json]
  gpt-image-playground history [<任务 ID>…] [--limit <数量>] [--offset <数量>] [--json]
  gpt-image-playground image <图片 ID 或任务 ID> [--output <目录>] [--json]
  gpt-image-playground result delete <任务 ID> <结果序号> [--json]
  gpt-image-playground settings [--json]                  设置、生图参数、API 配置、自定义服务商与代理
  gpt-image-playground parameters [--profile <配置 ID>] [--model <模型 ID>] [--all]
                                  [--format <格式>] [--aspect-ratio <比例>] [--resolution <档位>] [--with-images | --input-count <数量>] [生图参数] [--json]
  gpt-image-playground settings set <键> <值> [--json]
  gpt-image-playground profile fetch-models [--id <配置 ID>] [--append [模型 ID...]] [--json]
  gpt-image-playground profile use <配置 ID> [--json]      切换启用的 API 配置
  gpt-image-playground profile save <JSON> [--id <配置 ID>] [--activate | --no-activate] [--json]
  gpt-image-playground profile delete <配置 ID> [--json]
  gpt-image-playground provider save <JSON> [--id <服务商 ID>] [--json]
  gpt-image-playground provider delete <服务商 ID> [--json]

  用正在运行的 GPT Image Playground 生图、查看历史记录、查看和修改设置，效果与在应用里操作相同；应用需要保持打开。
  generate 用应用启用的 API 配置生图，提交后先输出任务 ID，全部任务结束后输出图片文件的路径；给出的参数会保存为应用的参数。
  多个 --prompt 按应用的批量提交方式一起提交。--image 为参考图：本机图片路径或历史记录中的图片 ID，可重复，数量上限按应用当前启用的模型确定；超限时返回错误，不创建任务。
  质量：auto、low、medium、high、xhigh、max。--output 把结果图片另外复制到该目录。history 给出任务 ID 时只列出这些任务。
  --aspect-ratio、--resolution 的取值以当前配置为准，不与 --size 同时使用。history 的 outputs 列出真实尺寸和从 1 开始的结果序号。
  result delete 删除一项图片或失败记录，最后一项不能单独删除；删除后请重新查看序号。
  parameters 查询与参数面板一致的当前值、选项和禁用原因；默认查询当前配置，--all 列出全部配置和模型。
  parameters 可用 --input-count 指定参考图数量、--with-images 查询单张参考图编辑，并用生图参数指定查询条件。
  settings set 的键：设置项名，params.<参数名>，proxy.mode、proxy.url；值按 JSON 解析，不是 JSON 时当作字符串。
  profile fetch-models 会自动过滤不支持的模型，使用 --append 时仅允许追加受支持的模型。
  <JSON> 为 API 配置或服务商的字段，写 - 时从标准输入读取。profile save 不带 --id 时新建，新建的配置默认启用。
  --json 输出 JSON（非 ASCII 字符转义为 \\uXXXX）。
  退出码：0 成功，1 出错，2 用法错误。";

#[derive(serde::Deserialize)]
struct Range {
    min: i64,
    max: i64,
}

#[derive(serde::Deserialize)]
struct ParameterRanges {
    output_compression: Range,
    frame_count: Range,
    frame_duration_ms: Range,
    n: Range,
}

#[derive(serde::Deserialize)]
struct ParameterDefs {
    ranges: ParameterRanges,
}

fn parameter_ranges() -> ParameterRanges {
    serde_json::from_str::<ParameterDefs>(include_str!(
        "../../../src/domain/image/parameterDefs.json"
    ))
    .expect("图像参数范围配置无效")
    .ranges
}

#[derive(Debug, PartialEq)]
pub struct Command {
    /// 应用一侧的操作名，见 `src/lib/cliBridge.ts`
    pub tool: &'static str,
    pub arguments: Map<String, Value>,
    pub json: bool,
    pub output: Option<PathBuf>,
}

/// 历史记录里的图片 id 是 64 位十六进制的 SHA-256
fn is_image_id(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

fn text(v: OsString, what: &str) -> Result<String, String> {
    v.into_string()
        .map_err(|_| format!("{what} 含有无法识别的字符"))
}

/// `-` 从标准输入读取，其余按 JSON 解析为对象
fn read_object(
    arg: String,
    read_stdin: impl FnOnce() -> io::Result<String>,
) -> Result<Value, String> {
    let raw = if arg == "-" {
        read_stdin().map_err(|err| format!("读取标准输入失败：{err}"))?
    } else {
        arg
    };
    match serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
        Ok(v) if v.is_object() => Ok(v),
        Ok(_) => Err("<JSON> 应为一个对象".into()),
        Err(err) => Err(format!("<JSON> 无法解析：{err}")),
    }
}

/// 参考图：本机路径（相对路径按当前目录）读成 data URL，图片 ID 原样交给应用
fn reference_image(item: &str, cwd: &Path) -> Result<Value, String> {
    if is_image_id(item) || item.starts_with("data:") {
        return Ok(Value::String(item.into()));
    }
    let path = cwd.join(item);
    let mime = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => {
            return Err(format!(
                "不支持的参考图格式（需要 png、jpg、webp 或 gif）：{item}"
            ))
        }
    };
    let bytes =
        std::fs::read(&path).map_err(|err| format!("读取参考图 {} 失败：{err}", path.display()))?;
    Ok(Value::String(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )))
}

fn need(words: &mut impl Iterator<Item = String>, what: &str) -> Result<String, String> {
    words.next().ok_or_else(|| format!("缺少{what}"))
}

type Opt = (String, Option<OsString>);

struct Tokens {
    cmd: String,
    words: Vec<String>,
    opts: Vec<Opt>,
    json: bool,
}

const BOOL_FLAGS: [&str; 6] = [
    "--append",
    "--transparent",
    "--activate",
    "--no-activate",
    "--all",
    "--with-images",
];

fn tokenize(args: impl IntoIterator<Item = OsString>) -> Result<Tokens, String> {
    let mut args = args.into_iter();
    let cmd = args
        .next()
        .map(|a| text(a, "命令"))
        .transpose()?
        .unwrap_or_default();
    let mut words = Vec::new();
    let mut opts = Vec::new();
    let mut json = false;
    while let Some(arg) = args.next() {
        let flag = arg.to_string_lossy().into_owned();
        if flag == "--json" {
            json = true;
        } else if BOOL_FLAGS.contains(&flag.as_str()) {
            opts.push((flag, None));
        } else if flag.starts_with("--") || flag == "-n" {
            let value = args.next().ok_or_else(|| format!("{flag} 后面缺少值"))?;
            opts.push((flag, Some(value)));
        } else {
            words.push(text(arg, "参数")?);
        }
    }
    Ok(Tokens {
        cmd,
        words,
        opts,
        json,
    })
}

fn parse_int(flag: &str, value: &str, min: i64, max: i64) -> Result<i64, String> {
    value
        .parse::<i64>()
        .ok()
        .filter(|n| (min..=max).contains(n))
        .ok_or_else(|| format!("{flag} 应为 {min}–{max} 的整数"))
}

fn reject_opts(opts: &[Opt]) -> Result<(), String> {
    if let Some((flag, _)) = opts.first() {
        return Err(format!("无法识别的参数：{flag}"));
    }
    Ok(())
}

fn reject_extra(mut words: impl Iterator<Item = String>) -> Result<(), String> {
    if let Some(extra) = words.next() {
        return Err(format!("多余的参数：{extra}"));
    }
    Ok(())
}

/// 解析 `generate` 与 `parameters` 共用的图像参数
fn parse_image_param(
    flag: &str,
    value: Option<OsString>,
    ranges: &ParameterRanges,
    args: &mut Map<String, Value>,
) -> Result<(), String> {
    let (key, value): (&str, Value) = match (flag, value) {
        ("--transparent", None) => ("transparent_output", true.into()),
        ("--size", Some(v)) => ("size", text(v, flag)?.into()),
        ("--aspect-ratio", Some(v)) => ("aspect_ratio", text(v, flag)?.into()),
        ("--resolution", Some(v)) => ("resolution", text(v, flag)?.into()),
        ("--quality", Some(v)) => ("quality", text(v, flag)?.into()),
        ("--complexity", Some(v)) => ("complexity", text(v, flag)?.into()),
        ("-n", Some(v)) => (
            "n",
            parse_int(flag, &text(v, flag)?, ranges.n.min, ranges.n.max)?.into(),
        ),
        ("--format", Some(v)) => ("output_format", text(v, flag)?.into()),
        ("--frames", Some(v)) => (
            "frame_count",
            parse_int(
                flag,
                &text(v, flag)?,
                ranges.frame_count.min,
                ranges.frame_count.max,
            )?
            .into(),
        ),
        ("--frame-duration", Some(v)) => (
            "frame_duration_ms",
            parse_int(
                flag,
                &text(v, flag)?,
                ranges.frame_duration_ms.min,
                ranges.frame_duration_ms.max,
            )?
            .into(),
        ),
        ("--compression", Some(v)) => (
            "output_compression",
            parse_int(
                flag,
                &text(v, flag)?,
                ranges.output_compression.min,
                ranges.output_compression.max,
            )?
            .into(),
        ),
        ("--moderation", Some(v)) => ("moderation", text(v, flag)?.into()),
        _ => return Err(format!("无法识别的参数：{flag}")),
    };
    args.insert(key.into(), value);
    Ok(())
}

fn parse_generate(opts: Vec<Opt>, words: Vec<String>, cwd: &Path) -> Result<Command, String> {
    let mut args = Map::new();
    let mut output = None;
    let mut prompts = Vec::new();
    let mut images = Vec::new();
    let ranges = parameter_ranges();
    for (flag, value) in opts {
        match (flag.as_str(), value) {
            ("--output", Some(v)) => output = Some(cwd.join(v)),
            ("--prompt", Some(v)) => prompts.push(text(v, &flag)?),
            ("--image", Some(v)) => images.push(reference_image(&text(v, &flag)?, cwd)?),
            (_, value) => parse_image_param(&flag, value, &ranges, &mut args)?,
        }
    }
    let first = (!words.is_empty()).then(|| words.join(" "));
    let prompts: Vec<_> = first
        .into_iter()
        .chain(prompts)
        .filter(|p| !p.trim().is_empty())
        .collect();
    if prompts.is_empty() {
        return Err("请给出提示词".into());
    }
    args.insert("prompts".into(), prompts.into());
    if !images.is_empty() {
        args.insert("reference_images".into(), images.into());
    }
    Ok(Command {
        tool: "generate_image",
        arguments: args,
        json: false,
        output,
    })
}

fn parse_parameters(opts: Vec<Opt>, words: Vec<String>) -> Result<Command, String> {
    let mut args = Map::new();
    let ranges = parameter_ranges();
    for (flag, value) in opts {
        match (flag.as_str(), value) {
            ("--profile", Some(v)) => {
                args.insert("profile_id".into(), text(v, &flag)?.into());
            }
            ("--model", Some(v)) => {
                args.insert("model".into(), text(v, &flag)?.into());
            }
            ("--all", None) => {
                args.insert("all".into(), true.into());
            }
            ("--with-images", None) => {
                args.insert("has_input_images".into(), true.into());
            }
            ("--input-count", Some(v)) => {
                let count = parse_int(&flag, &text(v, &flag)?, 0, i64::MAX)?;
                args.insert("input_image_count".into(), count.into());
            }
            (_, value) => parse_image_param(&flag, value, &ranges, &mut args)?,
        }
    }
    if args.contains_key("has_input_images") && args.contains_key("input_image_count") {
        return Err("--with-images 不与 --input-count 同时使用".into());
    }
    if args.contains_key("all") && (args.contains_key("profile_id") || args.contains_key("model")) {
        return Err("--all 不与 --profile、--model 同时使用".into());
    }
    reject_extra(words.into_iter())?;
    Ok(Command {
        tool: "get_parameters",
        arguments: args,
        json: false,
        output: None,
    })
}

fn parse_history(opts: Vec<Opt>, words: Vec<String>) -> Result<Command, String> {
    let mut args = Map::new();
    for (flag, value) in opts {
        let (key, value) = match (flag.as_str(), value) {
            ("--limit", Some(v)) => ("limit", parse_int(&flag, &text(v, &flag)?, 1, 50)?),
            ("--offset", Some(v)) => ("offset", parse_int(&flag, &text(v, &flag)?, 0, i64::MAX)?),
            _ => return Err(format!("无法识别的参数：{flag}")),
        };
        args.insert(key.into(), value.into());
    }
    if !words.is_empty() {
        args.insert("task_ids".into(), words.into());
    }
    Ok(Command {
        tool: "list_history",
        arguments: args,
        json: false,
        output: None,
    })
}

fn parse_image(opts: Vec<Opt>, words: Vec<String>, cwd: &Path) -> Result<Command, String> {
    let mut output = None;
    for (flag, value) in opts {
        match (flag.as_str(), value) {
            ("--output", Some(v)) => output = Some(cwd.join(v)),
            _ => return Err(format!("无法识别的参数：{flag}")),
        }
    }
    let mut words = words.into_iter();
    let id = need(&mut words, "图片 ID 或任务 ID")?;
    reject_extra(words)?;
    let mut args = Map::new();
    args.insert(
        if is_image_id(&id) {
            "image_id"
        } else {
            "task_id"
        }
        .into(),
        id.into(),
    );
    Ok(Command {
        tool: "get_image",
        arguments: args,
        json: false,
        output,
    })
}

fn parse_result(opts: Vec<Opt>, words: Vec<String>) -> Result<Command, String> {
    reject_opts(&opts)?;
    let mut words = words.into_iter();
    let action = need(&mut words, "操作（delete）")?;
    if action != "delete" {
        return Err(format!("无法识别的操作：result {action}"));
    }
    let mut args = Map::new();
    args.insert("task_id".into(), need(&mut words, "任务 ID")?.into());
    let index = need(&mut words, "结果序号")?;
    args.insert(
        "index".into(),
        parse_int("结果序号", &index, 1, i32::MAX as i64)?.into(),
    );
    reject_extra(words)?;
    Ok(Command {
        tool: "delete_task_result",
        arguments: args,
        json: false,
        output: None,
    })
}

fn parse_settings(opts: Vec<Opt>, words: Vec<String>) -> Result<Command, String> {
    reject_opts(&opts)?;
    let mut words = words.into_iter();
    let mut args = Map::new();
    let tool = match words.next().as_deref() {
        None => "get_settings",
        Some("set") => {
            let key = need(&mut words, "设置项的键")?;
            let raw = need(&mut words, "设置项的值")?;
            let value = serde_json::from_str(&raw).unwrap_or(Value::String(raw));
            let (group, key) = match key.split_once('.') {
                Some(("params", k)) => ("params", k.to_string()),
                Some(("proxy", k)) => ("proxy", k.to_string()),
                _ => ("settings", key),
            };
            args.insert(group.into(), json!({ key: value }));
            reject_extra(words)?;
            "update_settings"
        }
        Some(other) => return Err(format!("无法识别的参数：{other}")),
    };
    Ok(Command {
        tool,
        arguments: args,
        json: false,
        output: None,
    })
}

fn parse_profile_or_provider(
    cmd: &str,
    opts: Vec<Opt>,
    words: Vec<String>,
    read_stdin: impl FnOnce() -> io::Result<String>,
) -> Result<Command, String> {
    let mut words = words.into_iter();
    let action = need(&mut words, "操作（save、delete 等）")?;
    let mut args = Map::new();
    let tool = match (cmd, action.as_str()) {
        ("profile", "fetch-models") => {
            for (flag, value) in opts {
                match (flag.as_str(), value) {
                    ("--id", Some(v)) => {
                        args.insert("id".into(), text(v, &flag)?.into());
                    }
                    ("--append", None) => {
                        args.insert("append".into(), true.into());
                    }
                    _ => return Err(format!("无法识别的参数：{flag}")),
                }
            }
            let models: Vec<String> = words.collect();
            if !models.is_empty() {
                if !args.contains_key("append") {
                    return Err("指定要追加的模型时需要 --append".into());
                }
                args.insert("models".into(), models.into());
            }
            "fetch_profile_models"
        }
        ("profile", "use") => {
            reject_opts(&opts)?;
            args.insert(
                "active_profile_id".into(),
                need(&mut words, "配置 ID")?.into(),
            );
            reject_extra(words)?;
            "update_settings"
        }
        (_, "save") => {
            for (flag, value) in opts {
                match (flag.as_str(), value) {
                    ("--id", Some(v)) => {
                        args.insert("id".into(), text(v, &flag)?.into());
                    }
                    ("--activate", None) if cmd == "profile" => {
                        args.insert("activate".into(), true.into());
                    }
                    ("--no-activate", None) if cmd == "profile" => {
                        args.insert("activate".into(), false.into());
                    }
                    _ => return Err(format!("无法识别的参数：{flag}")),
                }
            }
            let body = read_object(need(&mut words, "<JSON>")?, read_stdin)?;
            let (key, tool) = if cmd == "profile" {
                ("profile", "save_api_profile")
            } else {
                ("provider", "save_custom_provider")
            };
            args.insert(key.into(), body);
            reject_extra(words)?;
            tool
        }
        (_, "delete") => {
            reject_opts(&opts)?;
            args.insert("id".into(), need(&mut words, "ID")?.into());
            reject_extra(words)?;
            if cmd == "profile" {
                "delete_api_profile"
            } else {
                "delete_custom_provider"
            }
        }
        _ => return Err(format!("无法识别的操作：{cmd} {action}")),
    };
    Ok(Command {
        tool,
        arguments: args,
        json: false,
        output: None,
    })
}

/// 解析参数；`args` 不含程序名
pub fn parse(
    args: impl IntoIterator<Item = OsString>,
    cwd: &Path,
    read_stdin: impl FnOnce() -> io::Result<String>,
) -> Result<Command, String> {
    let Tokens {
        cmd,
        words,
        opts,
        json,
    } = tokenize(args)?;
    let mut command = match cmd.as_str() {
        "generate" => parse_generate(opts, words, cwd)?,
        "parameters" => parse_parameters(opts, words)?,
        "history" => parse_history(opts, words)?,
        "image" => parse_image(opts, words, cwd)?,
        "result" => parse_result(opts, words)?,
        "settings" => parse_settings(opts, words)?,
        "profile" | "provider" => parse_profile_or_provider(&cmd, opts, words, read_stdin)?,
        "" => return Err("请给出命令".into()),
        _ => return Err(format!("无法识别的命令：{cmd}")),
    };
    command.json = json;
    Ok(command)
}

/// 把 `\u{80}` 以上的字符写成 `\uXXXX`（超出基本平面的写成代理对）
fn ascii_json(value: &Value) -> String {
    let mut out = String::new();
    for c in value.to_string().chars() {
        if c.is_ascii() {
            out.push(c);
            continue;
        }
        let mut buf = [0u16; 2];
        for unit in c.encode_utf16(&mut buf) {
            out.push_str(&format!("\\u{unit:04x}"));
        }
    }
    out
}

/// 输出到 stdout；读取方先关闭管道时按正常结束处理
fn emit(text: &str) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{text}").and_then(|()| out.flush());
}

#[cfg(windows)]
async fn forward(tool: &str, args: &Map<String, Value>) -> Result<Value, String> {
    use std::io::ErrorKind;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let pipe = match super::pipe::open().await {
        Ok(pipe) => pipe,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Err("GPT Image Playground 没有运行，请先打开应用再重试".into());
        }
        Err(err) => return Err(format!("无法连接 GPT Image Playground：{err}")),
    };
    let (read, mut write) = tokio::io::split(pipe);
    let mut request = json!({ "tool": tool, "arguments": args })
        .to_string()
        .into_bytes();
    request.push(b'\n');
    write
        .write_all(&request)
        .await
        .map_err(|err| format!("发送命令失败：{err}"))?;
    let mut read = BufReader::new(read);
    loop {
        let mut line = Vec::new();
        read.read_until(b'\n', &mut line)
            .await
            .map_err(|err| format!("读取应用的回复失败：{err}"))?;
        if line.is_empty() {
            return Err("应用没有回复就断开了连接，可能已经退出".into());
        }
        let reply: Value =
            serde_json::from_slice(&line).map_err(|err| format!("应用的回复无法识别：{err}"))?;
        // 进度写到 stderr，stdout 只留最终结果（--json 时为一行 JSON）
        if let Some(text) = reply["progress"].as_str() {
            eprintln!("{text}");
            continue;
        }
        return match reply["error"].as_str() {
            Some(message) => Err(message.into()),
            None => Ok(reply),
        };
    }
}

#[cfg(not(windows))]
async fn forward(_tool: &str, _args: &Map<String, Value>) -> Result<Value, String> {
    Err("命令行只在 Windows 客户端中提供".into())
}

/// 把应用数据目录中的图片复制到 `dir`，按应用给出的文件名（`task-<任务 ID>-01.png` 等）命名，返回复制后的路径
fn copy_files(dir: &Path, files: &[Value]) -> Result<Vec<String>, String> {
    std::fs::create_dir_all(dir).map_err(|err| format!("无法创建目录 {}：{err}", dir.display()))?;
    files
        .iter()
        .filter_map(|f| Some((f["path"].as_str()?, f["name"].as_str()?)))
        .map(|(file, name)| {
            let from = Path::new(file);
            let to = dir.join(name);
            std::fs::copy(from, &to)
                .map_err(|err| format!("复制 {file} 到 {} 失败：{err}", to.display()))?;
            Ok(to.to_string_lossy().into_owned())
        })
        .collect()
}

pub fn run() -> ExitCode {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    if args.is_empty() || args.iter().any(|a| a == "-h" || a == "--help") {
        let ranges = parameter_ranges();
        let mut usage = USAGE.to_owned();
        for (placeholder, range) in [
            ("{compression}", ranges.output_compression),
            ("{frames}", ranges.frame_count),
            ("{duration}", ranges.frame_duration_ms),
            ("{count}", ranges.n),
        ] {
            usage = usage.replace(placeholder, &format!("{}-{}", range.min, range.max));
        }
        emit(&usage);
        return if args.is_empty() {
            ExitCode::from(2)
        } else {
            ExitCode::SUCCESS
        };
    }
    if args[0] == "--version" {
        emit(env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let cmd = match parse(args, &cwd, || io::read_to_string(io::stdin().lock())) {
        Ok(cmd) => cmd,
        Err(message) => {
            eprintln!("{message}。用法见 gpt-image-playground --help");
            return ExitCode::from(2);
        }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("无法启动异步运行时：{err}");
            return ExitCode::from(1);
        }
    };
    let reply = runtime
        .block_on(forward(cmd.tool, &cmd.arguments))
        .and_then(|mut reply| {
            if let Some(dir) = &cmd.output {
                let files = reply["files"].as_array().cloned().unwrap_or_default();
                let copied = copy_files(dir, &files)?;
                reply["data"]["copied"] = copied.clone().into();
                let text = reply["text"].as_str().unwrap_or_default().to_string();
                let lines: Vec<_> = copied.iter().map(|p| format!("已复制到：{p}")).collect();
                reply["text"] = format!("{text}\n{}", lines.join("\n")).into();
            }
            Ok(reply)
        });
    match reply {
        Ok(reply) if cmd.json => emit(&ascii_json(&reply["data"])),
        Ok(reply) => emit(reply["text"].as_str().unwrap_or_default()),
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(1);
        }
    }
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests;
