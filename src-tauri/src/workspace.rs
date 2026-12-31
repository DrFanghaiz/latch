//! The persisted preview is display-only. It never enters the live scan,
//! profile comparison or any write path, even when the first scan fails.

use super::{
    load_all_profiles, profile_view, storage, AppSettings, AppState, AssocProfile, AssocSummary,
    Comparison,
};
use das_core::catalog::{AssocCategory, DashboardCache};
use das_core::profile::{ensure_not_reparse_point, write_json_atomic};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

type ProfileFiles = BTreeMap<PathBuf, (u64, u64, u64)>;

#[derive(Default)]
pub(super) struct Cache {
    revision: u64,
    directory: PathBuf,
    active: Option<String>,
    dashboard: DashboardCache,
    profiles: ProfileFiles,
}

#[derive(Serialize)]
pub(super) struct WorkspaceScan {
    revision: u64,
    partial: bool,
    associations: Vec<AssocSummary>,
    settings: AppSettings,
    snooze: u64,
    profiles: Result<Option<Vec<AssocProfile>>, String>,
    comparison: Result<Option<Comparison>, String>,
}

// Directory enumeration on Windows already returns file times and sizes.
// Changes to inactive profiles (including sync conflicts) must also invalidate
// the profile picker, without repeatedly opening and parsing every JSON file.
fn profile_files(dir: &Path) -> Result<ProfileFiles, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(ProfileFiles::new()),
        Err(e) => return Err(format!("无法读取配置目录 {}：{e}", dir.display())),
    };
    let mut files = ProfileFiles::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("无法读取配置目录条目：{e}"))?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("json") {
            let meta = entry
                .metadata()
                .map_err(|e| format!("无法读取 {}：{e}", path.display()))?;
            files.insert(
                path,
                (
                    meta.creation_time(),
                    meta.last_write_time(),
                    meta.file_size(),
                ),
            );
        }
    }
    Ok(files)
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Preview {
    profile: Option<String>,
    // Preset order only. Do not cache executable paths, icons or custom extensions.
    apps: Vec<(String, Option<String>, Option<String>)>,
}

fn preview_path(dir: &Path) -> Result<PathBuf, String> {
    let path = dir.join("workspace-preview.json");
    ensure_not_reparse_point(&path)?;
    Ok(path)
}

fn save_preview(dir: &Path, profile: Option<String>, rows: &[AssocSummary]) -> Result<(), String> {
    let path = preview_path(dir)?;
    let count = AssocCategory::all_curated()
        .iter()
        .map(|c| c.preset_targets().len())
        .sum::<usize>();
    let preview = Preview {
        profile,
        apps: rows
            .iter()
            .take(count)
            .map(|row| {
                (
                    row.target.clone(),
                    row.effective_prog_id.clone(),
                    row.display_name.clone(),
                )
            })
            .collect(),
    };
    match storage::read_optional::<Preview>(&path) {
        Ok(Some(old)) if old == preview => return Ok(()),
        Err(e) => eprintln!("重建上次结果缓存：{e}"),
        _ => {}
    }
    write_json_atomic(&path, &preview)
}

fn read_preview(state: &AppState) -> Result<Vec<AssocSummary>, String> {
    let path = preview_path(&state.current_data_dir())?;
    let Some(preview) = storage::read_optional::<Preview>(&path)? else {
        return Ok(Vec::new());
    };
    if preview.profile != state.settings.lock().unwrap().active_profile_id {
        return Ok(Vec::new());
    }
    let targets = AssocCategory::all_curated().iter().flat_map(|&cat| {
        cat.preset_targets()
            .iter()
            .map(move |&target| (cat, target))
    });
    if !targets
        .clone()
        .map(|(_, target)| target)
        .eq(preview.apps.iter().map(|a| a.0.as_str()))
    {
        return Ok(Vec::new());
    }
    Ok(targets
        .zip(preview.apps)
        .map(
            |((category, target), (_, effective_prog_id, display_name))| AssocSummary {
                target: target.into(),
                category,
                is_protocol: !target.starts_with('.'),
                likely_ucpd_protected: das_core::catalog::is_likely_ucpd_protected(target),
                effective_prog_id,
                display_name,
                executable: None,
                executable_missing: false,
                resolved_icon: None,
                deeplink: None,
            },
        )
        .collect())
}

fn changed_rows(previous: &[AssocSummary], current: &[AssocSummary]) -> (bool, Vec<AssocSummary>) {
    // A changed set or order requires replacing the entire list so removed
    // extensions disappear and newly discovered ones land in the right place.
    if !previous
        .iter()
        .map(|a| &a.target)
        .eq(current.iter().map(|a| &a.target))
    {
        return (false, current.to_vec());
    }
    let changed = previous
        .iter()
        .zip(current)
        .filter(|(a, b)| {
            a.effective_prog_id != b.effective_prog_id
                || a.display_name != b.display_name
                || a.executable != b.executable
                || a.executable_missing != b.executable_missing
                || a.resolved_icon != b.resolved_icon
        })
        .map(|(_, b)| b.clone())
        .collect();
    (true, changed)
}

fn scan(
    state: &AppState,
    include_all_user: bool,
    revision: Option<u64>,
) -> Result<WorkspaceScan, String> {
    let mut cache = state.workspace.lock().unwrap();
    let reuse = revision == Some(cache.revision) && cache.directory == state.current_data_dir();
    let dashboard = DashboardCache::read(include_all_user, reuse.then_some(&cache.dashboard))?;
    let write = state.profile_writes.lock().unwrap();
    let directory = state.current_data_dir();
    let reuse = reuse && directory == cache.directory;
    // Read the active id together with its profile, instead of combining a
    // setting from before the scan with a comparison from after a switch.
    let mut settings = state.settings.lock().unwrap().clone();
    settings.autostart_enabled = super::is_autostart_enabled();
    let active = settings.active_profile_id.clone();
    let (partial, associations) = changed_rows(
        if reuse { cache.dashboard.rows() } else { &[] },
        dashboard.rows(),
    );
    // A damaged profile must not hide the grid of current default apps.
    let dir = directory.join("profiles");
    let profiles = profile_files(&dir).and_then(|files| {
        if reuse && cache.profiles == files {
            return Ok(None);
        }
        let profiles = load_all_profiles(&dir)?;
        cache.profiles = files;
        Ok(Some(profiles))
    });
    let comparison = active
        .as_ref()
        .map(|id| {
            let (_, profile) = state.load_profile(id)?;
            let view = profile_view(state, &profile, dashboard.rows())?;
            Ok(Comparison {
                id: id.clone(),
                updated_at: profile.updated_at,
                view,
            })
        })
        .transpose();
    drop(write);
    if !associations.is_empty() || cache.active != active {
        if let Err(e) = save_preview(&directory, active.clone(), dashboard.rows()) {
            eprintln!("无法保存上次结果：{e}");
        }
    }
    // A duplicate focus event may supersede an in-flight check. If no rows
    // or profiles changed, the previous revision is still a valid base.
    if !partial || !associations.is_empty() || !matches!(profiles, Ok(None)) {
        cache.revision += 1;
    }
    cache.directory = directory;
    cache.active = active;
    cache.dashboard = dashboard;
    Ok(WorkspaceScan {
        revision: cache.revision,
        partial,
        associations,
        settings,
        snooze: state.snooze_remaining_secs(),
        profiles,
        comparison,
    })
}

#[tauri::command]
pub(super) async fn workspace_preview(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<AssocSummary>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || read_preview(&state))
        .await
        .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
pub(super) async fn scan_workspace(
    state: tauri::State<'_, Arc<AppState>>,
    include_all_user: bool,
) -> Result<WorkspaceScan, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || scan(&state, include_all_user, None))
        .await
        .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
pub(super) async fn refresh_workspace(
    state: tauri::State<'_, Arc<AppState>>,
    include_all_user: bool,
    revision: u64,
) -> Result<WorkspaceScan, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || scan(&state, include_all_user, Some(revision)))
        .await
        .map_err(|e| format!("task join failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example(target: &str) -> AssocSummary {
        AssocSummary {
            target: target.into(),
            category: das_core::catalog::categorize_target(target),
            is_protocol: !target.starts_with('.'),
            likely_ucpd_protected: false,
            effective_prog_id: Some("Example.1".into()),
            display_name: Some("Example".into()),
            executable: Some(r"C:\Private\Example.exe".into()),
            executable_missing: false,
            resolved_icon: Some(r"C:\Private\Example.ico".into()),
            deeplink: None,
        }
    }

    #[test]
    fn refresh_returns_only_changed_rows_until_the_target_set_changes() {
        let before = [example(".docx"), example(".custom")];
        let (partial, unchanged) = changed_rows(&before, &before);
        assert!(partial && unchanged.is_empty());
        let mut after = before.clone();
        after[1].effective_prog_id = None;
        let (partial, changed) = changed_rows(&before, &after);
        assert!(partial);
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0].target, ".custom");
        let mut missing = before.clone();
        missing[0].executable_missing = true;
        assert_eq!(changed_rows(&before, &missing).1[0].target, ".docx");
        assert!(!changed_rows(&before, &after[..1]).0);
        assert!(!changed_rows(&before[..1], &after).0);
        after.reverse();
        assert!(!changed_rows(&before, &after).0);
    }

    #[test]
    fn preview_omits_private_paths_and_isolated_data_never_crosses_profiles() {
        let dir = std::env::temp_dir().join(format!(
            "latch-preview-{}-{}",
            std::process::id(),
            das_core::profile::utc_now_compact()
        ));
        std::fs::create_dir(&dir).unwrap();
        let state = AppState::default();
        *state.data_dir.write().unwrap() = dir.clone();
        let mut rows = AssocCategory::all_curated()
            .iter()
            .flat_map(|cat| cat.preset_targets().iter().map(|t| example(t)))
            .collect::<Vec<_>>();
        let count = rows.len();
        rows.push(example(".private-format"));
        save_preview(&dir, None, &rows).unwrap();
        let path = preview_path(&dir).unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("Private") && !raw.contains(".private-format"));
        assert_eq!(read_preview(&state).unwrap().len(), count);
        state.settings.lock().unwrap().active_profile_id = Some("different".into());
        assert!(read_preview(&state).unwrap().is_empty());
        state.settings.lock().unwrap().active_profile_id = None;
        *state.data_dir.write().unwrap() = dir.join("other");
        assert!(read_preview(&state).unwrap().is_empty());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn a_failed_profile_read_can_recover_and_a_stale_revision_gets_every_row() {
        let dir = std::env::temp_dir().join(format!(
            "latch-scan-{}-{}",
            std::process::id(),
            das_core::profile::utc_now_compact()
        ));
        std::fs::create_dir(&dir).unwrap();
        let state = AppState::default();
        *state.data_dir.write().unwrap() = dir.clone();
        std::fs::create_dir(state.profiles_dir()).unwrap();
        let path = state.profile_path("demo").unwrap();
        state.settings.lock().unwrap().active_profile_id = Some("demo".into());
        std::fs::write(&path, b"{").unwrap();
        let first = scan(&state, false, None).unwrap();
        assert!(first.profiles.is_err() && first.comparison.is_err());
        assert!(!first.associations.is_empty());
        write_json_atomic(&path, &AssocProfile::new("demo", "Demo")).unwrap();
        let repaired = scan(&state, false, Some(first.revision)).unwrap();
        assert_eq!(repaired.profiles.unwrap().unwrap()[0].id, "demo");
        assert_eq!(repaired.comparison.unwrap().unwrap().id, "demo");
        let unchanged = scan(&state, false, Some(repaired.revision)).unwrap();
        assert!(unchanged.partial && unchanged.profiles.unwrap().is_none());
        let stale = scan(&state, false, Some(first.revision)).unwrap();
        assert!(!stale.partial && stale.profiles.unwrap().is_some());
        assert_eq!(stale.associations.len(), first.associations.len());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(state.profiles_dir()).unwrap();
        std::fs::remove_file(preview_path(&dir).unwrap()).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
