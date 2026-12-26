//! A cleanup backup is editable JSON and may have arrived from another computer.
//! Only restore bytes that this Windows account recorded after successful deletion.
use super::*;
use crate::profile::write_json_atomic;
use crate::reg::HKEY_CLASSES_ROOT;
use std::collections::HashSet;
use std::fs;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use windows::Win32::Foundation::{LocalFree, HANDLE, HLOCAL};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows::Win32::Storage::FileSystem::{CommitTransaction, CreateTransaction};
use windows::Win32::System::Registry::RegSetValueExW;

#[derive(Debug, Serialize)]
pub struct CleanupBackupMeta {
    pub path: String,
    pub created_at: String,
    pub entry_count: usize,
    pub labels: Vec<String>,
    pub unavailable_reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CleanupUndoRow {
    #[serde(flatten)]
    pub item: StaleOpenWithItem,
    pub blocked_reason: Option<String>,
}

#[derive(Debug, Serialize, Default)]
pub struct CleanupUndoReport {
    pub restored_ids: Vec<String>,
    pub errors: BTreeMap<String, String>,
}

fn windows_protect(data: &[u8], seal: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len().try_into().map_err(|_| "备份过大")?,
        pbData: data.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if seal {
            CryptProtectData(
                &input,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .map_err(|e| format!("Windows 无法验证当前账户的清理备份：{e}"))?;
        let bytes = if output.cbData == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
        };
        let _ = LocalFree(HLOCAL(output.pbData.cast()));
        Ok(bytes)
    }
}

fn undo_payload(path: &Path, backup: &CleanupBackupFile) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&(
        "Latch.cleanup.v1",
        path.file_name().and_then(|s| s.to_str()),
        &backup.created_at,
        &backup.removed_items,
        &backup.registry,
    ))
    .map_err(|e| e.to_string())
}

pub(super) fn confirm_backup(path: &Path, backup: &mut CleanupBackupFile) -> Result<(), String> {
    backup.undo = windows_protect(&undo_payload(path, backup)?, true)?;
    // The pre-delete, unconfirmed copy remains intact if replacement fails.
    write_json_atomic(path, backup)
}

fn read_backup(path: &Path) -> Result<CleanupBackupFile, String> {
    let bytes = fs::read(path).map_err(|e| format!("无法读取清理备份：{e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("清理备份格式有误：{e}"))
}

fn verified_backup(path: &Path) -> Result<CleanupBackupFile, String> {
    let backup = read_backup(path)?;
    if backup.undo.is_empty()
        || windows_protect(&backup.undo, false)? != undo_payload(path, &backup)?
    {
        return Err("备份不完整或已被修改，无法自动撤销".into());
    }
    Ok(backup)
}

pub fn list_cleanup_backups(dir: &Path) -> Result<Vec<CleanupBackupMeta>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("无法读取清理备份目录：{e}")),
    };
    let mut records = vec![];
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("cleanup-backup-")
            || !name.ends_with(".json")
            || !entry.file_type().map_err(|e| e.to_string())?.is_file()
        {
            continue;
        }
        let path = entry.path();
        let mut record = CleanupBackupMeta {
            path: path.to_string_lossy().into_owned(),
            created_at: String::new(),
            entry_count: 0,
            labels: vec![],
            unavailable_reason: None,
        };
        match read_backup(&path) {
            Ok(backup) => {
                record.created_at = backup.created_at;
                record.entry_count = backup.removed_items.len();
                for item in &backup.removed_items {
                    if record.labels.len() == 3 {
                        break;
                    }
                    if !record.labels.contains(&item.display_name) {
                        record.labels.push(item.display_name.clone());
                    }
                }
                if backup.registry.is_empty() {
                    record.unavailable_reason = Some("旧版记录缺少原始数据，无法自动撤销".into());
                } else if backup.undo.is_empty() {
                    record.unavailable_reason = Some("没有已确认的清理结果，无法自动撤销".into());
                }
            }
            Err(e) => record.unavailable_reason = Some(e),
        }
        records.push(record);
    }
    records.sort_by(|a, b| b.path.cmp(&a.path));
    Ok(records)
}

fn check_value_absent(key: &RegKey, name: &str) -> Result<(), String> {
    let wide = to_wide_null(name);
    let result =
        unsafe { RegQueryValueExW(key.raw(), PCWSTR(wide.as_ptr()), None, None, None, None) };
    match result.map_err(RegError::from_error) {
        Err(RegError::NotFound) => Ok(()),
        Ok(()) => Err("该打开方式已存在，未覆盖".into()),
        Err(e) => Err(format!("无法核对打开方式：{e}")),
    }
}

// Reconstruct the allowed HKCU location from the kind, never use a supplied path to write.
fn destination(item: &StaleOpenWithItem) -> Result<String, String> {
    let target = &item.target;
    if target.is_empty()
        || target.contains(['\\', '/', '\0'])
        || target.contains("..")
        || item.entry_name.is_empty()
        || item.entry_name.contains('\0')
    {
        return Err("备份项目名称无效".into());
    }
    let subkey = match item.kind {
        StaleEntryKind::UserApplication
            if target.eq_ignore_ascii_case(&item.entry_name)
                && target.to_ascii_lowercase().ends_with(".exe") =>
        {
            format!(r"Software\Classes\Applications\{target}")
        }
        StaleEntryKind::FileExtOpenWith if target.starts_with('.') => {
            format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{target}\OpenWithProgids"
            )
        }
        StaleEntryKind::ClassesOpenWith if target.starts_with('.') => {
            format!(r"Software\Classes\{target}\OpenWithProgids")
        }
        _ => return Err("无法识别备份项目".into()),
    };
    if !format!(r"HKCU\{subkey}").eq_ignore_ascii_case(&item.registry_path) {
        return Err("备份位置不匹配".into());
    }
    Ok(subkey)
}

fn available(item: &StaleOpenWithItem) -> Result<String, String> {
    let subkey = destination(item)?;
    if item
        .missing_path
        .as_deref()
        .is_some_and(|path| !is_confirmed_missing_local_exe(path))
    {
        return Err("软件已重新安装或路径不可核实".into());
    }
    if item.kind == StaleEntryKind::UserApplication {
        let merged = format!(r"Applications\{}", item.target);
        match RegKey::open_read(HKEY_CLASSES_ROOT, &merged) {
            Err(RegError::NotFound) => {}
            Ok(_) => return Err("已有同名软件记录，未覆盖".into()),
            Err(e) => return Err(format!("无法核对软件：{e}")),
        }
    } else {
        let key = RegKey::open_read(HKEY_CURRENT_USER, &subkey)
            .map_err(|e| format!("原打开方式列表已变化或不可读：{e}"))?;
        check_value_absent(&key, &item.entry_name)?;
        let current = crate::assoc::query_current_default(&item.target)?;
        let latest = inspect_open_with_prog_id(
            item.kind.clone(),
            &item.target,
            &item.entry_name,
            strip_hkcu_prefix(&item.registry_path).ok_or("备份位置无效")?,
            current.as_deref(),
        );
        if latest.as_ref() != Some(item) {
            return Err("软件注册信息或默认应用已变化".into());
        }
    }
    Ok(subkey)
}

pub fn preview_cleanup_undo(path: &Path) -> Result<Vec<CleanupUndoRow>, String> {
    let backup = verified_backup(path)?;
    Ok(backup
        .removed_items
        .into_iter()
        .map(|item| CleanupUndoRow {
            blocked_reason: available(&item).err(),
            item,
        })
        .collect())
}

fn restore_key(
    path: &str,
    data: &BackupKey,
    transaction: HANDLE,
    exclusive: bool,
) -> Result<(), String> {
    let key = RegKey::for_cleanup_undo(path, transaction, exclusive)?;
    for (name, value) in &data.values {
        if !exclusive {
            check_value_absent(&key, name)?;
        }
        let name = to_wide_null(name);
        unsafe {
            RegSetValueExW(
                key.raw(),
                PCWSTR(name.as_ptr()),
                0,
                REG_VALUE_TYPE(value.value_type),
                Some(&value.data),
            )
        }
        .map_err(|e| format!("写入打开方式失败：{e}"))?;
    }
    for (name, child) in &data.subkeys {
        if name.is_empty() || name.contains(['\\', '/', '\0']) {
            return Err("备份中的子项名称无效".into());
        }
        restore_key(&format!(r"{path}\{name}"), child, transaction, true)?;
    }
    Ok(())
}

fn restore_one(item: &StaleOpenWithItem, data: &BackupKey) -> Result<(), String> {
    let path = available(item)?;
    let tree = item.kind == StaleEntryKind::UserApplication;
    if !tree
        && (!data.subkeys.is_empty()
            || data.values.len() != 1
            || !data.values.contains_key(&item.entry_name))
    {
        return Err("打开方式备份内容不完整".into());
    }
    commit_restore(&path, data, tree)
}

fn commit_restore(path: &str, data: &BackupKey, tree: bool) -> Result<(), String> {
    let transaction = unsafe {
        CreateTransaction(
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            PCWSTR::null(),
        )
    }
    .map_err(|e| format!("Windows 无法开始撤销：{e}"))?;
    // Closing an uncommitted transaction discards even a partially restored application tree.
    let _owner = unsafe { OwnedHandle::from_raw_handle(transaction.0 as _) };
    restore_key(path, data, transaction, tree)?;
    unsafe { CommitTransaction(transaction) }.map_err(|e| format!("未能完成撤销：{e}"))
}

pub fn undo_cleanup(path: &Path, ids: &[String]) -> Result<CleanupUndoReport, String> {
    let backup = verified_backup(path)?;
    let mut requested: HashSet<_> = ids.iter().collect();
    if requested.is_empty()
        || requested.len() != ids.len()
        || !requested.iter().all(|id| backup.registry.contains_key(*id))
    {
        return Err("请选择此备份中需要撤销的项目".into());
    }
    let mut report = CleanupUndoReport::default();
    for item in backup.removed_items {
        if requested.remove(&item.id) {
            match restore_one(&item, &backup.registry[&item.id]) {
                Ok(()) => report.restored_ids.push(item.id),
                Err(e) => {
                    report.errors.insert(item.id, e);
                }
            }
        }
    }
    if !report.restored_ids.is_empty() {
        notify_shell_assoc_changed();
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn historical_metadata_is_visible_without_restoring_unverified_data() {
        let dir = std::env::temp_dir().join(format!(
            "latch-old-cleanup-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("cleanup-backup-1.json");
        let broken = dir.join("cleanup-backup-2.json");
        fs::write(&file, r#"{"created_at":"2026-12-22","removed_items":[]}"#).unwrap();
        fs::write(&broken, "{").unwrap();
        let entries = list_cleanup_backups(&dir).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|e| e.unavailable_reason.is_some()));
        assert!(preview_cleanup_undo(&file).is_err());
        assert!(preview_cleanup_undo(&broken).is_err());
        fs::remove_file(file).unwrap();
        fs::remove_file(broken).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn exclusive_tree_restore_is_atomic_and_never_replaces_existing_keys() {
        // Only exercise tree reconstruction beneath an isolated test extension.
        let root = format!(
            r"Software\Classes\.latch_undo_test_{}_{}",
            std::process::id(),
            utc_now_compact()
        );
        assert!(matches!(
            RegKey::open_read(HKEY_CURRENT_USER, &root),
            Err(RegError::NotFound)
        ));
        struct TestKey(String);
        impl Drop for TestKey {
            fn drop(&mut self) {
                match delete_tree(HKEY_CURRENT_USER, &self.0) {
                    Ok(()) | Err(RegError::NotFound) => {}
                    Err(e) => panic!("{e}"),
                }
            }
        }
        let _test = TestKey(root.clone());
        let mut data = BackupKey::default();
        let mut nested = BackupKey::default();
        nested.values.insert(
            String::new(),
            BackupValue {
                value_type: windows::Win32::System::Registry::REG_BINARY.0,
                data: vec![3, 0, 0, 7],
            },
        );
        data.subkeys.insert("Info".into(), nested);
        data.subkeys
            .insert("Z\\invalid".into(), BackupKey::default());
        assert!(commit_restore(&root, &data, true).is_err());
        assert!(matches!(
            RegKey::open_read(HKEY_CURRENT_USER, &root),
            Err(RegError::NotFound)
        ));
        data.subkeys.remove("Z\\invalid");
        data.subkeys.insert("Empty".into(), BackupKey::default());
        commit_restore(&root, &data, true).unwrap();
        assert_eq!(read_backup_key(&root, None).unwrap(), data);
        assert!(commit_restore(&root, &BackupKey::default(), true).is_err());
        assert_eq!(read_backup_key(&root, None).unwrap(), data);
    }

    #[test]
    fn restore_destinations_are_limited_to_known_locations() {
        let mut item = StaleOpenWithItem {
            id: "test".into(),
            kind: StaleEntryKind::ClassesOpenWith,
            target: ".latch_test".into(),
            entry_name: "Test".into(),
            display_name: "Test".into(),
            missing_path: None,
            registry_path: r"HKCU\Software\Classes\.latch_test\OpenWithProgids".into(),
            reason: String::new(),
        };
        assert!(destination(&item).is_ok());
        item.registry_path.push_str(r"\Other");
        assert!(destination(&item).is_err());
        item.target = r".latch_test\Other".into();
        assert!(destination(&item).is_err());
        item.kind = StaleEntryKind::UserApplication;
        assert!(destination(&item).is_err());
    }
}
