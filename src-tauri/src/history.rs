use super::{report_summary, sync_tray_menu, AppState};
use das_core::assoc::{
    normalize_target, resolve_prog_id_display_name, AssocQuerySession, ProgIdMetaCache,
};
use das_core::cleanup::{
    list_cleanup_backups, preview_cleanup_undo, undo_cleanup, CleanupBackupMeta, CleanupUndoReport,
    CleanupUndoRow,
};
use das_core::env::probe_system_env;
use das_core::profile::{
    delete_snapshot_file, ensure_not_reparse_point, preview_snapshot, prune_snapshots,
    prune_snapshots_confirmed, rollback_selected, set_snapshot_pinned, snapshot_page,
    snapshot_storage_stats, utc_now_compact, utc_now_iso, write_json_atomic, AssocProfile,
    AssociationRule, BatchApplyReport, RestoreSnapshot, SnapshotComparison, SnapshotEntry,
    SnapshotEntryPreview, SnapshotPage, SnapshotPruneReport, SnapshotRuleChange,
    SnapshotStorageStats, SNAPSHOT_SCHEMA_VERSION,
};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(serde::Deserialize)]
pub(super) struct RuleChange {
    expected: Option<AssociationRule>,
    previous: Option<AssociationRule>,
}

fn restore_rule(profile: &mut AssocProfile, target: &str, before: Option<AssociationRule>) {
    if let Some(rule) = before {
        profile.rules.insert(target.to_owned(), rule);
    } else {
        profile.rules.remove(target);
    }
}

fn undo_rules(
    state: &AppState,
    profile_id: &str,
    changes: BTreeMap<String, RuleChange>,
) -> Result<AssocProfile, String> {
    let _write = state.profile_writes.lock().unwrap();
    if state.settings.lock().unwrap().active_profile_id.as_deref() != Some(profile_id) {
        return Err("启用的配置已变更，未撤销".into());
    }
    let (path, mut profile) = state.load_profile(profile_id)?;
    if changes.is_empty() {
        return Err("没有可撤销的规则".into());
    }
    for (target, change) in &changes {
        if target.is_empty() || target != &normalize_target(target) {
            return Err("要撤销的格式无效".into());
        }
        if profile.rules.get(target) != change.expected.as_ref() {
            return Err(format!("{target} 的规则已更改，未撤销本次操作"));
        }
    }
    for (target, change) in &changes {
        restore_rule(&mut profile, target, change.previous.clone());
    }
    profile.save_to_file(&path)?;
    state
        .notified_drifts
        .lock()
        .unwrap()
        .retain(|(t, _)| !changes.contains_key(t));
    Ok(profile)
}

#[tauri::command]
pub(super) fn undo_profile_rules(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    changes: BTreeMap<String, RuleChange>,
) -> Result<AssocProfile, String> {
    let profile = undo_rules(&state, &profile_id, changes)?;
    sync_tray_menu(&app, &state);
    let _ = app.emit("latch://state-changed", ());
    Ok(profile)
}

/// Called under profile_writes. Persist the matching undo data before replacing the profile.
pub(super) fn save_synced_profile(
    (path, original): (PathBuf, AssocProfile),
    snapshot_path: Option<&str>,
    update: impl FnOnce(&mut AssocProfile),
) -> Result<(), String> {
    // A sync client can replace the file while Windows processes the batch.
    let mut profile = AssocProfile::load_from_file(&path)?;
    if profile.id != original.id || profile.rules != original.rules {
        return Err("操作期间配置已更改，未覆盖新规则".into());
    }
    update(&mut profile);
    if original.rules == profile.rules {
        return Ok(());
    }
    // Re-selecting the current single default does not create a Windows backup.
    let Some(file) = snapshot_path.map(Path::new) else {
        return profile.save_to_file(&path);
    };
    let mut snapshot = RestoreSnapshot::load_from_file(file)?;
    for (target, entry) in &mut snapshot.previous_states {
        let before = original.rules.get(target);
        let after = profile.rules.get(target);
        if before != after {
            entry.profile_change = Some(SnapshotRuleChange {
                profile_id: profile.id.clone(),
                profile_name: profile.name.clone(),
                before: before.cloned(),
                after: after.cloned(),
            });
        }
    }
    write_json_atomic(file, &snapshot)?;
    if let Err(error) = profile.save_to_file(&path) {
        // The system change still has its own independent, usable backup.
        for entry in snapshot.previous_states.values_mut() {
            entry.profile_change = None;
        }
        write_json_atomic(file, &snapshot).map_err(|e| format!("{error}，还原点未能更新：{e}"))?;
        return Err(error);
    }
    Ok(())
}

fn resolve_profile_undo(
    state: &AppState,
    rows: &mut [SnapshotComparison],
    confirming: bool,
) -> Result<Option<(PathBuf, AssocProfile)>, String> {
    let active_id = state.settings.lock().unwrap().active_profile_id.clone();
    let mut profile = None;
    let mut restoring = false;
    for row in rows {
        let Some(preview) = &mut row.profile_change else {
            continue;
        };
        let change = &preview.change;
        let active = active_id.as_ref() == Some(&change.profile_id);
        if active && profile.is_none() {
            profile = Some(state.load_profile(&change.profile_id)?);
        }
        let can_restore = active
            && profile
                .as_ref()
                .is_some_and(|(_, p)| p.rules.get(&row.target) == change.after.as_ref());
        if confirming && preview.can_restore != can_restore {
            return Err(format!("{} 的配置已变化，请重新核对", row.target));
        }
        preview.can_restore = can_restore;
        restoring |= can_restore;
    }
    Ok(profile.filter(|_| restoring))
}

fn sync_restored_rules(
    profile: (PathBuf, AssocProfile),
    selected: Vec<SnapshotComparison>,
    report: &BatchApplyReport,
) -> Result<(), String> {
    let restored: HashSet<_> = report
        .verified_changes()
        .map(|item| item.target.as_str())
        .collect();
    save_synced_profile(profile, report.snapshot_path.as_deref(), |profile| {
        for row in selected {
            if let Some(preview) = row.profile_change.filter(|c| c.can_restore) {
                if restored.contains(row.target.as_str()) {
                    restore_rule(profile, &row.target, preview.change.before);
                }
            }
        }
    })
}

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
    let mode = state
        .settings
        .lock()
        .unwrap()
        .snapshot_retention_mode
        .clone();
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
pub(super) async fn capture_install_backup(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<usize, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let dir = state.snapshots_dir();
        ensure_not_reparse_point(&dir)?;
        // Read Windows directly. Filters, cached results and the current profile never narrow a backup.
        let rows = das_core::catalog::scan_dashboard(true)?;
        let previous_states = rows
            .into_iter()
            .map(|row| {
                (
                    row.target,
                    SnapshotEntry {
                        display_name: row.display_name,
                        prog_id: row.effective_prog_id,
                        intended_prog_id: None,
                        profile_change: None,
                    },
                )
            })
            .collect::<BTreeMap<_, _>>();
        let count = previous_states.len();
        let snap = RestoreSnapshot {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            id: format!("install-{}", utc_now_compact()),
            created_at: utc_now_iso(),
            reason: "安装软件前手动备份".into(),
            source_profile_name: "安装前备份".into(),
            pinned: false,
            previous_states,
        };
        snap.save_to_dir(&dir)?;
        auto_prune_if_configured(&state);
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(super) fn check_observed(
    targets: &[String],
    observed: &BTreeMap<String, String>,
    mut current: impl FnMut(&str) -> Result<Option<String>, String>,
) -> Result<(), String> {
    if targets.is_empty() || targets.len() != observed.len() {
        return Err("请选择要处理的格式".into());
    }
    for target in targets {
        let actual = current(target)?;
        if !matches!((observed.get(target), actual), (Some(old), Some(now)) if old.eq_ignore_ascii_case(&now))
        {
            return Err(format!("{target} 的默认应用已变化，请重新核对"));
        }
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn keep_detected_defaults(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    previous: BTreeMap<String, AssociationRule>,
    observed: BTreeMap<String, String>,
) -> Result<AssocProfile, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let write = state.profile_writes.lock().unwrap();
        let (path, mut profile) =
            super::profile_for_sync(&state, true, Some(&id))?.ok_or("配置已停用")?;
        if previous
            .iter()
            .any(|(t, rule)| profile.rules.get(t) != Some(rule))
        {
            return Err("保护规则已变化，请重新核对".into());
        }
        let session = AssocQuerySession::new()?;
        check_observed(
            &previous.keys().cloned().collect::<Vec<_>>(),
            &observed,
            |t| session.query_current_default(t),
        )?;
        let mut cache = ProgIdMetaCache::default();
        for (target, pid) in &observed {
            super::check_rule_app(&mut cache, target, pid)?;
            super::update_default_rule(
                &mut profile,
                target,
                pid,
                &resolve_prog_id_display_name(pid),
            );
        }
        profile.save_to_file(&path)?;
        state
            .notified_drifts
            .lock()
            .unwrap()
            .retain(|(t, _)| !observed.contains_key(t));
        drop(write);
        sync_tray_menu(&app, &state);
        let _ = app.emit("latch://state-changed", ());
        Ok(profile)
    })
    .await
    .map_err(|e| e.to_string())?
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
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let mut rows = preview_snapshot(&backup_path(&state.snapshots_dir(), &path, false)?)?;
        resolve_profile_undo(&state, &mut rows, false)?;
        Ok(rows)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn rollback_snapshot_file(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    mut selected: Vec<SnapshotComparison>,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let write = state.profile_writes.lock().unwrap();
        let dir = state.snapshots_dir();
        let path = backup_path(&dir, &path, false)?;
        let profile = resolve_profile_undo(&state, &mut selected, true)?;
        let mut report = rollback_selected(&probe_system_env()?, &path, &selected, &dir)?;
        let sync = profile.is_some() && report.applied_count > 0;
        if let Some(profile) = profile.filter(|_| report.applied_count > 0) {
            report.profile_sync_error = sync_restored_rules(profile, selected, &report).err();
        }
        auto_prune_if_configured(&state);
        drop(write);
        if sync && report.profile_sync_error.is_none() {
            sync_tray_menu(&app, &state);
        }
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
    use das_core::applier::ApplyOutcome;
    use das_core::profile::{utc_now_compact, BatchApplyItem, GuardMode};

    #[test]
    fn event_actions_reject_stale_or_partial_selections() {
        let targets = [".doc".into(), ".xls".into()];
        let observed = BTreeMap::from([
            (".doc".into(), "A.Doc".into()),
            (".xls".into(), "A.Xls".into()),
        ]);
        assert!(check_observed(&targets, &observed, |t| Ok(Some(
            observed[t].to_lowercase()
        )))
        .is_ok());
        assert!(check_observed(&targets[..1], &observed, |_| unreachable!()).is_err());
        for value in [None, Some("Other".to_owned())] {
            assert!(check_observed(&targets, &observed, |t| Ok(if t == ".doc" {
                Some(observed[t].clone())
            } else {
                value.clone()
            }))
            .is_err());
        }
    }

    fn rule(id: &str) -> AssociationRule {
        AssociationRule {
            prog_id: id.into(),
            display_name: id.into(),
            guard_mode: GuardMode::AutoRestore,
            executable_hint: None,
            notes: Some("preserve notes".into()),
        }
    }

    #[test]
    fn undo_checks_the_whole_group_and_preserves_other_edits() {
        let state = AppState::default();
        let dir = std::env::temp_dir().join(format!("latch-undo-rules-{}", utc_now_compact()));
        std::fs::create_dir(&dir).unwrap();
        *state.data_dir.write().unwrap() = dir.clone();
        let mut profile = AssocProfile::new("work", "Work");
        profile.rules.insert(".add".into(), rule("New"));
        profile.rules.insert(".edit".into(), rule("New"));
        profile.rules.insert(".other".into(), rule("Other"));
        let path = state.profile_path("work").unwrap();
        profile.save_to_file(&path).unwrap();
        let changes = || {
            BTreeMap::from([
                (
                    ".add".into(),
                    RuleChange {
                        expected: Some(rule("New")),
                        previous: None,
                    },
                ),
                (
                    ".edit".into(),
                    RuleChange {
                        expected: Some(rule("New")),
                        previous: Some(rule("Old")),
                    },
                ),
                (
                    ".remove".into(),
                    RuleChange {
                        expected: None,
                        previous: Some(rule("Deleted")),
                    },
                ),
            ])
        };
        assert!(undo_rules(&state, "work", changes()).is_err());
        state.settings.lock().unwrap().active_profile_id = Some("work".into());
        let mut stale = changes();
        stale
            .get_mut(".edit")
            .unwrap()
            .expected
            .as_mut()
            .unwrap()
            .notes = None;
        assert!(undo_rules(&state, "work", stale).is_err());
        assert_eq!(state.load_profile("work").unwrap().1.rules, profile.rules);
        let undone = undo_rules(&state, "work", changes()).unwrap();
        assert!(!undone.rules.contains_key(".add"));
        assert_eq!(undone.rules[".edit"], rule("Old"));
        assert_eq!(undone.rules[".remove"], rule("Deleted"));
        assert_eq!(undone.rules[".other"], rule("Other"));
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(state.profiles_dir()).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn undo_linked_profile_limits_reverse_backup_to_verified_changes() {
        let state = AppState::default();
        let dir = std::env::temp_dir().join(format!("latch-undo-linked-{}", utc_now_compact()));
        std::fs::create_dir(&dir).unwrap();
        *state.data_dir.write().unwrap() = dir.clone();
        state.settings.lock().unwrap().active_profile_id = Some("work".into());
        let mut profile = AssocProfile::new("work", "Work");
        let path = state.profile_path("work").unwrap();
        profile.rules.insert(".latch_edit".into(), rule("Old"));
        profile.save_to_file(&path).unwrap();
        let mut snap: RestoreSnapshot = serde_json::from_str(
            r#"{
            "schema_version":1,"id":"original","created_at":"2026","reason":"test",
            "source_profile_name":"test","previous_states":{
                ".latch_edit":{"prog_id":null,"intended_prog_id":"New"},
                ".latch_add":{"prog_id":null,"intended_prog_id":"New"},
                ".latch_failed":{"prog_id":null,"intended_prog_id":"New"}
            }
        }"#,
        )
        .unwrap();
        let original = snap.save_to_dir(&dir).unwrap();
        save_synced_profile((path.clone(), profile), original.to_str(), |p| {
            for t in snap.previous_states.keys() {
                p.rules.insert(t.clone(), rule("New"));
            }
        })
        .unwrap();
        let mut rows = preview_snapshot(&original).unwrap();
        resolve_profile_undo(&state, &mut rows, false).unwrap();
        assert!(rows
            .iter()
            .all(|r| r.profile_change.as_ref().unwrap().can_restore));
        let (_, mut later) = state.load_profile("work").unwrap();
        let before_external_edit = (path.clone(), later.clone());
        later.rules.get_mut(".latch_failed").unwrap().notes = None;
        later.save_to_file(&path).unwrap();
        assert!(
            save_synced_profile(before_external_edit, original.to_str(), |p| p.rules.clear())
                .is_err()
        );
        assert!(resolve_profile_undo(&state, &mut rows, true).is_err());
        resolve_profile_undo(&state, &mut rows, false).unwrap();
        assert!(
            !rows
                .iter()
                .find(|r| r.target == ".latch_failed")
                .unwrap()
                .profile_change
                .as_ref()
                .unwrap()
                .can_restore
        );
        later.rules.insert(".latch_failed".into(), rule("New"));
        later.save_to_file(&path).unwrap();
        resolve_profile_undo(&state, &mut rows, false).unwrap();
        let profile = resolve_profile_undo(&state, &mut rows, true)
            .unwrap()
            .unwrap();
        snap.id = "reverse".into();
        let reverse = snap.save_to_dir(&dir).unwrap();
        let report = BatchApplyReport {
            profile_name: "test".into(),
            dry_run: false,
            snapshot_path: Some(reverse.to_string_lossy().into_owned()),
            profile_sync_error: None,
            applied_count: 2,
            skipped_matched_count: 0,
            ucpd_protected_count: 0,
            missing_target_count: 0,
            failed_count: 1,
            items: rows
                .iter()
                .map(|r| BatchApplyItem {
                    target: r.target.clone(),
                    expected_prog_id: String::new(),
                    previous_prog_id: Some("New".into()),
                    outcome: Ok(ApplyOutcome::Applied {
                        assoc: r.target.clone(),
                        target_prog_id: String::new(),
                        verified_match: r.target != ".latch_failed",
                        verified_prog_id: None,
                        mechanism: "mock".into(),
                        computed_hash: String::new(),
                    }),
                })
                .collect(),
        };
        sync_restored_rules(profile, rows, &report).unwrap();
        let restored = state.load_profile("work").unwrap().1;
        assert_eq!(restored.rules[".latch_edit"], rule("Old"));
        assert!(!restored.rules.contains_key(".latch_add"));
        assert_eq!(restored.rules[".latch_failed"], rule("New"));
        let redo = RestoreSnapshot::load_from_file(&reverse)
            .unwrap()
            .previous_states;
        assert_eq!(
            redo[".latch_edit"].profile_change.as_ref().unwrap().after,
            Some(rule("Old"))
        );
        assert_eq!(
            redo[".latch_add"].profile_change.as_ref().unwrap().before,
            Some(rule("New"))
        );
        assert!(redo[".latch_failed"].profile_change.is_none());
        for file in [original, reverse, path] {
            std::fs::remove_file(file).unwrap();
        }
        std::fs::remove_dir(state.profiles_dir()).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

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
