//! Resolve Windows 11 `ms-settings:defaultapps` Deep Link URIs from a ProgId.
//!
//! Supported query parameters (Windows 11 21H2+ April 2023 update and later):
//! - `ms-settings:defaultapps?registeredAUMID=<AUMID>` (UWP / MSIX packaged apps, must contain `!`)
//! - `ms-settings:defaultapps?registeredAppUser=<Name>` (HKCU\Software\RegisteredApplications)
//! - `ms-settings:defaultapps?registeredAppMachine=<Name>` (HKLM\Software\RegisteredApplications)

use crate::reg::{query_string, RegKey};
use serde::{Deserialize, Serialize};
use windows::Win32::System::Registry::{HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum DeepLinkKind {
    RegisteredAumid(String),
    RegisteredAppUser(String),
    RegisteredAppMachine(String),
    GenericSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeepLinkResult {
    pub kind: DeepLinkKind,
    pub uri: String,
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Only returns genuine MSIX / UWP package AUMIDs (which contain `!`, e.g. `PkgFamily!App`).
/// Desktop Win32 apps like Chrome set `AppUserModelID = "Chrome"` for taskbar grouping, which
/// is NOT valid for `registeredAUMID` and must instead resolve via `RegisteredApplications`.
fn find_packaged_aumid_from_prog_id(prog_id: &str) -> Option<String> {
    let candidates = [
        (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}\Application")),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\Application")),
        (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}")),
        (HKEY_CLASSES_ROOT, prog_id.to_string()),
    ];
    for (root, path) in candidates {
        for val_name in ["AppUserModelID", "AppUserModelId"] {
            if let Ok(aumid) = query_string(root, &path, val_name) {
                if aumid.contains('!') {
                    return Some(aumid);
                }
            }
        }
    }
    None
}

fn search_registered_apps(root: HKEY, prog_id: &str, assoc: Option<&str>) -> Option<String> {
    let reg_apps = RegKey::open_read_any_view(root, r"Software\RegisteredApplications").ok()?;
    let entries = reg_apps.enum_string_values();

    for (app_name, caps_path) in &entries {
        // Skip AppX generated entries under HKCU when looking for Win32 registered names
        if app_name.starts_with("AppX") {
            continue;
        }
        for sub in ["FileAssociations", "URLAssociations"] {
            let full = format!(r"{caps_path}\{sub}");
            if let Ok(k) = RegKey::open_read_any_view(root, &full) {
                for (key_assoc, val_prog_id) in k.enum_string_values() {
                    if val_prog_id.eq_ignore_ascii_case(prog_id) {
                        if let Some(target) = assoc {
                            if key_assoc.eq_ignore_ascii_case(target) {
                                return Some(app_name.clone());
                            }
                        } else {
                            return Some(app_name.clone());
                        }
                    }
                }
            }
        }
    }

    // Fallback pass: match ProgId across any association of the registered app
    if assoc.is_some() {
        return search_registered_apps(root, prog_id, None);
    }
    None
}

pub fn resolve_settings_deeplink(prog_id: &str, assoc: Option<&str>) -> DeepLinkResult {
    // 1. Packaged MSIX / UWP apps (valid AUMID with `!`)
    if let Some(aumid) = find_packaged_aumid_from_prog_id(prog_id) {
        let uri = format!("ms-settings:defaultapps?registeredAUMID={}", percent_encode(&aumid));
        return DeepLinkResult {
            kind: DeepLinkKind::RegisteredAumid(aumid),
            uri,
        };
    }

    // 2. Per-user registered Win32 apps
    if let Some(app_name) = search_registered_apps(HKEY_CURRENT_USER, prog_id, assoc) {
        let uri = format!(
            "ms-settings:defaultapps?registeredAppUser={}",
            percent_encode(&app_name)
        );
        return DeepLinkResult {
            kind: DeepLinkKind::RegisteredAppUser(app_name),
            uri,
        };
    }

    // 3. Per-machine registered Win32 apps (supports both 64-bit and WOW6432Node capabilities)
    if let Some(app_name) = search_registered_apps(HKEY_LOCAL_MACHINE, prog_id, assoc) {
        let uri = format!(
            "ms-settings:defaultapps?registeredAppMachine={}",
            percent_encode(&app_name)
        );
        return DeepLinkResult {
            kind: DeepLinkKind::RegisteredAppMachine(app_name),
            uri,
        };
    }

    // 4. Generic fallback
    DeepLinkResult {
        kind: DeepLinkKind::GenericSettings,
        uri: "ms-settings:defaultapps".to_string(),
    }
}
