use super::{report_summary, AppState};
use das_core::cleanup::{
    list_cleanup_backups, preview_cleanup_undo, undo_cleanup, CleanupBackupMeta, CleanupUndoReport,
    CleanupUndoRow,
};
use das_core::env::probe_system_env;
use das_core::profile::{
    preview_snapshot, rollback_selected, snapshot_page, BatchApplyReport, RestoreSnapshot,
    SnapshotComparison, SnapshotEntryPreview, SnapshotPage,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

fn backup_path(dir: &Path, path: &str, cleanup: bool) -> Result<PathBuf, String> {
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
    Ok(file.to_owned())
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
}
