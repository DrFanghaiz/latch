//! Per-user portable / green application ProgId registration under `HKCU\Software\Classes`.
//!
//! Requires zero administrator privileges and namespaces all managed ProgIds under `Latch.Custom.*`.

use crate::applier::notify_shell_assoc_changed;
use crate::reg::{delete_tree, query_string, to_wide_null, RegError, RegKey, HKEY_CURRENT_USER};
use serde::{Deserialize, Serialize};
use std::path::Path;
use windows::core::PCWSTR;
use windows::Win32::System::Registry::RegDeleteValueW;

pub const CUSTOM_PROG_ID_PREFIX: &str = "Latch.Custom.";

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

pub fn list_custom_apps() -> Vec<CustomAppInfo> {
    let Ok(classes) = RegKey::open_read(HKEY_CURRENT_USER, r"Software\Classes") else {
        return Vec::new();
    };
    let mut apps = Vec::new();
    for sub in classes.enum_subkeys() {
        if !sub.starts_with(CUSTOM_PROG_ID_PREFIX) {
            continue;
        }
        let base = format!(r"Software\Classes\{sub}");
        let display_name =
            query_string(HKEY_CURRENT_USER, &base, "").unwrap_or_else(|_| sub.clone());
        let exe_path = query_string(HKEY_CURRENT_USER, &base, "DASExePath").unwrap_or_default();
        let command = query_string(
            HKEY_CURRENT_USER,
            &format!(r"{base}\shell\open\command"),
            "",
        )
        .unwrap_or_default();
        let default_icon = query_string(HKEY_CURRENT_USER, &format!(r"{base}\DefaultIcon"), "")
            .unwrap_or_default();
        let extensions = query_string(HKEY_CURRENT_USER, &base, "DASExtensions")
            .unwrap_or_default()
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
    apps
}

pub fn unregister_custom_app(prog_id: &str, extensions: &[String]) -> Result<(), String> {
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
}
