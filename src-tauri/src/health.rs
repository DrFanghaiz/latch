//! Configuration health diagnostics and safe, non-destructive repairs:
//! 1. Corrupted or unreadable JSON files (`storage.json`, `settings.json`, `audit.json`, `profiles/*.json`)
//! 2. Cloud-sync conflict / non-canonical copies in `profiles/`
//! 3. Missing / uninstalled target apps across all saved profiles (with unified repair list)
//! 4. Broken portable `.exe` paths registered under `Latch.Custom.*` (checks both `DASExePath` and `command`)
//!
//! Safety invariants:
//! - Rejects Windows directory junctions / symlinks (`FILE_ATTRIBUTE_REPARSE_POINT`).
//! - Every repair re-verifies inside `profile_writes` that the issue still exists (eliminates TOCTOU).
//! - Always drops `profile_writes` BEFORE invoking `sync_tray_ui` (prevents main-thread deadlocks).

use super::{
    reset_guard_context, sanitize_id, storage, storage_pointer_path, sync_tray_ui, AppSettings,
    AppState, AuditEvent, StoragePointer,
};
use das_core::assoc::{
    extract_exe_from_command, is_prog_id_valid, query_current_default, resolve_prog_id_display_name,
};
use das_core::catalog::{categorize_target, is_likely_ucpd_protected};
use das_core::custom_app::{relocate_custom_app, try_list_custom_apps, CustomAppInfo};
use das_core::deeplink::resolve_settings_deeplink;
use das_core::profile::{
    ensure_not_reparse_point, utc_now_compact, utc_now_iso, AssocProfile, AssociationRule,
    DiffItem, DiffStatus,
};
use das_core::reg::to_wide_null;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use windows::core::PCWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, MoveFileExW, BY_HANDLE_FILE_INFORMATION, MOVE_FILE_FLAGS,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CorruptedFileIssue {
    pub kind: String,        // "storage_pointer" | "settings" | "audit" | "profile"
    pub reason_kind: String, // "corrupted" | "read_error"
    pub file_name: String,
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncConflictIssue {
    pub file_name: String,
    pub path: String,
    pub profile_id: String,
    pub profile_name: String,
    pub expected_file_name: String,
    pub updated_at: String,
    pub rule_count: usize,
    pub is_sole_copy: bool,
    pub reason_kind: String, // "duplicate_id" | "filename_mismatch"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissingAppRule {
    pub target: String,
    pub expected_prog_id: String,
    pub expected_display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileMissingAppsIssue {
    pub profile_id: String,
    pub profile_name: String,
    pub is_active: bool,
    pub missing: Vec<MissingAppRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokenPortableAppIssue {
    pub prog_id: String,
    pub display_name: String,
    pub exe_path: String,
    pub extensions: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ConfigHealthReport {
    pub checked_profiles: usize,
    pub checked_portable_apps: usize,
    pub total_issues: usize,
    pub dangling_active_profile_id: Option<String>,
    pub corrupted_files: Vec<CorruptedFileIssue>,
    pub sync_conflicts: Vec<SyncConflictIssue>,
    pub missing_profile_apps: Vec<ProfileMissingAppsIssue>,
    pub broken_portable_apps: Vec<BrokenPortableAppIssue>,
}

/// Atomically moves `src` to `dst` WITHOUT replacing an existing file at `dst`.
/// Prevents overwriting a file that cloud sync restored between a check and a rename.
fn rename_no_replace(src: &Path, dst: &Path) -> Result<(), String> {
    let src_w = to_wide_null(&src.to_string_lossy());
    let dst_w = to_wide_null(&dst.to_string_lossy());
    unsafe {
        MoveFileExW(
            PCWSTR(src_w.as_ptr()),
            PCWSTR(dst_w.as_ptr()),
            MOVE_FILE_FLAGS(0),
        )
        .map_err(|e| format!("{e}"))
    }
}

/// Atomically writes JSON to `path` ONLY if `path` does not already exist (uses `create_new`
/// temp file + Win32 non-overwriting `MoveFileExW(0)`). Returns `Ok(true)` if newly created,
/// or `Ok(false)` if another process (e.g. cloud sync) already created `path` in the meantime.
fn write_json_create_new(path: &Path, value: &impl Serialize) -> Result<bool, String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let parent = path
        .parent()
        .ok_or_else(|| format!("无效目标路径：{}", path.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("无法创建目录 {}：{e}", parent.display()))?;
    let tmp = parent.join(format!(
        ".{}.{}-{}.new.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        std::process::id(),
        utc_now_compact()
    ));
    let mut f =
        File::create_new(&tmp).map_err(|e| format!("无法创建临时文件 {}：{e}", tmp.display()))?;
    if let Err(e) = f.write_all(&bytes).and_then(|_| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入临时文件失败：{e}"));
    }
    drop(f);
    match rename_no_replace(&tmp, path) {
        Ok(()) => Ok(true),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            if path.exists() {
                Ok(false)
            } else {
                Err(format!("保存 {} 失败：{e}", path.display()))
            }
        }
    }
}

/// Checks whether two paths refer to the exact same underlying Windows file (handling
/// case-insensitivity, 8.3 short names, and NTFS hardlinks).
fn same_physical_file(a: &Path, b: &Path) -> bool {
    let file_id = |p: &Path| -> Option<(u32, u32, u32)> {
        let f = File::open(p).ok()?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe {
            GetFileInformationByHandle(HANDLE(f.as_raw_handle() as isize), &mut info).ok()?;
        }
        Some((
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ))
    };
    if let (Some(ia), Some(ib)) = (file_id(a), file_id(b)) {
        return ia == ib;
    }
    if let (Ok(ca), Ok(cb)) = (fs::canonicalize(a), fs::canonicalize(b)) {
        return ca
            .to_string_lossy()
            .eq_ignore_ascii_case(&cb.to_string_lossy());
    }
    a.to_string_lossy()
        .eq_ignore_ascii_case(&b.to_string_lossy())
}

fn inspect_json_file<T: serde::de::DeserializeOwned>(
    path: &Path,
) -> Result<Option<T>, (&'static str, String)> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|e| ("corrupted", format!("{} 格式有误：{e}", path.display()))),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(("read_error", format!("无法读取 {}：{e}", path.display()))),
    }
}

fn portable_app_is_broken(app: &CustomAppInfo) -> bool {
    let exe = app.exe_path.trim();
    if exe.is_empty() || !Path::new(exe).is_file() {
        return true;
    }
    let cmd = app.command.trim();
    if cmd.is_empty() {
        return true;
    }
    let Some(cmd_exe) = extract_exe_from_command(cmd) else {
        return true;
    };
    let cmd_path = Path::new(&cmd_exe);
    if !cmd_path.is_file() {
        return true;
    }
    // If DASExePath and shell\open\command point to different executables, flag as inconsistent.
    !same_physical_file(Path::new(exe), cmd_path)
}

fn scan_config_health_in_dirs(
    default_dir: &Path,
    active_dir: &Path,
    is_portable: bool,
    active_profile_id: Option<&str>,
    portable_apps: &[CustomAppInfo],
    prog_id_checker: impl Fn(&str) -> bool,
) -> Result<ConfigHealthReport, String> {
    let mut report = ConfigHealthReport {
        checked_portable_apps: portable_apps.len(),
        ..ConfigHealthReport::default()
    };

    // 1. Check storage pointer (skipped in portable mode, which never uses storage.json),
    // settings.json, and audit.json directly via inspect_json_file
    // (never gate with `.is_file()`, which masks permission/read errors as `false`).
    if !is_portable {
        let ptr_path = storage_pointer_path(default_dir);
        if let Err((reason_kind, error)) = inspect_json_file::<StoragePointer>(&ptr_path) {
            report.corrupted_files.push(CorruptedFileIssue {
                kind: "storage_pointer".into(),
                reason_kind: reason_kind.into(),
                file_name: "storage.json".into(),
                path: ptr_path.to_string_lossy().to_string(),
                error,
            });
        }
    }

    let settings_path = active_dir.join("settings.json");
    if let Err((reason_kind, error)) = inspect_json_file::<AppSettings>(&settings_path) {
        report.corrupted_files.push(CorruptedFileIssue {
            kind: "settings".into(),
            reason_kind: reason_kind.into(),
            file_name: "settings.json".into(),
            path: settings_path.to_string_lossy().to_string(),
            error,
        });
    }

    let audit_path = active_dir.join("audit.json");
    if let Err((reason_kind, error)) = inspect_json_file::<Vec<AuditEvent>>(&audit_path) {
        report.corrupted_files.push(CorruptedFileIssue {
            kind: "audit".into(),
            reason_kind: reason_kind.into(),
            file_name: "audit.json".into(),
            path: audit_path.to_string_lossy().to_string(),
            error,
        });
    }

    // 2. Scan profiles/ for corrupted JSON, sync conflicts, and missing target apps.
    // Surface real directory read errors instead of silently reporting "healthy".
    let profiles_dir = active_dir.join("profiles");
    let mut valid_profiles: Vec<(PathBuf, AssocProfile)> = Vec::new();
    let mut id_counts: HashMap<String, usize> = HashMap::new();

    match fs::read_dir(&profiles_dir) {
        Ok(entries) => {
            let mut paths: Vec<PathBuf> = Vec::new();
            for entry in entries {
                let entry = entry.map_err(|e| format!("读取配置目录条目失败：{e}"))?;
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) == Some("json") {
                    paths.push(p);
                }
            }
            paths.sort();

            for path in paths {
                let file_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_string();
                match inspect_json_file::<AssocProfile>(&path) {
                    Ok(Some(profile)) => {
                        *id_counts.entry(profile.id.clone()).or_insert(0) += 1;
                        valid_profiles.push((path, profile));
                    }
                    Ok(None) => {}
                    Err((reason_kind, error)) => {
                        report.corrupted_files.push(CorruptedFileIssue {
                            kind: "profile".into(),
                            reason_kind: reason_kind.into(),
                            file_name,
                            path: path.to_string_lossy().to_string(),
                            error,
                        });
                    }
                }
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("无法读取配置目录 {}：{e}", profiles_dir.display())),
    }

    let mut canonical_ids = HashMap::new();
    for (path, profile) in &valid_profiles {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        let expected_name = format!("{}.json", sanitize_id(&profile.id));
        let name_mismatch = !file_name.eq_ignore_ascii_case(&expected_name);
        let count = id_counts.get(&profile.id).copied().unwrap_or(0);

        if name_mismatch {
            report.sync_conflicts.push(SyncConflictIssue {
                file_name,
                path: path.to_string_lossy().to_string(),
                profile_id: profile.id.clone(),
                profile_name: profile.name.clone(),
                expected_file_name: expected_name,
                updated_at: profile.updated_at.clone(),
                rule_count: profile.rules.len(),
                is_sole_copy: count <= 1,
                reason_kind: if count > 1 {
                    "duplicate_id".into()
                } else {
                    "filename_mismatch".into()
                },
            });
            continue;
        }

        report.checked_profiles += 1;
        canonical_ids.insert(profile.id.clone(), true);

        let mut missing = Vec::new();
        for (target, rule) in &profile.rules {
            if !prog_id_checker(&rule.prog_id) {
                missing.push(MissingAppRule {
                    target: target.clone(),
                    expected_prog_id: rule.prog_id.clone(),
                    expected_display_name: rule.display_name.clone(),
                });
            }
        }
        if !missing.is_empty() {
            missing.sort_by(|a, b| a.target.cmp(&b.target));
            report.missing_profile_apps.push(ProfileMissingAppsIssue {
                profile_id: profile.id.clone(),
                profile_name: profile.name.clone(),
                is_active: active_profile_id.is_some_and(|aid| aid == profile.id),
                missing,
            });
        }
    }

    if let Some(active_id) = active_profile_id {
        if !canonical_ids.contains_key(active_id) {
            report.dangling_active_profile_id = Some(active_id.to_string());
        }
    }

    // 3. Check registered portable apps for missing executables (both DASExePath and command)
    for app in portable_apps {
        if portable_app_is_broken(app) {
            report.broken_portable_apps.push(BrokenPortableAppIssue {
                prog_id: app.prog_id.clone(),
                display_name: app.display_name.clone(),
                exe_path: app.exe_path.clone(),
                extensions: app.extensions.clone(),
            });
        }
    }

    report.total_issues = report.corrupted_files.len()
        + report.sync_conflicts.len()
        + report.missing_profile_apps.len()
        + report.broken_portable_apps.len()
        + usize::from(report.dangling_active_profile_id.is_some());
    Ok(report)
}

fn validate_managed_json_target(
    default_dir: &Path,
    active_dir: &Path,
    is_portable: bool,
    raw_path: &str,
) -> Result<(PathBuf, PathBuf, &'static str), String> {
    let candidate = PathBuf::from(raw_path);
    let name = candidate
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("无效的文件路径")?
        .to_string();
    if name.contains(':') || !name.ends_with(".json") {
        return Err("仅允许操作 Latch 数据目录内的 JSON 文件".into());
    }
    if !fs::symlink_metadata(&candidate).is_ok_and(|m| m.is_file()) {
        return Err("目标文件不存在或已被移走，请重新检查".into());
    }
    ensure_not_reparse_point(&candidate)?;

    let ptr = storage_pointer_path(default_dir);
    let settings = active_dir.join("settings.json");
    let audit = active_dir.join("audit.json");
    let profiles_dir = active_dir.join("profiles");

    if candidate == ptr {
        if is_portable {
            return Err("当前为便携模式，不使用默认目录的 storage.json".into());
        }
        ensure_not_reparse_point(default_dir)?;
        Ok((candidate, default_dir.to_path_buf(), "storage_pointer"))
    } else if candidate == settings {
        ensure_not_reparse_point(active_dir)?;
        Ok((candidate, active_dir.to_path_buf(), "settings"))
    } else if candidate == audit {
        ensure_not_reparse_point(active_dir)?;
        Ok((candidate, active_dir.to_path_buf(), "audit"))
    } else if candidate == profiles_dir.join(&name) {
        ensure_not_reparse_point(active_dir)?;
        ensure_not_reparse_point(&profiles_dir)?;
        Ok((candidate, active_dir.to_path_buf(), "profile"))
    } else {
        Err("拒绝操作 Latch 配置目录之外的文件".into())
    }
}

/// Re-verifies inside the write lock that the target file STILL exhibits the expected issue
/// before moving it into `quarantine/` (eliminates TOCTOU against cloud sync recovery).
fn verify_issue_still_present(
    source: &Path,
    file_kind: &str,
    expected_kind: &str,
) -> Result<(), String> {
    match (file_kind, expected_kind) {
        ("storage_pointer", "storage_pointer") => {
            if inspect_json_file::<StoragePointer>(source).is_ok() {
                return Err("storage.json 已恢复正常，未执行隔离".into());
            }
        }
        ("settings", "settings") => {
            if inspect_json_file::<AppSettings>(source).is_ok() {
                return Err("settings.json 已恢复正常，未执行隔离".into());
            }
        }
        ("audit", "audit") => {
            if inspect_json_file::<Vec<AuditEvent>>(source).is_ok() {
                return Err("audit.json 已恢复正常，未执行隔离".into());
            }
        }
        ("profile", "profile") => {
            if inspect_json_file::<AssocProfile>(source).is_ok() {
                return Err("该配置文件已恢复可读，未执行隔离，请重新检查".into());
            }
        }
        ("profile", "sync_conflict") => {
            let profile = AssocProfile::load_from_file(source)
                .map_err(|_| "该文件状态已变化，请重新检查".to_string())?;
            let expected = format!("{}.json", sanitize_id(&profile.id));
            let current_name = source
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            if current_name.eq_ignore_ascii_case(&expected) {
                return Err("该文件已是规范配置文件，未执行隔离".into());
            }
            // Also verify another distinct, non-reparse valid copy with the same profile ID
            // still exists so a race or hardlink alias cannot quarantine the sole remaining copy.
            let mut has_peer_copy = false;
            if let Some(entries) = source.parent().and_then(|p| fs::read_dir(p).ok()) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) != Some("json") {
                        continue;
                    }
                    if ensure_not_reparse_point(&p).is_err() || same_physical_file(&p, source) {
                        continue;
                    }
                    if AssocProfile::load_from_file(&p).is_ok_and(|other| other.id == profile.id) {
                        has_peer_copy = true;
                        break;
                    }
                }
            }
            if !has_peer_copy {
                return Err(
                    "该文件已成为此配置仅存的副本，已阻止隔离，请重新检查后改用「恢复文件名」"
                        .into(),
                );
            }
        }
        _ => return Err("文件类型与检查结果不符，请重新检查".into()),
    }
    Ok(())
}

fn quarantine_file_in_dirs(
    default_dir: &Path,
    active_dir: &Path,
    is_portable: bool,
    raw_path: &str,
    expected_kind: &str,
) -> Result<(PathBuf, PathBuf, &'static str), String> {
    let (source, root_dir, file_kind) =
        validate_managed_json_target(default_dir, active_dir, is_portable, raw_path)?;
    verify_issue_still_present(&source, file_kind, expected_kind)?;

    let file_name = source
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file.json");
    let quarantine_dir = root_dir.join("quarantine");
    ensure_not_reparse_point(&quarantine_dir)?;
    fs::create_dir_all(&quarantine_dir).map_err(|e| format!("无法创建隔离目录：{e}"))?;
    ensure_not_reparse_point(&quarantine_dir)?;
    let stamp = utc_now_compact();
    let mut dest = quarantine_dir.join(format!("{file_name}.{stamp}.bak"));
    let mut attempt = 0u32;
    while dest.exists() && attempt < 32 {
        attempt += 1;
        dest = quarantine_dir.join(format!("{file_name}.{stamp}-{attempt}.bak"));
    }
    rename_no_replace(&source, &dest).map_err(|e| format!("无法将文件移入隔离目录：{e}"))?;
    Ok((source, dest, file_kind))
}

#[tauri::command]
pub(super) async fn scan_config_health(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<ConfigHealthReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let default_dir = state.default_data_dir.clone();
        let active_dir = state.current_data_dir();
        let is_portable = state.storage_mode.read().unwrap().as_str() == "portable";
        let active_id = state.settings.lock().unwrap().active_profile_id.clone();
        let portable_apps = try_list_custom_apps()?;
        scan_config_health_in_dirs(
            &default_dir,
            &active_dir,
            is_portable,
            active_id.as_deref(),
            &portable_apps,
            is_prog_id_valid,
        )
    })
    .await
    .map_err(|e| format!("配置健康检查失败：{e}"))?
}

#[tauri::command]
pub(super) async fn quarantine_health_file(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    expected_kind: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut need_tray_sync = false;
        let dest_str = {
            let _write = state.profile_writes.lock().unwrap();
            let _audit_guard = if expected_kind == "audit" {
                Some(storage::lock_audit_writes())
            } else {
                None
            };
            // Hold `settings` lock BEFORE quarantining settings.json or storage.json (maintaining
            // strict `profile_writes -> settings` order) so concurrent saves cannot race.
            let mut settings_guard =
                if expected_kind == "settings" || expected_kind == "storage_pointer" {
                    Some(state.settings.lock().unwrap())
                } else {
                    None
                };

            let is_portable = state.storage_mode.read().unwrap().as_str() == "portable";
            let active_dir = state.current_data_dir();
            let (source, dest, kind) = quarantine_file_in_dirs(
                &state.default_data_dir,
                &active_dir,
                is_portable,
                &path,
                &expected_kind,
            )?;

            if kind == "storage_pointer" {
                let guard = settings_guard
                    .as_mut()
                    .expect("settings lock acquired for storage_pointer quarantine");
                // Switch runtime storage immediately back to default_data_dir and load its settings
                // (falling back to safe defaults if default_dir/settings.json is also unreadable).
                let loaded = match storage::read_optional::<AppSettings>(
                    &state.default_data_dir.join("settings.json"),
                ) {
                    Ok(saved) => AppSettings {
                        autostart_enabled: super::is_autostart_enabled(),
                        ..saved.unwrap_or_default()
                    },
                    Err(_) => AppSettings {
                        autostart_enabled: super::is_autostart_enabled(),
                        ..AppSettings::default()
                    },
                };
                *state.data_dir.write().unwrap() = state.default_data_dir.clone();
                *state.storage_mode.write().unwrap() = "default".to_string();
                **guard = loaded;
                state.pauses.lock().unwrap().clear();
                need_tray_sync = true;
            } else if kind == "settings" {
                let guard = settings_guard
                    .as_mut()
                    .expect("settings lock acquired for settings quarantine");
                let reset = AppSettings {
                    autostart_enabled: super::is_autostart_enabled(),
                    ..AppSettings::default()
                };
                match write_json_create_new(&source, &reset) {
                    Ok(true) => {
                        **guard = reset;
                        state.pauses.lock().unwrap().clear();
                        need_tray_sync = true;
                    }
                    Ok(false) => {
                        // Cloud sync or another process created a fresh settings.json right after
                        // quarantine — NEVER overwrite it! Adopt it if valid; otherwise report.
                        match inspect_json_file::<AppSettings>(&source) {
                            Ok(Some(restored)) => {
                                **guard = restored;
                                state.pauses.lock().unwrap().clear();
                                need_tray_sync = true;
                            }
                            Ok(None) | Err(_) => {
                                return Err(format!(
                                    "损坏设置已移入 {}，期间外部同步写入了新设置文件但尚不可读，已保留外部文件避免覆盖，请重新检查",
                                    dest.display()
                                ));
                            }
                        }
                    }
                    Err(e) => {
                        let rb = rename_no_replace(&dest, &source);
                        return Err(match rb {
                            Ok(()) => format!("无法写入默认设置，已还原原文件：{e}"),
                            Err(re) => format!(
                                "已将损坏设置移入 {}，但写入默认设置失败（{e}），且未能原位还原（{re}）",
                                dest.display()
                            ),
                        });
                    }
                }
            } else if kind == "profile" {
                // Only clear `active_profile_id` when the quarantined file IS the canonical file
                // of the currently active profile — never clear an unrelated active profile.
                let mut guard = state.settings.lock().unwrap();
                if let Some(id) = guard.active_profile_id.clone() {
                    if let Ok(expected_path) = state.profile_path(&id) {
                        let is_active_file = expected_path
                            .to_string_lossy()
                            .eq_ignore_ascii_case(&source.to_string_lossy());
                        if is_active_file {
                            let next = AppSettings {
                                active_profile_id: None,
                                ..guard.clone()
                            };
                            if let Err(e) = state.persist_settings(&next) {
                                let rb = rename_no_replace(&dest, &source);
                                return Err(match rb {
                                    Ok(()) => format!("无法更新当前配置状态，已还原原文件：{e}"),
                                    Err(re) => format!(
                                        "文件已移入 {}，但更新设置失败（{e}），且未能原位还原（{re}）",
                                        dest.display()
                                    ),
                                });
                            }
                            *guard = next;
                            state.pauses.lock().unwrap().clear();
                            need_tray_sync = true;
                        }
                    }
                }
            }
            dest.to_string_lossy().to_string()
            // `_write`, `_audit_guard`, and `settings_guard` drop here BEFORE tray / UI events!
        };

        if need_tray_sync {
            reset_guard_context(&app, &state);
            sync_tray_ui(&app, &state, None);
        }
        let _ = app.emit("latch://state-changed", ());
        Ok(dest_str)
    })
    .await
    .map_err(|e| format!("隔离文件失败：{e}"))?
}

/// Restores the canonical `<sanitize_id(id)>.json` filename for a sole valid profile copy
/// whose file name diverged from its profile ID (e.g. accidental manual rename).
#[tauri::command]
pub(super) async fn restore_canonical_profile_name(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let new_name = {
            let _write = state.profile_writes.lock().unwrap();
            let is_portable = state.storage_mode.read().unwrap().as_str() == "portable";
            let active_dir = state.current_data_dir();
            let (source, _, kind) = validate_managed_json_target(
                &state.default_data_dir,
                &active_dir,
                is_portable,
                &path,
            )?;
            if kind != "profile" {
                return Err("只能恢复配置文件的名称".into());
            }
            let profile = AssocProfile::load_from_file(&source)?;
            let expected = format!("{}.json", sanitize_id(&profile.id));
            let dest = active_dir.join("profiles").join(&expected);
            if dest.exists() {
                return Err(format!(
                    "已存在规范文件 {expected}，请改用「对比并合并」处理"
                ));
            }
            // Atomic non-overwriting rename so a concurrent cloud-sync restore at `dest` can
            // NEVER be clobbered.
            rename_no_replace(&source, &dest).map_err(|e| {
                format!(
                    "重命名配置文件失败（目标 {expected} 可能已被同步恢复，已保留两份文件）：{e}"
                )
            })?;
            expected
        };
        sync_tray_ui(&app, &state, None);
        let _ = app.emit("latch://state-changed", ());
        Ok(new_name)
    })
    .await
    .map_err(|e| format!("恢复配置文件名失败：{e}"))?
}

#[tauri::command]
pub(super) fn clear_dangling_active_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    expected_profile_id: String,
) -> Result<(), String> {
    {
        let _write = state.profile_writes.lock().unwrap();
        let mut guard = state.settings.lock().unwrap();
        if guard.active_profile_id.as_deref() != Some(expected_profile_id.as_str()) {
            return Err("当前启用的配置已变化，请重新检查".into());
        }
        // Re-verify the profile is genuinely missing or unreadable before deactivating.
        if state.load_profile(&expected_profile_id).is_ok() {
            return Err("该配置已恢复正常，无需停用".into());
        }
        let next = AppSettings {
            active_profile_id: None,
            ..guard.clone()
        };
        state.persist_settings(&next)?;
        *guard = next;
        state.pauses.lock().unwrap().clear();
        // Drop `profile_writes` BEFORE touching tray UI.
    }
    reset_guard_context(&app, &state);
    sync_tray_ui(&app, &state, Some(0));
    let _ = app.emit("latch://state-changed", ());
    Ok(())
}

/// Lists every rule in `profile_id` whose target ProgId fails `is_prog_id_valid` (matching
/// `scan_config_health` even when Windows still points at the stale ProgId).
#[tauri::command]
pub(super) async fn list_missing_rules_for_profile(
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
) -> Result<Vec<DiffItem>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (_, profile) = state.load_profile(&profile_id)?;
        let mut items = Vec::new();
        let mut meta = das_core::assoc::ProgIdMetaCache::default();
        for (target, rule) in &profile.rules {
            if is_prog_id_valid(&rule.prog_id) {
                continue;
            }
            let actual = query_current_default(target).unwrap_or(None);
            let actual_display_name = actual.as_deref().map(resolve_prog_id_display_name);
            items.push(DiffItem {
                target: target.clone(),
                category: categorize_target(target),
                likely_ucpd_protected: is_likely_ucpd_protected(target),
                status: DiffStatus::TargetMissing,
                expected_prog_id: rule.prog_id.clone(),
                expected_display_name: rule.display_name.clone(),
                actual_executable_missing: actual
                    .as_deref()
                    .is_some_and(|id| meta.executable_missing(id)),
                actual_prog_id: actual,
                actual_display_name,
                guard_mode: rule.guard_mode,
                deeplink: resolve_settings_deeplink(&rule.prog_id, Some(target)),
                fallback_suggestions: Vec::new(),
            });
        }
        items.sort_by(|a, b| a.target.cmp(&b.target));
        Ok(items)
    })
    .await
    .map_err(|e| format!("无法读取缺失软件列表：{e}"))?
}

/// Guarded repair for missing-app rules: inside `profile_writes`, re-verifies that every target
/// being updated or removed STILL matches the reviewed `expected_missing_prog_ids` AND is still
/// invalid according to `is_prog_id_valid`, preventing stale modal snapshots from overwriting
/// rules that were already updated or restored via cloud sync.
#[tauri::command]
pub(super) async fn repair_missing_profile_rules(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    expected_missing_prog_ids: HashMap<String, String>,
    upserts: HashMap<String, AssociationRule>,
    removals: Vec<String>,
) -> Result<AssocProfile, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let updated = {
            let _write = state.profile_writes.lock().unwrap();
            let (path, mut profile) = state.load_profile(&profile_id)?;
            for target in upserts.keys().chain(removals.iter()) {
                let expected = expected_missing_prog_ids
                    .get(target)
                    .ok_or_else(|| format!("缺少 {target} 的原规则校验信息，请重新检查"))?;
                let current_rule = profile
                    .rules
                    .get(target)
                    .ok_or_else(|| format!("配置中的 {target} 规则已被修改，请重新检查后再修复"))?;
                if &current_rule.prog_id != expected || is_prog_id_valid(&current_rule.prog_id) {
                    return Err(format!(
                        "配置中的 {target} 规则已变化或对应软件已恢复，已取消保存，请重新检查"
                    ));
                }
            }
            for (target, rule) in &upserts {
                if !is_prog_id_valid(&rule.prog_id) {
                    return Err(format!(
                        "为 {target} 选择的新软件（{}）在当前系统上不可用，请重新选择",
                        rule.display_name
                    ));
                }
            }
            for (target, mut rule) in upserts {
                // Always preserve the latest on-disk guard_mode from the freshly loaded profile.
                if let Some(existing) = profile.rules.get(&target) {
                    rule.guard_mode = existing.guard_mode;
                }
                profile.rules.insert(target, rule);
            }
            for target in removals {
                profile.rules.remove(&target);
            }
            profile.updated_at = utc_now_iso();
            profile.save_to_file(&path)?;
            profile
        };
        sync_tray_ui(&app, &state, None);
        let _ = app.emit("latch://state-changed", ());
        Ok(updated)
    })
    .await
    .map_err(|e| format!("修复配置规则失败：{e}"))?
}

#[tauri::command]
pub(super) async fn relocate_portable_app(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    prog_id: String,
    new_exe_path: String,
) -> Result<CustomAppInfo, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let info = relocate_custom_app(&prog_id, &new_exe_path)?;
        state.icons.clear_png_cache();
        let _ = app.emit("latch://state-changed", ());
        Ok(info)
    })
    .await
    .map_err(|e| format!("更新便携软件路径失败：{e}"))?
}

#[tauri::command]
pub(super) fn open_data_dir(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    let dir = state.current_data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法访问配置目录：{e}"))?;
    let verb = to_wide_null("open");
    let target = to_wide_null(&dir.to_string_lossy());
    let rc = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (rc.0 as isize) <= 32 {
        return Err(format!("无法打开目录（错误代码 {}）", rc.0 as isize));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use das_core::profile::{AssociationRule, GuardMode};

    #[test]
    fn health_scan_detects_corrupted_conflicts_missing_apps_and_rechecks_before_quarantine() {
        let dir = std::env::temp_dir().join(format!(
            "latch-health-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        let profiles_dir = dir.join("profiles");
        fs::create_dir_all(&profiles_dir).unwrap();

        let mut work = AssocProfile::new("work", "Daily Work");
        work.rules.insert(
            ".mp4".into(),
            AssociationRule {
                prog_id: "Missing.Player".into(),
                display_name: "Missing Player".into(),
                executable_hint: None,
                guard_mode: GuardMode::Notify,
                notes: None,
            },
        );
        work.save_to_file(&profiles_dir.join("work.json")).unwrap();

        // OneDrive-style duplicate conflict copy
        work.save_to_file(&profiles_dir.join("work-DESKTOP-PC2.json"))
            .unwrap();

        // Sole non-canonical renamed profile
        let mut solo = AssocProfile::new("solo", "Solo Profile");
        solo.save_to_file(&profiles_dir.join("solo-renamed.json"))
            .unwrap();

        // Corrupted profile & audit log
        fs::write(profiles_dir.join("broken.json"), b"{").unwrap();
        fs::write(dir.join("audit.json"), b"not-json").unwrap();

        let portables = vec![
            CustomAppInfo {
                prog_id: "Latch.Custom.OldTool".into(),
                display_name: "OldTool".into(),
                exe_path: r"Z:\DefinitelyMissing\OldTool.exe".into(),
                command: String::new(),
                default_icon: String::new(),
                extensions: vec![".txt".into()],
            },
            CustomAppInfo {
                prog_id: "Latch.Custom.HalfBroken".into(),
                display_name: "HalfBroken".into(),
                exe_path: r"C:\Windows\System32\notepad.exe".into(),
                command: r#""Z:\DefinitelyMissing\Old.exe" "%1""#.into(),
                default_icon: String::new(),
                extensions: vec![".log".into()],
            },
        ];

        let report = scan_config_health_in_dirs(
            &dir,
            &dir,
            false,
            Some("deleted-profile"),
            &portables,
            |pid| pid != "Missing.Player",
        )
        .unwrap();

        assert_eq!(report.checked_profiles, 1);
        assert_eq!(report.checked_portable_apps, 2);
        assert_eq!(report.corrupted_files.len(), 2);
        assert_eq!(report.sync_conflicts.len(), 2);
        let dup = report
            .sync_conflicts
            .iter()
            .find(|c| c.file_name == "work-DESKTOP-PC2.json")
            .unwrap();
        assert!(!dup.is_sole_copy);
        assert_eq!(dup.reason_kind, "duplicate_id");
        let sole = report
            .sync_conflicts
            .iter()
            .find(|c| c.file_name == "solo-renamed.json")
            .unwrap();
        assert!(sole.is_sole_copy);
        assert_eq!(sole.reason_kind, "filename_mismatch");
        assert_eq!(report.missing_profile_apps.len(), 1);
        assert_eq!(report.broken_portable_apps.len(), 2);
        assert_eq!(
            report.dangling_active_profile_id.as_deref(),
            Some("deleted-profile")
        );

        // Quarantining a healthy file with expected_kind="profile" MUST be refused (TOCTOU guard)
        assert!(quarantine_file_in_dirs(
            &dir,
            &dir,
            false,
            &profiles_dir.join("work.json").to_string_lossy(),
            "profile"
        )
        .is_err());
        assert!(profiles_dir.join("work.json").exists());

        // Quarantining genuinely corrupted file succeeds
        let broken_path = profiles_dir.join("broken.json");
        let (_, bak, kind) =
            quarantine_file_in_dirs(&dir, &dir, false, &broken_path.to_string_lossy(), "profile")
                .unwrap();
        assert_eq!(kind, "profile");
        assert!(!broken_path.exists());
        assert!(bak.exists());

        // External file must be rejected
        let external = dir.join("other.json");
        fs::write(&external, b"{").unwrap();
        assert!(
            quarantine_file_in_dirs(&dir, &dir, false, &external.to_string_lossy(), "profile")
                .is_err()
        );

        // Portable mode ignores default_dir/storage.json and refuses quarantining it
        let ptr = storage_pointer_path(&dir);
        fs::write(&ptr, b"{bad").unwrap();
        let portable_active = dir.join("portable-data");
        fs::create_dir_all(&portable_active).unwrap();
        let portable_report =
            scan_config_health_in_dirs(&dir, &portable_active, true, None, &[], |_| true).unwrap();
        assert!(portable_report.corrupted_files.is_empty());
        assert!(quarantine_file_in_dirs(
            &dir,
            &portable_active,
            true,
            &ptr.to_string_lossy(),
            "storage_pointer"
        )
        .is_err());
        // Non-portable mode DOES flag and quarantine corrupted storage.json into default_dir/quarantine
        let normal_report =
            scan_config_health_in_dirs(&dir, &portable_active, false, None, &[], |_| true).unwrap();
        assert!(normal_report
            .corrupted_files
            .iter()
            .any(|f| f.kind == "storage_pointer"));
        let (_, ptr_bak, ptr_kind) = quarantine_file_in_dirs(
            &dir,
            &portable_active,
            false,
            &ptr.to_string_lossy(),
            "storage_pointer",
        )
        .unwrap();
        assert_eq!(ptr_kind, "storage_pointer");
        assert!(!ptr.exists());
        assert!(ptr_bak.starts_with(dir.join("quarantine")));

        // rename_no_replace MUST refuse to clobber an existing target file
        let f_src = dir.join("src.tmp");
        let f_dst = dir.join("dst.tmp");
        fs::write(&f_src, b"new").unwrap();
        fs::write(&f_dst, b"existing").unwrap();
        assert!(rename_no_replace(&f_src, &f_dst).is_err());
        assert_eq!(fs::read(&f_dst).unwrap(), b"existing");
        assert!(f_src.exists());

        // portable_app_is_broken flags empty commands and mismatched command vs exe_path
        let notepad = r"C:\Windows\System32\notepad.exe";
        let cmd_exe = r"C:\Windows\System32\cmd.exe";
        assert!(portable_app_is_broken(&CustomAppInfo {
            prog_id: "Latch.Custom.EmptyCmd".into(),
            display_name: "EmptyCmd".into(),
            exe_path: notepad.into(),
            command: "".into(),
            default_icon: "".into(),
            extensions: vec![".txt".into()],
        }));
        assert!(portable_app_is_broken(&CustomAppInfo {
            prog_id: "Latch.Custom.Mismatch".into(),
            display_name: "Mismatch".into(),
            exe_path: notepad.into(),
            command: format!("\"{cmd_exe}\" \"%1\""),
            default_icon: "".into(),
            extensions: vec![".txt".into()],
        }));
        assert!(!portable_app_is_broken(&CustomAppInfo {
            prog_id: "Latch.Custom.Ok".into(),
            display_name: "Ok".into(),
            exe_path: notepad.into(),
            command: format!("\"{notepad}\" \"%1\""),
            default_icon: "".into(),
            extensions: vec![".txt".into()],
        }));

        // write_json_create_new MUST create when absent and refuse to overwrite when present
        let settings_probe = dir.join("create-new-settings.json");
        assert!(write_json_create_new(&settings_probe, &AppSettings::default()).unwrap());
        fs::write(
            &settings_probe,
            b"{\"active_profile_id\":\"cloud-restored\"}",
        )
        .unwrap();
        assert!(!write_json_create_new(&settings_probe, &AppSettings::default()).unwrap());
        assert_eq!(
            fs::read_to_string(&settings_probe).unwrap(),
            "{\"active_profile_id\":\"cloud-restored\"}"
        );

        fs::remove_dir_all(&dir).unwrap();
    }
}
