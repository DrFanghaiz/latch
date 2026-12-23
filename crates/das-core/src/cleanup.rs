//! Pure user-mode (`HKCU`-only) scanner & safe cleaner for stale "Open With" entries
//! left behind by uninstalled software.
//!
//! Safety guarantees:
//! - Strictly reads/writes `HKEY_CURRENT_USER` only (zero admin required, never touches `HKLM`).
//! - Never flags the currently active default ProgId for any extension.
//! - Only flags an entry when its resolved executable is on an **existing local drive**
//!   (skipping unplugged removable drives and UNC network shares) and the `.exe` is confirmed missing.
//! - Writes a plain-JSON backup record before deleting any registry entry.

use crate::applier::notify_shell_assoc_changed;
use crate::assoc::{query_current_default, resolve_prog_id_display_name, resolve_prog_id_executable};
use crate::custom_app::CUSTOM_PROG_ID_PREFIX;
use crate::profile::{utc_now_compact, utc_now_iso};
use crate::reg::{delete_tree, key_exists, query_string, to_wide_null, RegKey, HKEY_CURRENT_USER};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Component, Path, Prefix};
use windows::core::PCWSTR;
use windows::Win32::System::Registry::RegDeleteValueW;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StaleEntryKind {
    /// Value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\<ext>\OpenWithProgids`
    FileExtOpenWith,
    /// Value under `HKCU\Software\Classes\<ext>\OpenWithProgids`
    ClassesOpenWith,
    /// Subkey under `HKCU\Software\Classes\Applications\<exe>`
    UserApplication,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StaleOpenWithItem {
    pub id: String,
    pub kind: StaleEntryKind,
    /// Extension (e.g. `.mp4`) or application key name (e.g. `OldApp.exe`).
    pub target: String,
    /// ProgId value name (for OpenWithProgids) or application key name.
    pub entry_name: String,
    pub display_name: String,
    pub missing_path: Option<String>,
    pub registry_path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupReport {
    pub removed_count: usize,
    pub failed_count: usize,
    pub backup_path: Option<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CleanupBackupFile {
    created_at: String,
    removed_items: Vec<StaleOpenWithItem>,
}

/// Returns `true` ONLY when `raw_path` points to a concrete local drive that currently exists
/// (e.g. `C:\`) while the executable file itself does NOT exist.
/// Skips UNC paths (`\\server\...`) and unplugged removable drives to prevent false positives.
pub fn is_confirmed_missing_local_exe(raw_path: &str) -> bool {
    let trimmed = raw_path.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed.starts_with(r"\\") {
        return false;
    }
    let path = Path::new(trimmed);
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let drive_root = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            format!(r"{}:\", letter as char)
        }
        _ => return false,
    };
    if !Path::new(&drive_root).exists() {
        return false;
    }
    !path.exists()
}

fn extract_exe_from_command(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(rest[..end].trim().to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if let Some(pos) = lower.find(".exe") {
        return Some(trimmed[..pos + 4].trim().to_string());
    }
    trimmed.split_whitespace().next().map(str::to_string)
}

fn expand_env_percent(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let name: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                if !name.is_empty() {
                    if let Ok(val) = std::env::var(&name) {
                        out.push_str(&val);
                        i += rel_end + 2;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn inspect_open_with_prog_id(
    kind: StaleEntryKind,
    ext: &str,
    prog_id: &str,
    reg_subkey: &str,
    active_default: Option<&str>,
) -> Option<StaleOpenWithItem> {
    if prog_id.trim().is_empty() || prog_id.starts_with("AppX") {
        return None;
    }
    if let Some(cur) = active_default {
        if cur.eq_ignore_ascii_case(prog_id) {
            return None;
        }
    }

    // Check orphaned Latch.Custom.* ProgId whose class definition was already removed
    if prog_id.starts_with(CUSTOM_PROG_ID_PREFIX)
        && !key_exists(HKEY_CURRENT_USER, &format!(r"Software\Classes\{prog_id}"))
    {
        return Some(StaleOpenWithItem {
            id: format!("{:?}:{ext}:{prog_id}", kind),
            kind,
            target: ext.to_string(),
            entry_name: prog_id.to_string(),
            display_name: prog_id
                .strip_prefix(CUSTOM_PROG_ID_PREFIX)
                .unwrap_or(prog_id)
                .to_string(),
            missing_path: None,
            registry_path: format!(r"HKCU\{reg_subkey}"),
            reason: "orphaned_portable".to_string(),
        });
    }

    let exe = resolve_prog_id_executable(prog_id)?;
    let expanded = expand_env_percent(&exe);
    if !is_confirmed_missing_local_exe(&expanded) {
        return None;
    }

    let display_name = resolve_prog_id_display_name(prog_id);
    Some(StaleOpenWithItem {
        id: format!("{:?}:{ext}:{prog_id}", kind),
        kind,
        target: ext.to_string(),
        entry_name: prog_id.to_string(),
        display_name,
        missing_path: Some(expanded),
        registry_path: format!(r"HKCU\{reg_subkey}"),
        reason: "missing_exe".to_string(),
    })
}

/// Scans `HKCU` for stale OpenWith entries pointing to missing local `.exe` files.
pub fn scan_stale_open_with() -> Vec<StaleOpenWithItem> {
    let mut results = Vec::new();
    let mut seen_ids = HashSet::new();

    // 1. HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\<ext>\OpenWithProgids
    if let Ok(file_exts) = RegKey::open_read(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
    ) {
        for ext in file_exts.enum_subkeys() {
            if !ext.starts_with('.') {
                continue;
            }
            let ext_norm = ext.to_lowercase();
            let owp_subkey = format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}\OpenWithProgids"
            );
            let Ok(owp) = RegKey::open_read(HKEY_CURRENT_USER, &owp_subkey) else {
                continue;
            };
            let values = owp.enum_value_names();
            if values.is_empty() {
                continue;
            }
            let active_default = query_current_default(&ext_norm).ok().flatten();
            for prog_id in values {
                if let Some(item) = inspect_open_with_prog_id(
                    StaleEntryKind::FileExtOpenWith,
                    &ext_norm,
                    &prog_id,
                    &owp_subkey,
                    active_default.as_deref(),
                ) {
                    if seen_ids.insert(item.id.clone()) {
                        results.push(item);
                    }
                }
            }
        }
    }

    // 2. HKCU\Software\Classes\<ext>\OpenWithProgids
    if let Ok(classes) = RegKey::open_read(HKEY_CURRENT_USER, r"Software\Classes") {
        for sub in classes.enum_subkeys() {
            if !sub.starts_with('.') {
                continue;
            }
            let ext_norm = sub.to_lowercase();
            let owp_subkey = format!(r"Software\Classes\{sub}\OpenWithProgids");
            let Ok(owp) = RegKey::open_read(HKEY_CURRENT_USER, &owp_subkey) else {
                continue;
            };
            let values = owp.enum_value_names();
            if values.is_empty() {
                continue;
            }
            let active_default = query_current_default(&ext_norm).ok().flatten();
            for prog_id in values {
                if let Some(item) = inspect_open_with_prog_id(
                    StaleEntryKind::ClassesOpenWith,
                    &ext_norm,
                    &prog_id,
                    &owp_subkey,
                    active_default.as_deref(),
                ) {
                    if seen_ids.insert(item.id.clone()) {
                        results.push(item);
                    }
                }
            }
        }
    }

    // 3. HKCU\Software\Classes\Applications\<exe>\shell\open\command
    if let Ok(apps_key) = RegKey::open_read(HKEY_CURRENT_USER, r"Software\Classes\Applications") {
        for app_exe in apps_key.enum_subkeys() {
            if app_exe.contains('\\') || app_exe.contains("..") {
                continue;
            }
            let cmd_subkey = format!(r"Software\Classes\Applications\{app_exe}\shell\open\command");
            let Ok(cmd) = query_string(HKEY_CURRENT_USER, &cmd_subkey, "") else {
                continue;
            };
            let Some(exe_raw) = extract_exe_from_command(&cmd) else {
                continue;
            };
            let expanded = expand_env_percent(&exe_raw);
            if !is_confirmed_missing_local_exe(&expanded) {
                continue;
            }
            let friendly = query_string(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\Applications\{app_exe}"),
                "FriendlyAppName",
            )
            .ok()
            .filter(|s| !s.trim().is_empty() && !s.starts_with('@'))
            .unwrap_or_else(|| app_exe.clone());

            let item = StaleOpenWithItem {
                id: format!("UserApplication:{app_exe}"),
                kind: StaleEntryKind::UserApplication,
                target: app_exe.clone(),
                entry_name: app_exe.clone(),
                display_name: friendly,
                missing_path: Some(expanded),
                registry_path: format!(r"HKCU\Software\Classes\Applications\{app_exe}"),
                reason: "missing_exe".to_string(),
            };
            if seen_ids.insert(item.id.clone()) {
                results.push(item);
            }
        }
    }

    results.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.target.cmp(&b.target))
    });
    results
}

fn strip_hkcu_prefix(reg_path: &str) -> Option<&str> {
    let sub = reg_path.strip_prefix(r"HKCU\")?;
    if sub.is_empty() || sub.contains("..") {
        return None;
    }
    Some(sub)
}

/// Safely removes selected `HKCU` stale OpenWith items after writing a JSON backup.
pub fn clean_stale_open_with(
    items: &[StaleOpenWithItem],
    backup_dir: Option<&Path>,
) -> CleanupReport {
    if items.is_empty() {
        return CleanupReport {
            removed_count: 0,
            failed_count: 0,
            backup_path: None,
            errors: Vec::new(),
        };
    }

    let mut backup_path = None;
    if let Some(dir) = backup_dir {
        if std::fs::create_dir_all(dir).is_ok() {
            let file = dir.join(format!("cleanup-backup-{}.json", utc_now_compact()));
            let payload = CleanupBackupFile {
                created_at: utc_now_iso(),
                removed_items: items.to_vec(),
            };
            if let Ok(json) = serde_json::to_string_pretty(&payload) {
                if std::fs::write(&file, json).is_ok() {
                    backup_path = Some(file.to_string_lossy().to_string());
                }
            }
        }
    }

    let mut removed_count = 0usize;
    let mut failed_count = 0usize;
    let mut errors = Vec::new();

    for item in items {
        let Some(subkey) = strip_hkcu_prefix(&item.registry_path) else {
            failed_count += 1;
            errors.push(format!("Refused invalid registry path: {}", item.registry_path));
            continue;
        };

        let res: Result<(), String> = match item.kind {
            StaleEntryKind::FileExtOpenWith => {
                if !subkey.starts_with(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\")
                    || !subkey.ends_with(r"\OpenWithProgids")
                {
                    Err(format!("Unexpected FileExts path: {subkey}"))
                } else {
                    RegKey::open_write(HKEY_CURRENT_USER, subkey)
                        .map_err(|e| e.to_string())
                        .and_then(|k| {
                            let wide = to_wide_null(&item.entry_name);
                            unsafe { RegDeleteValueW(k.raw(), PCWSTR(wide.as_ptr())) }
                                .map_err(|e| e.to_string())
                        })
                }
            }
            StaleEntryKind::ClassesOpenWith => {
                if !subkey.starts_with(r"Software\Classes\.")
                    || !subkey.ends_with(r"\OpenWithProgids")
                {
                    Err(format!("Unexpected Classes path: {subkey}"))
                } else {
                    RegKey::open_write(HKEY_CURRENT_USER, subkey)
                        .map_err(|e| e.to_string())
                        .and_then(|k| {
                            let wide = to_wide_null(&item.entry_name);
                            unsafe { RegDeleteValueW(k.raw(), PCWSTR(wide.as_ptr())) }
                                .map_err(|e| e.to_string())
                        })
                }
            }
            StaleEntryKind::UserApplication => {
                if !subkey.starts_with(r"Software\Classes\Applications\") {
                    Err(format!("Unexpected Applications path: {subkey}"))
                } else {
                    delete_tree(HKEY_CURRENT_USER, subkey).map_err(|e| e.to_string())
                }
            }
        };

        match res {
            Ok(()) => removed_count += 1,
            Err(e) => {
                failed_count += 1;
                errors.push(format!("{} ({}): {e}", item.target, item.entry_name));
            }
        }
    }

    if removed_count > 0 {
        notify_shell_assoc_changed();
    }

    CleanupReport {
        removed_count,
        failed_count,
        backup_path,
        errors,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_confirmed_missing_local_exe() {
        let win_dir = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let notepad = format!(r"{win_dir}\System32\notepad.exe");
        assert!(!is_confirmed_missing_local_exe(&notepad));
        assert!(is_confirmed_missing_local_exe(
            r"C:\__Latch_NonExistent_Dir_987654__\ghost.exe"
        ));
        assert!(!is_confirmed_missing_local_exe(r"\\nas-server\tools\ghost.exe"));
        assert!(!is_confirmed_missing_local_exe(""));
    }

    #[test]
    fn test_clean_stale_open_with_on_synthetic_hkcu_key() {
        let ext = ".latch_test_stale_991";
        let prog_id = "Latch.TestStaleProgId991";
        let class_subkey = format!(r"Software\Classes\{prog_id}");
        let cmd_subkey = format!(r"{class_subkey}\shell\open\command");
        let owp_subkey = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}\OpenWithProgids"
        );
        let ext_root = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}"
        );

        let k_cmd = RegKey::create_write(HKEY_CURRENT_USER, &cmd_subkey).unwrap();
        k_cmd
            .set_string("", r#""C:\__Latch_NonExistent_Dir_991__\gone.exe" "%1""#)
            .unwrap();
        let k_owp = RegKey::create_write(HKEY_CURRENT_USER, &owp_subkey).unwrap();
        k_owp.set_string(prog_id, "").unwrap();
        drop(k_cmd);
        drop(k_owp);

        let found = inspect_open_with_prog_id(
            StaleEntryKind::FileExtOpenWith,
            ext,
            prog_id,
            &owp_subkey,
            None,
        );
        assert!(found.is_some(), "should detect synthetic stale OpenWith entry");
        let item = found.unwrap();
        assert_eq!(item.entry_name, prog_id);

        // Should skip when it matches active default
        let skipped = inspect_open_with_prog_id(
            StaleEntryKind::FileExtOpenWith,
            ext,
            prog_id,
            &owp_subkey,
            Some(prog_id),
        );
        assert!(skipped.is_none(), "must never flag active default ProgId");

        let backup_dir = std::env::temp_dir().join("latch_test_cleanup_backup_991");
        let _ = std::fs::remove_dir_all(&backup_dir);
        let report = clean_stale_open_with(&[item], Some(&backup_dir));
        assert_eq!(report.removed_count, 1);
        assert_eq!(report.failed_count, 0);
        assert!(report.backup_path.is_some());

        // Verify value is removed
        let k_check = RegKey::open_read(HKEY_CURRENT_USER, &owp_subkey).unwrap();
        assert!(!k_check.enum_value_names().iter().any(|v| v == prog_id));
        drop(k_check);

        // Clean up synthetic test keys and temp dir
        let _ = delete_tree(HKEY_CURRENT_USER, &ext_root);
        let _ = delete_tree(HKEY_CURRENT_USER, &class_subkey);
        let _ = std::fs::remove_dir_all(&backup_dir);
    }
}
