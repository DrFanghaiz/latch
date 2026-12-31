use super::{report_summary, AppState};
use das_core::cleanup::{
    list_cleanup_backups, preview_cleanup_undo, undo_cleanup, CleanupBackupMeta, CleanupUndoReport,
    CleanupUndoRow,
};
use das_core::env::probe_system_env;
use das_core::profile::{
    delete_snapshot_file, ensure_not_reparse_point, preview_snapshot, prune_snapshots,
    prune_snapshots_confirmed, rollback_selected, set_snapshot_pinned, snapshot_page,
    snapshot_storage_stats, BatchApplyReport, RestoreSnapshot, SnapshotComparison,
    SnapshotEntryPreview, SnapshotPage, SnapshotPruneReport, SnapshotStorageStats,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

fn backup_path(dir: &Path, path: &str, cleanup: bool) -> Result<PathBuf, String> {
    ensure_not_reparse_point(dir)?;
    let file = Path::new(path);
    let name = file
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("无效的备份文件名")?;
    if file != dir.join(name)
        || !name.ends_with(".json")
        || name.contains(':')
        || name.starts_with("cleanup-backup-") != cleanup
        || !std::fs::symlink_metadata(file).is_ok_and(|m| m.is_file())
    {
        return Err("备份不在当前目录或类型不符，请刷新历史记录".into());
    }
    ensure_not_reparse_point(file)?;
    Ok(file.to_owned())
}

pub(super) fn parse_retention_mode(mode: &str) -> Result<(Option<usize>, Option<u32>), String> {
    match mode.trim() {
        "" | "unlimited" => Ok((None, None)),
        "keep_30" => Ok((Some(30), None)),
        "keep_50" => Ok((Some(50), None)),
        "keep_100" => Ok((Some(100), None)),
        "days_30" => Ok((None, Some(30))),
        other => Err(format!("不支持的备份保留策略：{other}")),
    }
}

/// Applies the user's automatic snapshot retention policy after a new snapshot is created.
/// Best-effort: never fails the triggering association operation.
pub(super) fn auto_prune_if_configured(state: &AppState) {
    let mode = state.settings.lock().unwrap().snapshot_retention_mode.clone();
    let Ok((max_count, max_days)) = parse_retention_mode(&mode) else {
        return;
    };
    if max_count.is_none() && max_days.is_none() {
        return;
    }
    let dir = state.snapshots_dir();
    if let Err(e) = prune_snapshots(&dir, max_count, max_days, false) {
        eprintln!("自动清理旧备份失败：{e}");
    }
}

#[tauri::command]
pub(super) async fn list_all_snapshots(
    state: tauri::State<'_, Arc<AppState>>,
    format: String,
    page: usize,
) -> Result<SnapshotPage, String> {
    let dir = state.snapshots_dir();
    tauri::async_runtime::spawn_blocking(move || snapshot_page(&dir, &format, page))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn get_snapshot_storage_stats(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<SnapshotStorageStats, String> {
    let dir = state.snapshots_dir();
    tauri::async_runtime::spawn_blocking(move || snapshot_storage_stats(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn toggle_snapshot_pinned(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    pinned: bool,
) -> Result<bool, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let validated = backup_path(&state.snapshots_dir(), &path, false)?;
        let result = set_snapshot_pinned(&validated, pinned)?;
        let _ = app.emit("latch://state-changed", ());
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn delete_snapshot_backup(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<u64, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let validated = backup_path(&state.snapshots_dir(), &path, false)?;
        let freed = delete_snapshot_file(&validated)?;
        let _ = app.emit("latch://state-changed", ());
        Ok(freed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn delete_cleanup_backup(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<u64, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let validated = backup_path(&state.snapshots_dir(), &path, true)?;
        let size = std::fs::metadata(&validated).map(|m| m.len()).unwrap_or(0);
        std::fs::remove_file(&validated).map_err(|e| format!("无法删除清理备份：{e}"))?;
        let _ = app.emit("latch://state-changed", ());
        Ok(size)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn prune_old_snapshots(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    mode: String,
    dry_run: bool,
    confirmed_paths: Option<Vec<String>>,
) -> Result<SnapshotPruneReport, String> {
    let (max_count, max_days) = parse_retention_mode(&mode)?;
    if !dry_run && confirmed_paths.is_none() {
        return Err("缺少已确认的待清理备份列表，请先预览后再确认".into());
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        if max_count.is_none() && max_days.is_none() {
            return Ok(SnapshotPruneReport::default());
        }
        let expected = if dry_run {
            None
        } else {
            confirmed_paths.as_deref()
        };
        let report = prune_snapshots_confirmed(
            &state.snapshots_dir(),
            max_count,
            max_days,
            dry_run,
            expected,
        )?;
        if !dry_run && report.deleted_count > 0 {
            let _ = app.emit("latch://state-changed", ());
        }
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn snapshot_entries(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<SnapshotEntryPreview>, String> {
    let dir = state.snapshots_dir();
    tauri::async_runtime::spawn_blocking(move || {
        RestoreSnapshot::entries_from_file(&backup_path(&dir, &path, false)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn preview_snapshot_file(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<SnapshotComparison>, String> {
    let dir = state.snapshots_dir();
    tauri::async_runtime::spawn_blocking(move || {
        preview_snapshot(&backup_path(&dir, &path, false)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn rollback_snapshot_file(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    selected: Vec<SnapshotComparison>,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let dir = state.snapshots_dir();
        let path = backup_path(&dir, &path, false)?;
        let report = rollback_selected(&probe_system_env()?, &path, &selected, &dir)?;
        auto_prune_if_configured(&state);
        state.append_audit(
            &app,
            "rollback",
            &report.profile_name,
            report_summary(&report),
        );
        let _ = app.emit("latch://state-changed", ());
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn list_cleanup_history(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<CleanupBackupMeta>, String> {
    let dir = state.snapshots_dir();
    tauri::async_runtime::spawn_blocking(move || list_cleanup_backups(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn preview_cleanup_backup(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<CleanupUndoRow>, String> {
    let dir = state.snapshots_dir();
    tauri::async_runtime::spawn_blocking(move || {
        preview_cleanup_undo(&backup_path(&dir, &path, true)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn undo_cleanup_backup(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    ids: Vec<String>,
) -> Result<CleanupUndoReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let path = backup_path(&state.snapshots_dir(), &path, true)?;
        let report = undo_cleanup(&path, &ids)?;
        if !report.restored_ids.is_empty() {
            state.append_audit(
                &app,
                "cleanup_undo",
                "打开方式",
                format!(
                    "撤销清理，恢复 {} 项打开方式，跳过 {} 项",
                    report.restored_ids.len(),
                    report.errors.len()
                ),
            );
            let _ = app.emit("latch://state-changed", ());
        }
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_files_are_bound_to_directory_and_backup_type() {
        let dir = std::env::temp_dir().join(format!(
            "latch-history-{}",
            das_core::profile::utc_now_compact()
        ));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("cleanup-backup-1.json");
        std::fs::write(&file, "{}").unwrap();
        let path = file.to_str().unwrap();
        assert!(backup_path(&dir, path, true).is_ok());
        assert!(backup_path(&dir, path, false).is_err());
        assert!(backup_path(&dir.join("other"), path, true).is_err());
        assert!(backup_path(&dir, &format!("{path}:other.json"), true).is_err());
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn retention_mode_parser_validates_known_values() {
        assert_eq!(parse_retention_mode("unlimited").unwrap(), (None, None));
        assert_eq!(parse_retention_mode("keep_30").unwrap(), (Some(30), None));
        assert_eq!(parse_retention_mode("keep_50").unwrap(), (Some(50), None));
        assert_eq!(parse_retention_mode("days_30").unwrap(), (None, Some(30)));
        assert!(parse_retention_mode("delete_all").is_err());
    }
}
