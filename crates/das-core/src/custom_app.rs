//! Per-user portable / green application ProgId registration under `HKCU\Software\Classes`.
//!
//! Requires zero administrator privileges and namespaces all managed ProgIds under `Latch.Custom.*`.

use crate::applier::notify_shell_assoc_changed;
use crate::reg::{delete_tree, query_string, to_wide_null, RegError, RegKey, HKEY_CURRENT_USER};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use windows::core::PCWSTR;
use windows::Win32::System::Registry::RegDeleteValueW;

pub const CUSTOM_PROG_ID_PREFIX: &str = "Latch.Custom.";
static CUSTOM_APP_WRITES: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomAppRequest {
    pub exe_path: String,
    pub display_name: String,
    pub extensions: Vec<String>,
    /// Optional argument template; defaults to `"\"%1\""`.
    pub args_template: Option<String>,
    /// Optional explicit suffix after `Latch.Custom.`; derived from exe stem when omitted.
    pub id_suffix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomAppInfo {
    pub prog_id: String,
    pub display_name: String,
    pub exe_path: String,
    pub command: String,
    pub default_icon: String,
    #[serde(default)]
    pub extensions: Vec<String>,
}

fn sanitize_prog_id_suffix(raw: &str) -> String {
    let mut s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    while s.contains("__") {
        s = s.replace("__", "_");
    }
    let trimmed = s.trim_matches('_');
    if trimmed.is_empty() {
        "App".to_string()
    } else {
        trimmed.to_string()
    }
}

// Keep the original ID for existing profiles, even if an earlier numbered slot was freed.
fn choose_prog_id(
    suffix: &str,
    exe_path: &str,
    explicit: bool,
    apps: &[CustomAppInfo],
) -> Result<String, String> {
    let base = format!("{CUSTOM_PROG_ID_PREFIX}{}", sanitize_prog_id_suffix(suffix));
    let prefix = format!("{}_", base.to_ascii_lowercase());
    for app in apps {
        let numbered = !explicit
            && app
                .prog_id
                .to_ascii_lowercase()
                .strip_prefix(&prefix)
                .is_some_and(|s| s.parse::<usize>().is_ok());
        if (app.prog_id.eq_ignore_ascii_case(&base) || numbered)
            && app.exe_path.eq_ignore_ascii_case(exe_path)
        {
            return Ok(app.prog_id.clone());
        }
    }
    let mut candidate = base.clone();
    let mut index = 2;
    while apps
        .iter()
        .any(|app| app.prog_id.eq_ignore_ascii_case(&candidate))
    {
        if explicit {
            return Err(format!("已有其他软件使用此标识：{base}"));
        }
        candidate = format!("{base}_{index}");
        index += 1;
    }
    Ok(candidate)
}

fn registered_extensions(
    base: &str,
    additional: &[String],
    expected_exe: Option<&str>,
) -> Result<Vec<String>, String> {
    let stored = match RegKey::open_read(HKEY_CURRENT_USER, base) {
        Ok(key) => {
            if key.query_string("DASManaged").map_err(|e| e.to_string())? != "1" {
                return Err(format!("无法更改非 Latch 注册项：{base}"));
            }
            if let Some(exe) = expected_exe {
                let existing = key.query_string("DASExePath").map_err(|e| e.to_string())?;
                if !existing.eq_ignore_ascii_case(exe) {
                    return Err(format!("已有其他软件使用此标识：{base}"));
                }
            }
            match key.query_string("DASExtensions") {
                Ok(exts) => exts,
                Err(RegError::NotFound) => String::new(),
                Err(e) => return Err(format!("Cannot read DASExtensions: {e}")),
            }
        }
        Err(RegError::NotFound) => String::new(),
        Err(e) => return Err(format!("Cannot read {base}: {e}")),
    };
    merge_extensions(&stored, additional)
}

fn merge_extensions(stored: &str, additional: &[String]) -> Result<Vec<String>, String> {
    let mut merged = Vec::new();
    for ext in stored
        .split(';')
        .filter(|s| !s.is_empty())
        .chain(additional.iter().map(String::as_str))
    {
        let ext = ext.trim().to_lowercase();
        if !ext.starts_with('.')
            || ext.trim_matches('.').is_empty()
            || ext.contains(['\\', '/', ';', '\0'])
        {
            return Err(format!("无效的文件扩展名：{ext}"));
        }
        if !merged.contains(&ext) {
            merged.push(ext);
        }
    }
    Ok(merged)
}

pub fn register_custom_app(req: &CustomAppRequest) -> Result<CustomAppInfo, String> {
    let _write = CUSTOM_APP_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let exe = Path::new(&req.exe_path);
    if !exe
        .metadata()
        .map_err(|e| format!("{}: {e}", req.exe_path))?
        .is_file()
    {
        return Err(format!("Executable does not exist: {}", req.exe_path));
    }

    let raw_suffix = req.id_suffix.clone().unwrap_or_else(|| {
        exe.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("App")
            .to_string()
    });
    let prog_id = choose_prog_id(
        &raw_suffix,
        &req.exe_path,
        req.id_suffix.is_some(),
        &list_custom_apps(),
    )?;
    let base_path = format!(r"Software\Classes\{prog_id}");
    let normalized_exts = registered_extensions(&base_path, &req.extensions, Some(&req.exe_path))?;
    if normalized_exts.is_empty() {
        return Err("请至少填写一个可打开的扩展名（如 .pdf）".into());
    }

    let display_name = if req.display_name.trim().is_empty() {
        raw_suffix
    } else {
        req.display_name.trim().to_string()
    };

    let args = req
        .args_template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("\"%1\"");
    let command = format!("\"{}\" {}", req.exe_path, args);
    let default_icon = format!("\"{}\",0", req.exe_path);

    let root = RegKey::create_write(HKEY_CURRENT_USER, &base_path)
        .map_err(|e| format!("Failed creating {base_path}: {e}"))?;
    root.set_string("", &display_name)
        .map_err(|e| format!("set default name: {e}"))?;
    root.set_string("FriendlyTypeName", &display_name)
        .map_err(|e| format!("set FriendlyTypeName: {e}"))?;
    root.set_string("DASManaged", "1")
        .map_err(|e| format!("set DASManaged: {e}"))?;
    root.set_string("DASExePath", &req.exe_path)
        .map_err(|e| format!("set DASExePath: {e}"))?;

    let icon_key = RegKey::create_write(HKEY_CURRENT_USER, &format!(r"{base_path}\DefaultIcon"))
        .map_err(|e| format!("create DefaultIcon: {e}"))?;
    icon_key
        .set_string("", &default_icon)
        .map_err(|e| format!("set DefaultIcon: {e}"))?;

    let app_key = RegKey::create_write(HKEY_CURRENT_USER, &format!(r"{base_path}\Application"))
        .map_err(|e| format!("create Application: {e}"))?;
    app_key
        .set_string("ApplicationName", &display_name)
        .map_err(|e| format!("set ApplicationName: {e}"))?;

    let cmd_key = RegKey::create_write(
        HKEY_CURRENT_USER,
        &format!(r"{base_path}\shell\open\command"),
    )
    .map_err(|e| format!("create shell\\open\\command: {e}"))?;
    cmd_key
        .set_string("", &command)
        .map_err(|e| format!("set command: {e}"))?;

    // Persist the complete cleanup list before creating any OpenWithProgids values.
    root.set_string("DASExtensions", &normalized_exts.join(";"))
        .map_err(|e| format!("set DASExtensions: {e}"))?;
    for ext_norm in &normalized_exts {
        let owp = format!(r"Software\Classes\{ext_norm}\OpenWithProgids");
        RegKey::create_write(HKEY_CURRENT_USER, &owp)
            .and_then(|key| key.set_string(&prog_id, ""))
            .map_err(|e| format!("Failed registering {ext_norm}: {e}"))?;
    }

    notify_shell_assoc_changed();

    Ok(CustomAppInfo {
        prog_id,
        display_name,
        exe_path: req.exe_path.clone(),
        command,
        default_icon,
        extensions: normalized_exts,
    })
}

pub fn try_list_custom_apps() -> Result<Vec<CustomAppInfo>, String> {
    let classes = match RegKey::open_read(HKEY_CURRENT_USER, r"Software\Classes") {
        Ok(k) => k,
        Err(RegError::NotFound) => return Ok(Vec::new()),
        Err(e) => return Err(format!("无法读取便携软件注册表项：{e}")),
    };
    let subkeys = classes
        .try_enum_subkeys()
        .map_err(|e| format!("枚举便携软件注册表项失败：{e}"))?;
    let mut apps = Vec::new();
    for sub in subkeys {
        if !sub.starts_with(CUSTOM_PROG_ID_PREFIX) {
            continue;
        }
        let base = format!(r"Software\Classes\{sub}");
        let display_name = match query_string(HKEY_CURRENT_USER, &base, "") {
            Ok(v) => v,
            Err(RegError::NotFound) => sub.clone(),
            Err(e) => return Err(format!("读取便携软件 {sub} 名称失败：{e}")),
        };
        let exe_path = match query_string(HKEY_CURRENT_USER, &base, "DASExePath") {
            Ok(v) => v,
            Err(RegError::NotFound) => String::new(),
            Err(e) => return Err(format!("读取便携软件 {sub} 程序路径失败：{e}")),
        };
        let command = match query_string(
            HKEY_CURRENT_USER,
            &format!(r"{base}\shell\open\command"),
            "",
        ) {
            Ok(v) => v,
            Err(RegError::NotFound) => String::new(),
            Err(e) => return Err(format!("读取便携软件 {sub} 启动命令失败：{e}")),
        };
        let default_icon =
            match query_string(HKEY_CURRENT_USER, &format!(r"{base}\DefaultIcon"), "") {
                Ok(v) => v,
                Err(RegError::NotFound) => String::new(),
                Err(e) => return Err(format!("读取便携软件 {sub} 图标失败：{e}")),
            };
        let extensions = match query_string(HKEY_CURRENT_USER, &base, "DASExtensions") {
            Ok(v) => v,
            Err(RegError::NotFound) => String::new(),
            Err(e) => return Err(format!("读取便携软件 {sub} 扩展名失败：{e}")),
        }
        .split(';')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.starts_with('.'))
        .collect();
        apps.push(CustomAppInfo {
            prog_id: sub,
            display_name,
            exe_path,
            command,
            default_icon,
            extensions,
        });
    }
    apps.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
    });
    Ok(apps)
}

pub fn list_custom_apps() -> Vec<CustomAppInfo> {
    try_list_custom_apps().unwrap_or_default()
}

pub fn unregister_custom_app(prog_id: &str, extensions: &[String]) -> Result<(), String> {
    let _write = CUSTOM_APP_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    if !prog_id.starts_with(CUSTOM_PROG_ID_PREFIX)
        || prog_id == CUSTOM_PROG_ID_PREFIX
        || prog_id.contains(['\\', '/', '\0'])
    {
        return Err(format!(
            "Refusing to unregister non-managed ProgId '{prog_id}' (must start with '{CUSTOM_PROG_ID_PREFIX}')"
        ));
    }

    let base = format!(r"Software\Classes\{prog_id}");
    let all_exts = registered_extensions(&base, extensions, None)?;
    let wide_prog = to_wide_null(prog_id);
    for ext_norm in all_exts {
        let owp = format!(r"Software\Classes\{ext_norm}\OpenWithProgids");
        let result = RegKey::open_write(HKEY_CURRENT_USER, &owp).and_then(|key| {
            unsafe { RegDeleteValueW(key.raw(), PCWSTR(wide_prog.as_ptr())) }
                .map_err(RegError::from_error)
        });
        match result {
            Ok(()) | Err(RegError::NotFound) => {}
            Err(e) => return Err(format!("Failed unregistering {ext_norm}: {e}")),
        }
    }
    // Keep metadata available for retry if any extension could not be removed.
    delete_tree(HKEY_CURRENT_USER, &base)
        .map_err(|e| format!("Failed removing Software\\Classes\\{prog_id}: {e}"))?;

    notify_shell_assoc_changed();
    Ok(())
}

fn extract_args_from_command(command: &str, old_exe: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return "\"%1\"".to_string();
    }
    // 1. Standard quoted executable form: `"C:\Path\App.exe" --flag "%1"`
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            let after = rest[end + 1..].trim();
            if !after.is_empty() {
                return after.to_string();
            }
            return "\"%1\"".to_string();
        }
    }
    // 2. Unquoted executable prefix match using char-boundary-safe slicing
    let old = old_exe.trim();
    if !old.is_empty() {
        if let Some(prefix) = trimmed.get(..old.len()) {
            if prefix.eq_ignore_ascii_case(old) {
                let after = trimmed[old.len()..].trim();
                if !after.is_empty() {
                    return after.to_string();
                }
            }
        }
    }
    "\"%1\"".to_string()
}

/// Updates the executable path of an existing Latch-managed portable app in place,
/// preserving its `ProgId`, display name, extensions, and argument template.
/// Writes command & icon before `DASExePath` and rolls back on partial failure.
pub fn relocate_custom_app(prog_id: &str, new_exe_path: &str) -> Result<CustomAppInfo, String> {
    let _write = CUSTOM_APP_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    if !prog_id.starts_with(CUSTOM_PROG_ID_PREFIX)
        || prog_id == CUSTOM_PROG_ID_PREFIX
        || prog_id.contains(['\\', '/', '\0'])
    {
        return Err(format!("无法更新非 Latch 便携软件标识：{prog_id}"));
    }
    let trimmed_exe = new_exe_path.trim();
    let exe = Path::new(trimmed_exe);
    if !exe.is_absolute() {
        return Err("请选择完整的绝对路径（.exe）".into());
    }
    if !exe
        .metadata()
        .map_err(|e| format!("找不到程序文件 {trimmed_exe}：{e}"))?
        .is_file()
    {
        return Err(format!("目标路径不是有效的可执行文件：{trimmed_exe}"));
    }
    if !exe
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err("请选择 .exe 可执行文件".into());
    }

    let base = format!(r"Software\Classes\{prog_id}");
    let root = RegKey::open_write(HKEY_CURRENT_USER, &base)
        .map_err(|e| format!("找不到便携软件注册项 {prog_id}：{e}"))?;
    if root.query_string("DASManaged").map_err(|e| e.to_string())? != "1" {
        return Err(format!("无法修改非 Latch 管理的注册项：{prog_id}"));
    }

    let display_name = root
        .query_string("")
        .unwrap_or_else(|_| prog_id.to_string());
    let old_exe = match root.query_string("DASExePath") {
        Ok(v) => v,
        Err(RegError::NotFound) => String::new(),
        Err(e) => return Err(format!("读取原程序路径失败：{e}")),
    };
    let cmd_key_path = format!(r"{base}\shell\open\command");
    let icon_key_path = format!(r"{base}\DefaultIcon");

    let old_icon: Option<String> = match query_string(HKEY_CURRENT_USER, &icon_key_path, "") {
        Ok(v) => Some(v),
        Err(RegError::NotFound) => None,
        Err(e) => return Err(format!("读取原图标设置失败：{e}")),
    };
    let old_cmd: Option<String> = match query_string(HKEY_CURRENT_USER, &cmd_key_path, "") {
        Ok(v) => Some(v),
        Err(RegError::NotFound) => None,
        Err(e) => return Err(format!("读取原启动命令失败：{e}")),
    };
    let args = extract_args_from_command(old_cmd.as_deref().unwrap_or(""), &old_exe);
    let extensions: Vec<String> = root
        .query_string("DASExtensions")
        .unwrap_or_default()
        .split(';')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.starts_with('.'))
        .collect();

    let command = format!("\"{trimmed_exe}\" {args}");
    let default_icon = format!("\"{trimmed_exe}\",0");

    let restore_default_value = |subkey: &str, prev: &Option<String>| -> Result<(), String> {
        match prev {
            Some(val) => RegKey::create_write(HKEY_CURRENT_USER, subkey)
                .and_then(|k| k.set_string("", val))
                .map_err(|e| e.to_string()),
            None => {
                let empty_name = to_wide_null("");
                match RegKey::open_write(HKEY_CURRENT_USER, subkey) {
                    Ok(k) => match unsafe { RegDeleteValueW(k.raw(), PCWSTR(empty_name.as_ptr())) }
                        .map_err(RegError::from_error)
                    {
                        Ok(()) | Err(RegError::NotFound) => Ok(()),
                        Err(e) => Err(e.to_string()),
                    },
                    Err(RegError::NotFound) => Ok(()),
                    Err(e) => Err(e.to_string()),
                }
            }
        }
    };

    let cmd_key = RegKey::create_write(HKEY_CURRENT_USER, &cmd_key_path)
        .map_err(|e| format!("打开启动命令注册项失败：{e}"))?;
    cmd_key
        .set_string("", &command)
        .map_err(|e| format!("更新启动命令失败：{e}"))?;

    let icon_res = RegKey::create_write(HKEY_CURRENT_USER, &icon_key_path)
        .and_then(|k| k.set_string("", &default_icon));
    if let Err(e) = icon_res {
        return match restore_default_value(&cmd_key_path, &old_cmd) {
            Ok(()) => Err(format!("更新图标路径失败，已还原启动命令：{e}")),
            Err(rb) => Err(format!(
                "更新图标路径失败（{e}），且还原启动命令失败（{rb}）"
            )),
        };
    }

    if let Err(e) = root.set_string("DASExePath", trimmed_exe) {
        let mut rb_errs = Vec::new();
        if let Err(rc) = restore_default_value(&cmd_key_path, &old_cmd) {
            rb_errs.push(format!("启动命令：{rc}"));
        }
        if let Err(ri) = restore_default_value(&icon_key_path, &old_icon) {
            rb_errs.push(format!("图标：{ri}"));
        }
        if rb_errs.is_empty() {
            return Err(format!("更新程序路径记录失败，已还原原有设置：{e}"));
        }
        return Err(format!(
            "更新程序路径记录失败（{e}），且部分还原失败（{}）",
            rb_errs.join("；")
        ));
    }

    notify_shell_assoc_changed();

    Ok(CustomAppInfo {
        prog_id: prog_id.to_string(),
        display_name,
        exe_path: trimmed_exe.to_string(),
        command,
        default_icon,
        extensions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_filenames_are_distinct_and_repeat_registrations_reuse_ids() {
        let mut app = CustomAppInfo {
            prog_id: "Latch.Custom.viewer".into(),
            exe_path: r"C:\A\viewer.exe".into(),
            display_name: String::new(),
            command: String::new(),
            default_icon: String::new(),
            extensions: Vec::new(),
        };
        let apps = std::slice::from_ref(&app);
        let path = r"D:\B\viewer.exe";
        assert!(choose_prog_id("viewer", path, true, apps).is_err());
        let second = choose_prog_id("viewer", path, false, apps).unwrap();
        assert_eq!(second, "Latch.Custom.viewer_2");
        app.prog_id = second.clone();
        app.exe_path = path.into();
        assert_eq!(
            choose_prog_id(
                "viewer",
                r"d:\b\VIEWER.exe",
                false,
                std::slice::from_ref(&app)
            )
            .unwrap(),
            second
        );
        app.prog_id = "Latch.Custom.App".into();
        app.exe_path = r"C:\工具\看图.exe".into();
        assert_eq!(
            choose_prog_id("阅读", r"C:\工具\阅读.exe", false, &[app]).unwrap(),
            "Latch.Custom.App_2"
        );
    }

    #[test]
    fn repeated_extensions_merge_without_accepting_registry_paths() {
        assert_eq!(
            merge_extensions(".txt;.docx", &[".TXT".into(), ".pdf".into()]).unwrap(),
            [".txt", ".docx", ".pdf"]
        );
        assert!(merge_extensions("", &[r".txt\other".into()]).is_err());
        assert!(merge_extensions("", &[".pdf;.txt".into()]).is_err());
    }

    #[test]
    fn relocate_preserves_custom_arguments_and_rejects_invalid_targets() {
        assert_eq!(
            extract_args_from_command(
                r#""D:\Old\SumatraPDF.exe" -reuse-instance "%1""#,
                r"D:\Old\SumatraPDF.exe"
            ),
            r#"-reuse-instance "%1""#
        );
        assert_eq!(
            extract_args_from_command(r#""D:\Old\App.exe" "%1""#, r"D:\Old\App.exe"),
            r#""%1""#
        );
        assert_eq!(extract_args_from_command("", ""), r#""%1""#);
        // UTF-8 Chinese path mismatch must not panic on char boundaries.
        assert_eq!(
            extract_args_from_command(r#"C:\工具软件\播放器.exe "%1""#, r"C:\A\B\C\D\E.exe"),
            r#""%1""#
        );
        assert!(relocate_custom_app("Notepad.exe", r"C:\Windows\notepad.exe").is_err());
        assert!(relocate_custom_app("Latch.Custom.Test", r"relative\app.exe").is_err());
        assert!(
            relocate_custom_app("Latch.Custom.Test", r"C:\definitely-missing-latch.exe").is_err()
        );
    }

    #[test]
    fn register_custom_app_rejects_empty_extensions_without_touching_registry() {
        let req = CustomAppRequest {
            exe_path: r"C:\Windows\System32\notepad.exe".into(),
            display_name: "EmptyExtProbe".into(),
            extensions: Vec::new(),
            args_template: None,
            id_suffix: Some("LatchEmptyExtProbeUnitTest".into()),
        };
        let err = register_custom_app(&req).unwrap_err();
        assert!(err.contains("扩展名"));
        assert!(RegKey::open_read(
            HKEY_CURRENT_USER,
            r"Software\Classes\Latch.Custom.LatchEmptyExtProbeUnitTest"
        )
        .is_err());
    }
}
