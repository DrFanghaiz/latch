//! Per-user portable / green application ProgId registration under `HKCU\Software\Classes`.
//!
//! Requires zero administrator privileges and namespaces all managed ProgIds under `Latch.Custom.*`.

use crate::applier::notify_shell_assoc_changed;
use crate::reg::{delete_tree, query_string, to_wide_null, RegKey, HKEY_CURRENT_USER};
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

pub fn register_custom_app(req: &CustomAppRequest) -> Result<CustomAppInfo, String> {
    let exe = Path::new(&req.exe_path);
    if !exe.exists() || !exe.is_file() {
        return Err(format!("Executable does not exist: {}", req.exe_path));
    }

    let raw_suffix = req.id_suffix.clone().unwrap_or_else(|| {
        exe.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("App")
            .to_string()
    });
    let prog_id = format!("{CUSTOM_PROG_ID_PREFIX}{}", sanitize_prog_id_suffix(&raw_suffix));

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

    let base_path = format!(r"Software\Classes\{prog_id}");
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

    let cmd_key =
        RegKey::create_write(HKEY_CURRENT_USER, &format!(r"{base_path}\shell\open\command"))
            .map_err(|e| format!("create shell\\open\\command: {e}"))?;
    cmd_key
        .set_string("", &command)
        .map_err(|e| format!("set command: {e}"))?;

    let mut normalized_exts: Vec<String> = Vec::new();
    for ext in &req.extensions {
        let ext_norm = ext.trim().to_lowercase();
        if !ext_norm.starts_with('.') {
            continue;
        }
        if !normalized_exts.contains(&ext_norm) {
            normalized_exts.push(ext_norm.clone());
        }
        let owp = format!(r"Software\Classes\{ext_norm}\OpenWithProgids");
        if let Ok(k) = RegKey::create_write(HKEY_CURRENT_USER, &owp) {
            let _ = k.set_string(&prog_id, "");
        }
    }
    let _ = root.set_string("DASExtensions", &normalized_exts.join(";"));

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
        let display_name = query_string(HKEY_CURRENT_USER, &base, "")
            .unwrap_or_else(|_| sub.clone());
        let exe_path = query_string(HKEY_CURRENT_USER, &base, "DASExePath").unwrap_or_default();
        let command = query_string(HKEY_CURRENT_USER, &format!(r"{base}\shell\open\command"), "")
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
    apps.sort_by(|a, b| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()));
    apps
}

pub fn unregister_custom_app(prog_id: &str, extensions: &[String]) -> Result<(), String> {
    if !prog_id.starts_with(CUSTOM_PROG_ID_PREFIX) {
        return Err(format!(
            "Refusing to unregister non-managed ProgId '{prog_id}' (must start with '{CUSTOM_PROG_ID_PREFIX}')"
        ));
    }

    let base = format!(r"Software\Classes\{prog_id}");
    let mut all_exts: Vec<String> = query_string(HKEY_CURRENT_USER, &base, "DASExtensions")
        .unwrap_or_default()
        .split(';')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.starts_with('.'))
        .collect();
    for ext in extensions {
        let ext_norm = ext.trim().to_lowercase();
        if ext_norm.starts_with('.') && !all_exts.contains(&ext_norm) {
            all_exts.push(ext_norm);
        }
    }

    delete_tree(HKEY_CURRENT_USER, &base)
        .map_err(|e| format!("Failed removing Software\\Classes\\{prog_id}: {e}"))?;

    let wide_prog = to_wide_null(prog_id);
    for ext_norm in all_exts {
        let owp = format!(r"Software\Classes\{ext_norm}\OpenWithProgids");
        if let Ok(k) = RegKey::open_write(HKEY_CURRENT_USER, &owp) {
            unsafe {
                let _ = RegDeleteValueW(k.raw(), PCWSTR(wide_prog.as_ptr()));
            }
        }
    }

    notify_shell_assoc_changed();
    Ok(())
}
