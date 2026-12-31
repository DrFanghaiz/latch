//! Pure user-mode (`HKCU`-only) scanner & safe cleaner for stale "Open With" entries
//! left behind by uninstalled software.
//!
//! Safety guarantees:
//! - Strictly reads/writes `HKEY_CURRENT_USER` only (zero admin required, never touches `HKLM`).
//! - Never flags the currently active default ProgId for any extension.
//! - Only flags an entry when its resolved executable is on an **existing local drive**
//!   (skipping unplugged removable drives and UNC network shares) and the `.exe` is confirmed missing.
//! - Writes a plain-JSON backup record before deleting any registry entry.

mod undo;
pub use undo::{
    list_cleanup_backups, preview_cleanup_undo, undo_cleanup, CleanupBackupMeta, CleanupUndoReport,
    CleanupUndoRow,
};

use crate::applier::notify_shell_assoc_changed;
use crate::assoc::{
    extract_exe_from_command, resolve_prog_id_display_name_with_exe, resolve_prog_id_executable,
    AssocQuerySession,
};
use crate::custom_app::CUSTOM_PROG_ID_PREFIX;
use crate::profile::{utc_now_compact, utc_now_iso};
use crate::reg::{delete_tree, query_string, to_wide_null, RegError, RegKey, HKEY_CURRENT_USER};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Component, Path, Prefix};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Storage::FileSystem::GetDriveTypeW;
use windows::Win32::System::Registry::{
    RegDeleteValueW, RegQueryInfoKeyW, RegQueryValueExW, REG_VALUE_TYPE,
};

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    #[serde(default)]
    pub undo_available: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CleanupBackupFile {
    created_at: String,
    removed_items: Vec<StaleOpenWithItem>,
    // Indexed by the same stable IDs as removed_items. Empty keys and default values matter.
    #[serde(default)]
    registry: BTreeMap<String, BackupKey>,
    // Only completed removals from this Windows user are eligible for automatic undo.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    undo: Vec<u8>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct BackupKey {
    values: BTreeMap<String, BackupValue>,
    subkeys: BTreeMap<String, BackupKey>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct BackupValue {
    value_type: u32,
    data: Vec<u8>,
}

/// Returns `true` ONLY when `raw_path` points to a concrete local drive that currently exists
/// (e.g. `C:\`) while the executable file itself does NOT exist.
/// Skips UNC paths (`\\server\...`) and unplugged removable drives to prevent false positives.
pub fn is_confirmed_missing_local_exe(raw_path: &str) -> bool {
    let trimmed = raw_path.trim().trim_matches('"');
    let path = Path::new(trimmed);
    if !path.is_absolute()
        || trimmed.contains('%')
        || !trimmed.to_ascii_lowercase().ends_with(".exe")
    {
        return false;
    }
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    let root = format!(r"{}:\", letter as char);
    let wide = to_wide_null(&root);
    // DRIVE_REMOVABLE, DRIVE_FIXED or DRIVE_RAMDISK. Exclude mapped network drives.
    matches!(unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) }, 2 | 3 | 6)
        && matches!(Path::new(&root).try_exists(), Ok(true))
        && matches!(path.try_exists(), Ok(false))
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
        && matches!(
            RegKey::open_read(HKEY_CURRENT_USER, &format!(r"Software\Classes\{prog_id}")),
            Err(RegError::NotFound)
        )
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
    if !is_confirmed_missing_local_exe(&exe) {
        return None;
    }

    let display_name = resolve_prog_id_display_name_with_exe(prog_id, Some(Some(&exe)));
    Some(StaleOpenWithItem {
        id: format!("{:?}:{ext}:{prog_id}", kind),
        kind,
        target: ext.to_string(),
        entry_name: prog_id.to_string(),
        display_name,
        missing_path: Some(exe),
        registry_path: format!(r"HKCU\{reg_subkey}"),
        reason: "missing_exe".to_string(),
    })
}

/// Scans `HKCU` for stale OpenWith entries pointing to missing local `.exe` files.
pub fn scan_stale_open_with() -> Vec<StaleOpenWithItem> {
    try_scan_stale_open_with().unwrap_or_else(|e| {
        eprintln!("Open With scan failed: {e}");
        Vec::new()
    })
}

fn key_counts(key: &RegKey) -> Result<(usize, usize), String> {
    let (mut n_children, mut n_values) = (0, 0);
    unsafe {
        RegQueryInfoKeyW(
            key.raw(),
            PWSTR::null(),
            None,
            None,
            Some(&mut n_children),
            None,
            None,
            Some(&mut n_values),
            None,
            None,
            None,
            None,
        )
    }
    .map_err(|e| e.to_string())?;
    Ok((n_children as usize, n_values as usize))
}

pub fn try_scan_stale_open_with() -> Result<Vec<StaleOpenWithItem>, String> {
    let session = AssocQuerySession::new()?;
    let mut results = Vec::new();
    let mut defaults = HashMap::new();

    // An Applications entry may be the active default even without an OpenWithProgids value.
    for (root, kind) in [
        (
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
            Some(StaleEntryKind::FileExtOpenWith),
        ),
        (r"Software\Classes", Some(StaleEntryKind::ClassesOpenWith)),
        (
            r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations",
            None,
        ),
    ] {
        let key = match RegKey::open_read(HKEY_CURRENT_USER, root) {
            Ok(key) => key,
            Err(RegError::NotFound) => continue,
            Err(e) => return Err(format!("Cannot scan {root}: {e}")),
        };
        let targets = key.enum_subkeys();
        if targets.len() != key_counts(&key)?.0 {
            return Err(format!("Incomplete registry enumeration: {root}"));
        }
        for target in targets {
            if kind.is_some() && !target.starts_with('.') {
                continue;
            }
            let norm = target.to_lowercase();
            let active = defaults
                .entry(norm.clone())
                .or_insert_with(|| session.query_current_default(&norm));
            let (Some(kind), Ok(active)) = (&kind, active) else {
                continue;
            };
            let subkey = format!(r"{root}\{target}\OpenWithProgids");
            let Ok(owp) = RegKey::open_read(HKEY_CURRENT_USER, &subkey) else {
                continue;
            };
            for prog_id in owp.enum_value_names() {
                if let Some(item) = inspect_open_with_prog_id(
                    kind.clone(),
                    &norm,
                    &prog_id,
                    &subkey,
                    active.as_deref(),
                ) {
                    results.push(item);
                }
            }
        }
    }

    // Unresolved defaults cannot safely rule out a reference to this entire application tree.
    if defaults.values().all(Result::is_ok) {
        let apps = match RegKey::open_read(HKEY_CURRENT_USER, r"Software\Classes\Applications") {
            Ok(k) => k.enum_subkeys(),
            Err(RegError::NotFound) => Vec::new(),
            Err(e) => return Err(format!("Cannot scan Applications: {e}")),
        };
        for app_exe in apps {
            let prog_id = format!(r"Applications\{app_exe}");
            if !app_exe.to_ascii_lowercase().ends_with(".exe")
                || defaults
                    .values()
                    .any(|v| matches!(v, Ok(Some(pid)) if pid.eq_ignore_ascii_case(&prog_id)))
            {
                continue;
            }
            let base = format!(r"Software\Classes\{prog_id}");
            let Ok(cmd) = query_string(
                HKEY_CURRENT_USER,
                &format!(r"{base}\shell\open\command"),
                "",
            ) else {
                continue;
            };
            let Some(exe) = extract_exe_from_command(&cmd) else {
                continue;
            };
            if !is_confirmed_missing_local_exe(&exe) {
                continue;
            }
            let friendly = query_string(HKEY_CURRENT_USER, &base, "FriendlyAppName")
                .ok()
                .filter(|s| !s.trim().is_empty() && !s.starts_with('@'))
                .unwrap_or_else(|| app_exe.clone());
            results.push(StaleOpenWithItem {
                id: format!("UserApplication:{app_exe}"),
                kind: StaleEntryKind::UserApplication,
                target: app_exe.clone(),
                entry_name: app_exe,
                display_name: friendly,
                missing_path: Some(exe),
                registry_path: format!(r"HKCU\{base}"),
                reason: "missing_exe".to_string(),
            });
        }
    }

    results.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.target.cmp(&b.target))
    });
    Ok(results)
}

fn strip_hkcu_prefix(reg_path: &str) -> Option<&str> {
    let sub = reg_path.strip_prefix(r"HKCU\")?;
    if sub.is_empty() || sub.contains("..") {
        return None;
    }
    Some(sub)
}

// OpenWithProgids shares a key with other applications, so only back up its selected value.
// Applications\<exe> is removed as a tree. Preserve every nested key, raw value type and byte.
fn read_backup_key(subkey: &str, only_value: Option<&str>) -> Result<BackupKey, String> {
    let key = RegKey::open_read(HKEY_CURRENT_USER, subkey).map_err(|e| e.to_string())?;
    let mut backup = BackupKey::default();
    let names = if let Some(name) = only_value {
        vec![name.to_string()]
    } else {
        let (n_children, n_values) = key_counts(&key)?;
        let children = key.enum_subkeys();
        let mut values = key.enum_value_names();
        // enum_value_names skips the unnamed default. Query it explicitly if present.
        if values.len() + 1 == n_values {
            values.push(String::new());
        }
        if children.len() != n_children || values.len() != n_values {
            return Err(format!("Incomplete registry enumeration: {subkey}"));
        }
        for child in children {
            let data = read_backup_key(&format!(r"{subkey}\{child}"), None)?;
            backup.subkeys.insert(child, data);
        }
        values
    };
    for name in names {
        let wide = to_wide_null(&name);
        let mut ty = REG_VALUE_TYPE(0);
        let mut size = 0;
        unsafe {
            RegQueryValueExW(
                key.raw(),
                PCWSTR(wide.as_ptr()),
                None,
                Some(&mut ty),
                None,
                Some(&mut size),
            )
        }
        .map_err(|e| e.to_string())?;
        let mut data = vec![0; (size as usize).max(1)];
        unsafe {
            RegQueryValueExW(
                key.raw(),
                PCWSTR(wide.as_ptr()),
                None,
                Some(&mut ty),
                Some(data.as_mut_ptr()),
                Some(&mut size),
            )
        }
        .map_err(|e| e.to_string())?;
        data.truncate(size as usize);
        backup.values.insert(
            name,
            BackupValue {
                value_type: ty.0,
                data,
            },
        );
    }
    Ok(backup)
}

fn read_backup_item(item: &StaleOpenWithItem) -> Result<BackupKey, String> {
    let subkey = strip_hkcu_prefix(&item.registry_path).ok_or("Invalid registry path")?;
    let value = match item.kind {
        StaleEntryKind::UserApplication => None,
        _ => Some(item.entry_name.as_str()),
    };
    read_backup_key(subkey, value)
}

fn write_backup(dir: &Path, payload: &CleanupBackupFile) -> Result<String, String> {
    let json = serde_json::to_vec_pretty(payload).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("cleanup-backup-{}.json", utc_now_compact()));
    let mut file = std::fs::File::create_new(&path).map_err(|e| e.to_string())?;
    file.write_all(&json)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn remove_backed_up_item(item: &StaleOpenWithItem, before: &BackupKey) -> Result<(), String> {
    // A reinstall or edit while the backup was being flushed must not be deleted.
    if read_backup_item(item)? != *before
        || item
            .missing_path
            .as_deref()
            .is_some_and(|path| !is_confirmed_missing_local_exe(path))
    {
        return Err("Entry has changed since backup".into());
    }
    let subkey = strip_hkcu_prefix(&item.registry_path).ok_or("Invalid registry path")?;
    match item.kind {
        StaleEntryKind::UserApplication => {
            delete_tree(HKEY_CURRENT_USER, subkey).map_err(|e| e.to_string())
        }
        _ => {
            let active = crate::assoc::query_current_default(&item.target)?;
            let latest = inspect_open_with_prog_id(
                item.kind.clone(),
                &item.target,
                &item.entry_name,
                subkey,
                active.as_deref(),
            );
            if latest.as_ref() != Some(item) {
                return Err("该项已不再符合清理条件".into());
            }
            let key = RegKey::open_write(HKEY_CURRENT_USER, subkey).map_err(|e| e.to_string())?;
            let wide = to_wide_null(&item.entry_name);
            unsafe { RegDeleteValueW(key.raw(), PCWSTR(wide.as_ptr())) }.map_err(|e| e.to_string())
        }
    }
}

/// Only backend-generated, still-eligible entries may reach the registry mutation.
pub fn clean_stale_open_with(
    items: &[StaleOpenWithItem],
    backup_dir: Option<&Path>,
) -> CleanupReport {
    let mut report = CleanupReport {
        removed_count: 0,
        failed_count: items.len(),
        backup_path: None,
        undo_available: false,
        errors: Vec::new(),
    };
    if items.is_empty() {
        return report;
    }
    let Some(dir) = backup_dir else {
        report.errors.push("未指定备份目录，已取消清理".into());
        return report;
    };
    let mut current: HashMap<_, _> = match try_scan_stale_open_with() {
        Ok(found) => found
            .into_iter()
            .map(|item| (item.id.clone(), item))
            .collect(),
        Err(e) => {
            report.errors.push(format!("无法重新扫描，已取消清理：{e}"));
            return report;
        }
    };
    let mut backup = CleanupBackupFile {
        created_at: utc_now_iso(),
        removed_items: Vec::new(),
        registry: BTreeMap::new(),
        undo: Vec::new(),
    };
    for request in items {
        let Some(item) = current
            .remove(&request.id)
            .filter(|latest| latest == request)
        else {
            report
                .errors
                .push(format!("{} 状态已变化，已跳过", request.target));
            continue;
        };
        match read_backup_item(&item) {
            Ok(data) => {
                backup.registry.insert(item.id.clone(), data);
                backup.removed_items.push(item);
            }
            Err(e) => {
                report
                    .errors
                    .push(format!("无法备份 {}，已取消清理：{e}", item.entry_name));
                return report;
            }
        }
    }
    if backup.removed_items.is_empty() {
        return report;
    }
    match write_backup(dir, &backup) {
        Ok(path) => report.backup_path = Some(path),
        Err(e) => {
            report
                .errors
                .insert(0, format!("备份失败，已取消清理：{e}"));
            return report;
        }
    }
    let mut removed = Vec::new();
    for item in &backup.removed_items {
        match remove_backed_up_item(item, &backup.registry[&item.id]) {
            Ok(()) => {
                removed.push(item.clone());
                report.removed_count += 1;
                report.failed_count -= 1;
            }
            Err(e) => report
                .errors
                .push(format!("{} ({}): {e}", item.target, item.entry_name)),
        }
    }
    if report.removed_count > 0 {
        backup.removed_items = removed;
        backup
            .registry
            .retain(|id, _| backup.removed_items.iter().any(|i| i.id == *id));
        if let Some(path) = report.backup_path.as_deref() {
            if let Err(e) = undo::confirm_backup(Path::new(path), &mut backup) {
                report
                    .errors
                    .insert(0, format!("原始备份已保留，无法启用自动撤销：{e}"));
            } else {
                report.undo_available = true;
            }
        }
        notify_shell_assoc_changed();
    }
    report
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
        assert!(!is_confirmed_missing_local_exe(
            r"\\nas-server\tools\ghost.exe"
        ));
        assert!(!is_confirmed_missing_local_exe(r"C:ghost.exe"));
        assert!(!is_confirmed_missing_local_exe(r"C:\Tools\gone.exe.config"));
        assert!(!is_confirmed_missing_local_exe(
            r"C:\%UNKNOWN_DIR%\ghost.exe"
        ));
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
        let ext_root =
            format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}");
        let test_keys = [&class_subkey, &ext_root];
        for path in test_keys {
            assert!(matches!(
                RegKey::open_read(HKEY_CURRENT_USER, path),
                Err(RegError::NotFound)
            ));
        }
        let backup_dir =
            std::env::temp_dir().join(format!("latch_test_cleanup_{}", utc_now_compact()));
        std::fs::create_dir(&backup_dir).unwrap();
        struct TestData<'a>([&'a String; 2], &'a Path);
        impl Drop for TestData<'_> {
            fn drop(&mut self) {
                for path in self.0 {
                    delete_tree(HKEY_CURRENT_USER, path).unwrap();
                }
                std::fs::remove_dir_all(self.1).unwrap();
            }
        }
        let _cleanup = TestData(test_keys, &backup_dir);

        let k_cmd = RegKey::create_write(HKEY_CURRENT_USER, &cmd_subkey).unwrap();
        let stale_command = r#""C:\__Latch_NonExistent_Dir_991__\gone.exe" "%1""#;
        k_cmd.set_string("", stale_command).unwrap();
        let k_owp = RegKey::create_write(HKEY_CURRENT_USER, &owp_subkey).unwrap();
        k_owp.set_string(prog_id, "").unwrap();
        let orphan = "Latch.Custom.__LatchCleanupTest991__";
        k_owp.set_string(orphan, "").unwrap();
        drop(k_owp);

        let found = inspect_open_with_prog_id(
            StaleEntryKind::FileExtOpenWith,
            ext,
            prog_id,
            &owp_subkey,
            None,
        );
        assert!(
            found.is_some(),
            "should detect synthetic stale OpenWith entry"
        );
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

        let tree = read_backup_key(&class_subkey, None).unwrap();
        let command = &tree.subkeys["shell"].subkeys["open"].subkeys["command"].values[""];
        assert_eq!(
            command.value_type,
            windows::Win32::System::Registry::REG_SZ.0
        );
        assert_eq!(
            command.data,
            to_wide_null(stale_command)
                .into_iter()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>()
        );

        // Windows can automatically choose the registered test entry as the default.
        // Leave it intact and exercise successful deletion with a separate orphan.
        let candidates = try_scan_stale_open_with().unwrap();
        let orphaned = candidates
            .iter()
            .find(|i| i.target == ext && i.entry_name == orphan)
            .unwrap();
        let selected = std::slice::from_ref(orphaned);
        let no_backup = clean_stale_open_with(selected, None);
        assert_eq!((no_backup.removed_count, no_backup.failed_count), (0, 1));
        let blocked = backup_dir.join("not-a-directory");
        std::fs::write(&blocked, "test").unwrap();
        let report = clean_stale_open_with(selected, Some(&blocked));
        assert_eq!((report.removed_count, report.failed_count), (0, 1));
        assert!(report.backup_path.is_none());
        assert!(!report.undo_available);
        assert!(report.errors[0].contains("备份失败"), "{report:?}");

        // The application was reinstalled between the original scan and the user's confirmation.
        k_cmd
            .set_string("", r#""C:\Windows\System32\notepad.exe" "%1""#)
            .unwrap();
        let report = clean_stale_open_with(std::slice::from_ref(&item), Some(&backup_dir));
        assert_eq!((report.removed_count, report.failed_count), (0, 1));
        assert!(report.backup_path.is_none());
        assert!(read_backup_item(&item).is_ok());

        let report = clean_stale_open_with(selected, Some(&backup_dir));
        assert_eq!(report.removed_count, 1, "{report:?}");
        assert_eq!(report.failed_count, 0);
        assert!(report.undo_available);
        let path = std::path::PathBuf::from(report.backup_path.unwrap());
        let saved: CleanupBackupFile =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.removed_items, selected);
        assert_eq!(saved.registry[&orphaned.id].values[orphan].data, vec![0, 0]);

        // Verify value is removed
        let k_check = RegKey::open_read(HKEY_CURRENT_USER, &owp_subkey).unwrap();
        assert!(!k_check.enum_value_names().iter().any(|v| v == orphan));
        assert!(k_check.enum_value_names().iter().any(|v| v == prog_id));

        let records = list_cleanup_backups(&backup_dir).unwrap();
        assert_eq!(records.len(), 1);
        assert!(records[0].unavailable_reason.is_none());
        let rows = preview_cleanup_undo(&path).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].blocked_reason.is_none(), "{rows:?}");
        let ids = std::slice::from_ref(&orphaned.id);
        assert!(undo_cleanup(&path, &[]).is_err());
        assert!(undo_cleanup(&path, &[orphaned.id.clone(), "unknown".into()]).is_err());
        assert!(matches!(
            k_check.query_string(orphan),
            Err(RegError::NotFound)
        ));
        let restored = undo_cleanup(&path, ids).unwrap();
        assert_eq!(restored.restored_ids, ids, "{restored:?}");
        assert_eq!(
            read_backup_item(orphaned).unwrap(),
            saved.registry[&orphaned.id]
        );
        assert_eq!(k_check.query_string(prog_id).unwrap(), "");

        let current = RegKey::open_write(HKEY_CURRENT_USER, &owp_subkey).unwrap();
        current.set_string(orphan, "newer").unwrap();
        let repeated = undo_cleanup(&path, ids).unwrap();
        assert!(repeated.restored_ids.is_empty());
        assert_eq!(repeated.errors.len(), 1);
        assert_eq!(k_check.query_string(orphan).unwrap(), "newer");
        assert!(preview_cleanup_undo(&path).unwrap()[0]
            .blocked_reason
            .is_some());

        let mut changed = saved;
        changed.removed_items[0].display_name.push_str(" edited");
        std::fs::write(&path, serde_json::to_vec(&changed).unwrap()).unwrap();
        assert!(preview_cleanup_undo(&path).is_err());
        assert!(undo_cleanup(&path, ids).is_err());
        assert_eq!(k_check.query_string(orphan).unwrap(), "newer");
    }
}
