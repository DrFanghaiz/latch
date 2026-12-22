use das_core::applier::{apply_association_with_options, notify_shell_assoc_changed, ApplyOutcome};
use das_core::assoc::{
    list_prog_id_candidates, query_current_default, resolve_prog_id_display_name, ProgIdCandidate,
    RegisteredAppIndex,
};
use das_core::catalog::{
    build_summary, discover_user_configured_targets, scan_curated, AssocCategory, AssocSummary,
};
use das_core::custom_app::{
    list_custom_apps, register_custom_app, unregister_custom_app, CustomAppInfo, CustomAppRequest,
};
use das_core::env::{probe_system_env, SystemEnv};
use das_core::icon::extract_icon_data_url;
use das_core::profile::{
    apply_profile, default_data_dir, diff_profile, export_dism_xml, list_snapshots,
    rollback_snapshot, utc_now_compact, utc_now_iso, ApplyOptions, AssocProfile, AssociationRule,
    BatchApplyReport, DiffReport, DiffStatus, GuardMode, RestoreSnapshot, SnapshotEntry,
    SnapshotMeta, SNAPSHOT_SCHEMA_VERSION,
};
use das_core::reg::{query_string, to_wide_null, RegKey, HKEY_CURRENT_USER};
use das_core::watcher::RegistryWatcher;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use windows::core::PCWSTR;
use windows::Win32::System::Registry::RegDeleteValueW;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const RUN_KEY_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE_NAME: &str = "Latch";
const MAX_AUDIT_ENTRIES: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub active_profile_id: Option<String>,
    pub close_to_tray: bool,
    pub watchdog_enabled: bool,
    pub autostart_enabled: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            active_profile_id: None,
            close_to_tray: true,
            watchdog_enabled: true,
            autostart_enabled: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub id: String,
    pub timestamp: String,
    pub kind: String, // "drifted" | "auto_restored" | "manual_apply" | "batch_restore" | "rollback"
    pub target: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SingleApplyResult {
    pub outcome: ApplyOutcome,
    pub snapshot_path: Option<String>,
    pub updated_active_profile: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriftNotificationPayload {
    pub profile_id: String,
    pub profile_name: String,
    pub drifted_targets: Vec<String>,
    pub auto_restored_targets: Vec<String>,
}

struct AppState {
    data_dir: PathBuf,
    settings: Mutex<AppSettings>,
    icon_cache: Mutex<HashMap<String, Option<String>>>,
    notified_drifts: Mutex<HashSet<(String, String)>>,
    explicit_quit: AtomicBool,
    _watchers: Mutex<Vec<RegistryWatcher>>,
}

impl AppState {
    fn profiles_dir(&self) -> PathBuf {
        self.data_dir.join("profiles")
    }

    fn snapshots_dir(&self) -> PathBuf {
        self.data_dir.join("snapshots")
    }

    fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    fn audit_path(&self) -> PathBuf {
        self.data_dir.join("audit.json")
    }

    fn profile_path(&self, id: &str) -> Result<PathBuf, String> {
        let safe = sanitize_id(id);
        if safe.is_empty() {
            return Err("Invalid profile id".into());
        }
        Ok(self.profiles_dir().join(format!("{safe}.json")))
    }

    fn load_settings_from_disk(data_dir: &Path) -> AppSettings {
        let path = data_dir.join("settings.json");
        let mut settings = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
            .unwrap_or_default();
        settings.autostart_enabled = is_autostart_enabled();
        settings
    }

    fn persist_settings(&self, settings: &AppSettings) -> Result<(), String> {
        std::fs::create_dir_all(&self.data_dir)
            .map_err(|e| format!("create data dir failed: {e}"))?;
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        std::fs::write(self.settings_path(), json).map_err(|e| e.to_string())
    }

    fn append_audit(&self, kind: &str, target: &str, detail: impl Into<String>) {
        let mut list = self.read_audit();
        list.insert(
            0,
            AuditEvent {
                id: format!("ev-{}", utc_now_compact()),
                timestamp: utc_now_iso(),
                kind: kind.to_string(),
                target: target.to_string(),
                detail: detail.into(),
            },
        );
        list.truncate(MAX_AUDIT_ENTRIES);
        let _ = std::fs::create_dir_all(&self.data_dir);
        if let Ok(json) = serde_json::to_string_pretty(&list) {
            let _ = std::fs::write(self.audit_path(), json);
        }
    }

    fn read_audit(&self) -> Vec<AuditEvent> {
        std::fs::read_to_string(self.audit_path())
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<AuditEvent>>(&s).ok())
            .unwrap_or_default()
    }
}

fn sanitize_id(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

fn is_autostart_enabled() -> bool {
    query_string(HKEY_CURRENT_USER, RUN_KEY_PATH, RUN_VALUE_NAME)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

fn set_autostart(enabled: bool) -> Result<(), String> {
    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
        let cmd = format!("\"{}\" --minimized", exe.display());
        let key = RegKey::create_write(HKEY_CURRENT_USER, RUN_KEY_PATH)
            .map_err(|e| format!("open Run key failed: {e}"))?;
        key.set_string(RUN_VALUE_NAME, &cmd)
            .map_err(|e| format!("set Run value failed: {e}"))?;
    } else if let Ok(key) = RegKey::open_write(HKEY_CURRENT_USER, RUN_KEY_PATH) {
        let wide = to_wide_null(RUN_VALUE_NAME);
        unsafe {
            let _ = RegDeleteValueW(key.raw(), PCWSTR(wide.as_ptr()));
        }
    }
    Ok(())
}

fn load_all_profiles(dir: &Path) -> Vec<AssocProfile> {
    if !dir.exists() {
        return Vec::new();
    }
    let mut profiles = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(p) = AssocProfile::load_from_file(&path) {
                    profiles.push(p);
                }
            }
        }
    }
    profiles.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    profiles
}

fn show_or_recreate_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    if let Some(cfg) = app.config().app.windows.first() {
        if let Ok(win) = WebviewWindowBuilder::from_config(app, cfg).and_then(|b| b.build()) {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

fn send_system_toast(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

fn run_watchdog_check(app: &AppHandle, state: &Arc<AppState>, manual_trigger: bool) {
    let settings = state.settings.lock().unwrap().clone();
    if !manual_trigger && !settings.watchdog_enabled {
        return;
    }
    let Some(active_id) = settings.active_profile_id else {
        return;
    };
    let Ok(path) = state.profile_path(&active_id) else {
        return;
    };
    let Ok(profile) = AssocProfile::load_from_file(&path) else {
        return;
    };

    let report = diff_profile(&profile);
    let mut newly_drifted: Vec<String> = Vec::new();
    let mut auto_restored: Vec<String> = Vec::new();
    let mut any_auto_written = false;

    let env_opt = probe_system_env().ok();

    {
        let mut notified = state.notified_drifts.lock().unwrap();

        // Clear previously notified entries that have since been restored
        for item in &report.items {
            if item.status == DiffStatus::Matched {
                notified.retain(|(t, _)| t != &item.target);
            }
        }

        for item in &report.items {
            if item.status != DiffStatus::Drifted {
                continue;
            }
            if item.guard_mode == GuardMode::RecordOnly && !manual_trigger {
                continue;
            }

            let actual_key = item.actual_prog_id.clone().unwrap_or_default();
            let drift_key = (item.target.clone(), actual_key.clone());

            if item.guard_mode == GuardMode::AutoRestore {
                if let Some(env) = &env_opt {
                    if let Ok(ApplyOutcome::Applied {
                        verified_match: true,
                        ..
                    }) = apply_association_with_options(
                        env,
                        &item.target,
                        &item.expected_prog_id,
                        false,
                        true,
                    ) {
                        any_auto_written = true;
                        auto_restored.push(item.target.clone());
                        notified.retain(|(t, _)| t != &item.target);
                        state.append_audit(
                            "auto_restored",
                            &item.target,
                            format!(
                                "检测到变更为 {}，已自动恢复为 {}",
                                item.actual_display_name
                                    .as_deref()
                                    .unwrap_or(&actual_key),
                                item.expected_display_name
                            ),
                        );
                        continue;
                    }
                }
            }

            if manual_trigger || notified.insert(drift_key) {
                newly_drifted.push(item.target.clone());
                state.append_audit(
                    "drifted",
                    &item.target,
                    format!(
                        "期望 {}，当前被修改为 {}",
                        item.expected_display_name,
                        item.actual_display_name
                            .as_deref()
                            .unwrap_or(&actual_key)
                    ),
                );
            }
        }
    }

    if any_auto_written {
        notify_shell_assoc_changed();
    }

    if !auto_restored.is_empty() {
        send_system_toast(
            app,
            "已自动恢复默认打开方式",
            &format!(
                "已拦截并恢复 {} 项关联：{}",
                auto_restored.len(),
                auto_restored.join("、")
            ),
        );
    }

    if !newly_drifted.is_empty() {
        send_system_toast(
            app,
            "检测到默认应用被修改",
            &format!(
                "配置「{}」中有 {} 项偏离（{}），打开应用可一键恢复",
                profile.name,
                newly_drifted.len(),
                newly_drifted.join("、")
            ),
        );
    } else if manual_trigger && auto_restored.is_empty() {
        send_system_toast(
            app,
            "检查完成",
            &format!("配置「{}」全部 {} 项均保持正常", profile.name, report.matched_count),
        );
    }

    let _ = app.emit(
        "latch://state-changed",
        DriftNotificationPayload {
            profile_id: active_id,
            profile_name: profile.name,
            drifted_targets: newly_drifted,
            auto_restored_targets: auto_restored,
        },
    );
}

#[tauri::command]
fn get_system_env() -> Result<SystemEnv, String> {
    probe_system_env()
}

#[tauri::command]
fn scan_associations(category: Option<String>, include_all_user: bool) -> Result<Vec<AssocSummary>, String> {
    let cat_filter = match category.as_deref() {
        Some("all") | None | Some("") => None,
        Some(c) => Some(
            AssocCategory::from_str_loose(c)
                .ok_or_else(|| format!("Unknown category: {c}"))?,
        ),
    };

    if include_all_user {
        let mut curated_set: HashSet<String> = HashSet::new();
        let mut out = scan_curated(cat_filter);
        for s in &out {
            curated_set.insert(s.target.clone());
        }
        for target in discover_user_configured_targets() {
            if curated_set.contains(&target) {
                continue;
            }
            let sum = build_summary(&target);
            if cat_filter.map(|c| sum.category == c).unwrap_or(true) {
                out.push(sum);
            }
        }
        Ok(out)
    } else {
        Ok(scan_curated(cat_filter))
    }
}

#[tauri::command]
fn get_candidates(target: String) -> Result<Vec<ProgIdCandidate>, String> {
    let idx = RegisteredAppIndex::build();
    list_prog_id_candidates(&target, Some(&idx))
}

#[tauri::command]
fn get_icons_batch(
    state: tauri::State<'_, Arc<AppState>>,
    specs: Vec<String>,
) -> HashMap<String, String> {
    let mut cache = state.icon_cache.lock().unwrap();
    let mut result = HashMap::new();
    for spec in specs {
        if spec.trim().is_empty() {
            continue;
        }
        let val = cache
            .entry(spec.clone())
            .or_insert_with(|| extract_icon_data_url(&spec));
        if let Some(url) = val {
            result.insert(spec, url.clone());
        }
    }
    result
}

#[tauri::command]
fn apply_single(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    target: String,
    prog_id: String,
    also_update_active_profile: bool,
) -> Result<SingleApplyResult, String> {
    let env = probe_system_env()?;
    let norm = das_core::assoc::normalize_target(&target);
    let prev = query_current_default(&norm).ok().flatten();

    // Save lightweight single-item rollback snapshot before changing
    let mut snapshot_path = None;
    if prev.as_deref().map(|p| !p.eq_ignore_ascii_case(&prog_id)).unwrap_or(true) {
        let mut prev_states = BTreeMap::new();
        prev_states.insert(
            norm.clone(),
            SnapshotEntry {
                display_name: prev.as_deref().map(resolve_prog_id_display_name),
                prog_id: prev.clone(),
            },
        );
        let snap = RestoreSnapshot {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            id: format!("snapshot-{}", utc_now_compact()),
            created_at: utc_now_iso(),
            reason: format!("切换 {norm} 默认打开方式前的自动备份"),
            source_profile_name: "单项切换".into(),
            previous_states: prev_states,
        };
        if let Ok(p) = snap.save_to_dir(&state.snapshots_dir()) {
            snapshot_path = Some(p.to_string_lossy().to_string());
        }
    }

    let outcome = apply_association_with_options(&env, &norm, &prog_id, true, true)?;
    let mut updated_active_profile = false;

    if matches!(outcome, ApplyOutcome::Applied { verified_match: true, .. }) {
        let disp = resolve_prog_id_display_name(&prog_id);
        state.append_audit(
            "manual_apply",
            &norm,
            format!("手动将 {norm} 切换为 {disp} ({prog_id})"),
        );
        state
            .notified_drifts
            .lock()
            .unwrap()
            .retain(|(t, _)| t != &norm);

        if also_update_active_profile {
            let active_id = state.settings.lock().unwrap().active_profile_id.clone();
            if let Some(id) = active_id {
                if let Ok(p_path) = state.profile_path(&id) {
                    if let Ok(mut prof) = AssocProfile::load_from_file(&p_path) {
                        if let Some(rule) = prof.rules.get_mut(&norm) {
                            rule.prog_id = prog_id.clone();
                            rule.display_name = disp;
                            if prof.save_to_file(&p_path).is_ok() {
                                updated_active_profile = true;
                            }
                        }
                    }
                }
            }
        }
        let _ = app.emit("latch://state-changed", ());
    }

    Ok(SingleApplyResult {
        outcome,
        snapshot_path,
        updated_active_profile,
    })
}

#[tauri::command]
fn list_profiles(state: tauri::State<'_, Arc<AppState>>) -> Vec<AssocProfile> {
    load_all_profiles(&state.profiles_dir())
}

#[tauri::command]
fn capture_profile(
    state: tauri::State<'_, Arc<AppState>>,
    name: String,
    description: String,
    targets: Vec<String>,
    set_active: bool,
) -> Result<AssocProfile, String> {
    let target_list = if targets.is_empty() {
        AssocCategory::all_curated()
            .iter()
            .flat_map(|c| c.preset_targets().iter().copied())
            .map(|s| s.to_string())
            .collect()
    } else {
        targets
    };
    let mut profile = AssocProfile::capture_from_system(name, &target_list, GuardMode::Notify);
    profile.description = description;
    let path = state.profile_path(&profile.id)?;
    profile.save_to_file(&path)?;

    if set_active {
        let mut settings = state.settings.lock().unwrap();
        settings.active_profile_id = Some(profile.id.clone());
        state.persist_settings(&settings)?;
    }
    Ok(profile)
}

#[tauri::command]
fn save_profile(
    state: tauri::State<'_, Arc<AppState>>,
    mut profile: AssocProfile,
) -> Result<AssocProfile, String> {
    let path = state.profile_path(&profile.id)?;
    profile.save_to_file(&path)?;
    Ok(profile)
}

#[tauri::command]
fn upsert_rule_in_profile(
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    target: String,
    rule: AssociationRule,
) -> Result<AssocProfile, String> {
    let path = state.profile_path(&profile_id)?;
    let mut profile = AssocProfile::load_from_file(&path)?;
    profile
        .rules
        .insert(das_core::assoc::normalize_target(&target), rule);
    profile.save_to_file(&path)?;
    Ok(profile)
}

#[tauri::command]
fn remove_rule_from_profile(
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    target: String,
) -> Result<AssocProfile, String> {
    let path = state.profile_path(&profile_id)?;
    let mut profile = AssocProfile::load_from_file(&path)?;
    profile
        .rules
        .remove(&das_core::assoc::normalize_target(&target));
    profile.save_to_file(&path)?;
    Ok(profile)
}

#[tauri::command]
fn delete_profile(state: tauri::State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    let path = state.profile_path(&id)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("delete profile failed: {e}"))?;
    }
    let mut settings = state.settings.lock().unwrap();
    if settings.active_profile_id.as_deref() == Some(&id) {
        settings.active_profile_id = None;
        state.persist_settings(&settings)?;
    }
    Ok(())
}

#[tauri::command]
fn set_active_profile(
    state: tauri::State<'_, Arc<AppState>>,
    id: Option<String>,
) -> Result<AppSettings, String> {
    let mut settings = state.settings.lock().unwrap();
    settings.active_profile_id = id;
    state.persist_settings(&settings)?;
    state.notified_drifts.lock().unwrap().clear();
    Ok(settings.clone())
}

#[tauri::command]
fn diff_profile_by_id(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<DiffReport, String> {
    let path = state.profile_path(&id)?;
    let profile = AssocProfile::load_from_file(&path)?;
    Ok(diff_profile(&profile))
}

#[tauri::command]
fn apply_profile_by_id(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    only_drifted: bool,
    targets: Option<Vec<String>>,
) -> Result<BatchApplyReport, String> {
    let env = probe_system_env()?;
    let path = state.profile_path(&id)?;
    let profile = AssocProfile::load_from_file(&path)?;
    let report = apply_profile(
        &env,
        &profile,
        &ApplyOptions {
            only_drifted,
            dry_run: false,
            target_filter: targets,
            snapshot_dir: Some(state.snapshots_dir()),
        },
    )?;

    state.append_audit(
        "batch_restore",
        &profile.name,
        format!(
            "一键应用配置：成功 {} 项，已一致跳过 {} 项，UCPD 保护 {} 项，缺失 {} 项",
            report.applied_count,
            report.skipped_matched_count,
            report.ucpd_protected_count,
            report.missing_target_count
        ),
    );
    state.notified_drifts.lock().unwrap().clear();
    let _ = app.emit("latch://state-changed", ());
    Ok(report)
}

#[tauri::command]
fn import_profile_file(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<AssocProfile, String> {
    let mut profile = AssocProfile::load_from_file(Path::new(&path))?;
    // Ensure unique id inside profiles directory
    if state.profile_path(&profile.id).map(|p| p.exists()).unwrap_or(false) {
        profile.id = format!("profile-{}", utc_now_compact());
    }
    let dest = state.profile_path(&profile.id)?;
    profile.save_to_file(&dest)?;
    Ok(profile)
}

#[tauri::command]
fn export_profile_file(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    dest_path: String,
) -> Result<(), String> {
    let src = state.profile_path(&id)?;
    let mut profile = AssocProfile::load_from_file(&src)?;
    profile.save_to_file(Path::new(&dest_path))
}

#[tauri::command]
fn export_dism_xml_file(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    dest_path: String,
) -> Result<(), String> {
    let src = state.profile_path(&id)?;
    let profile = AssocProfile::load_from_file(&src)?;
    let xml = export_dism_xml(&profile);
    std::fs::write(&dest_path, xml).map_err(|e| format!("write XML failed: {e}"))
}

#[tauri::command]
fn list_all_snapshots(state: tauri::State<'_, Arc<AppState>>) -> Result<Vec<SnapshotMeta>, String> {
    list_snapshots(&state.snapshots_dir())
}

#[tauri::command]
fn rollback_snapshot_file(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<BatchApplyReport, String> {
    let env = probe_system_env()?;
    let report = rollback_snapshot(&env, Path::new(&path))?;
    state.append_audit(
        "rollback",
        &report.profile_name,
        format!(
            "快照回滚完成：恢复 {} 项，UCPD 保护 {} 项",
            report.applied_count, report.ucpd_protected_count
        ),
    );
    let _ = app.emit("latch://state-changed", ());
    Ok(report)
}

#[tauri::command]
fn list_custom_portable_apps() -> Vec<CustomAppInfo> {
    list_custom_apps()
}

#[tauri::command]
fn register_custom_portable_app(req: CustomAppRequest) -> Result<CustomAppInfo, String> {
    register_custom_app(&req)
}

#[tauri::command]
fn unregister_custom_portable_app(prog_id: String, extensions: Vec<String>) -> Result<(), String> {
    unregister_custom_app(&prog_id, &extensions)
}

#[tauri::command]
fn open_settings_deeplink(uri: String) -> Result<(), String> {
    if !uri.starts_with("ms-settings:") {
        return Err("Only ms-settings: URIs are permitted".into());
    }
    let verb = to_wide_null("open");
    let target = to_wide_null(&uri);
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
        return Err(format!("ShellExecuteW failed with code {}", rc.0 as isize));
    }
    Ok(())
}

#[tauri::command]
fn get_app_settings(state: tauri::State<'_, Arc<AppState>>) -> AppSettings {
    let mut s = state.settings.lock().unwrap().clone();
    s.autostart_enabled = is_autostart_enabled();
    s
}

#[tauri::command]
fn update_app_settings(
    state: tauri::State<'_, Arc<AppState>>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    set_autostart(settings.autostart_enabled)?;
    let mut guard = state.settings.lock().unwrap();
    *guard = settings.clone();
    state.persist_settings(&guard)?;
    Ok(guard.clone())
}

#[tauri::command]
fn get_audit_log(state: tauri::State<'_, Arc<AppState>>) -> Vec<AuditEvent> {
    state.read_audit()
}

#[tauri::command]
fn clear_audit_log(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    let p = state.audit_path();
    if p.exists() {
        std::fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn trigger_watchdog_check_now(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    run_watchdog_check(&app, &state, true);
    Ok(())
}

pub fn run() {
    let start_minimized = std::env::args().any(|a| a == "--minimized");
    let data_dir = default_data_dir();
    let initial_settings = AppState::load_settings_from_disk(&data_dir);

    let shared_state = Arc::new(AppState {
        data_dir,
        settings: Mutex::new(initial_settings),
        icon_cache: Mutex::new(HashMap::new()),
        notified_drifts: Mutex::new(HashSet::new()),
        explicit_quit: AtomicBool::new(false),
        _watchers: Mutex::new(Vec::new()),
    });

    let state_for_setup = shared_state.clone();
    let state_for_run = shared_state.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let minimized = args.iter().any(|a| a == "--minimized");
            if !minimized {
                show_or_recreate_main_window(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(shared_state)
        .invoke_handler(tauri::generate_handler![
            get_system_env,
            scan_associations,
            get_candidates,
            get_icons_batch,
            apply_single,
            list_profiles,
            capture_profile,
            save_profile,
            upsert_rule_in_profile,
            remove_rule_from_profile,
            delete_profile,
            set_active_profile,
            diff_profile_by_id,
            apply_profile_by_id,
            import_profile_file,
            export_profile_file,
            export_dism_xml_file,
            list_all_snapshots,
            rollback_snapshot_file,
            list_custom_portable_apps,
            register_custom_portable_app,
            unregister_custom_portable_app,
            open_settings_deeplink,
            get_app_settings,
            update_app_settings,
            get_audit_log,
            clear_audit_log,
            trigger_watchdog_check_now,
        ])
        .setup(move |app| {
            // If launched via `--minimized` (e.g. Windows autostart), close initial WebView to stay ultra-lightweight in tray.
            if start_minimized {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.close();
                }
            }

            // Build system tray icon & menu
            let item_open = MenuItem::with_id(app, "open", "打开", true, None::<&str>)?;
            let item_check = MenuItem::with_id(app, "check_now", "立即检查", true, None::<&str>)?;
            let item_restore =
                MenuItem::with_id(app, "restore_all", "恢复全部", true, None::<&str>)?;
            let item_toggle =
                MenuItem::with_id(app, "toggle_guard", "开启 / 暂停监控", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let item_quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &item_open,
                    &item_check,
                    &item_restore,
                    &item_toggle,
                    &sep,
                    &item_quit,
                ],
            )?;

            let tray_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
            let state_menu = state_for_setup.clone();

            TrayIconBuilder::with_id("main-tray")
                .icon(tray_icon)
                .tooltip("Latch")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_or_recreate_main_window(tray.app_handle());
                    }
                })
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "open" => show_or_recreate_main_window(app),
                    "check_now" => {
                        let app_bg = app.clone();
                        let st_bg = state_menu.clone();
                        std::thread::spawn(move || run_watchdog_check(&app_bg, &st_bg, true));
                    }
                    "restore_all" => {
                        let app_bg = app.clone();
                        let st_bg = state_menu.clone();
                        std::thread::spawn(move || {
                            let active_id = st_bg.settings.lock().unwrap().active_profile_id.clone();
                            let Some(id) = active_id else {
                                send_system_toast(&app_bg, "尚未激活配置档案", "请先打开主界面创建或激活一套默认应用配置");
                                return;
                            };
                            if let (Ok(env), Ok(path)) = (probe_system_env(), st_bg.profile_path(&id)) {
                                if let Ok(profile) = AssocProfile::load_from_file(&path) {
                                    if let Ok(rep) = apply_profile(
                                        &env,
                                        &profile,
                                        &ApplyOptions {
                                            only_drifted: true,
                                            dry_run: false,
                                            target_filter: None,
                                            snapshot_dir: Some(st_bg.snapshots_dir()),
                                        },
                                    ) {
                                        send_system_toast(
                                            &app_bg,
                                            "一键恢复已完成",
                                            &format!(
                                                "成功恢复 {} 项，UCPD 锁定 {} 项，已一致跳过 {} 项",
                                                rep.applied_count,
                                                rep.ucpd_protected_count,
                                                rep.skipped_matched_count
                                            ),
                                        );
                                        let _ = app_bg.emit("latch://state-changed", ());
                                    }
                                }
                            }
                        });
                    }
                    "toggle_guard" => {
                        let mut s = state_menu.settings.lock().unwrap();
                        s.watchdog_enabled = !s.watchdog_enabled;
                        let enabled = s.watchdog_enabled;
                        let _ = state_menu.persist_settings(&s);
                        drop(s);
                        send_system_toast(
                            app,
                            if enabled { "实时守护已开启" } else { "实时守护已暂停" },
                            if enabled {
                                "正在零轮询监听文件关联变更"
                            } else {
                                "已暂停后台篡改提醒"
                            },
                        );
                        let _ = app.emit("latch://state-changed", ());
                    }
                    "quit" => {
                        state_menu.explicit_quit.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            // Start zero-polling RegNotifyChangeKeyValue watchers for FileExts & UrlAssociations
            let mut watchers = Vec::new();
            for subkey in [
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
                r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations",
            ] {
                let app_w = app.handle().clone();
                let st_w = state_for_setup.clone();
                if let Ok(w) = RegistryWatcher::start_hkcu(subkey, Duration::from_millis(900), move || {
                    run_watchdog_check(&app_w, &st_w, false);
                }) {
                    watchers.push(w);
                }
            }
            *state_for_setup._watchers.lock().unwrap() = watchers;

            Ok(())
        })
        .on_window_event(|_window, event| {
            // Allow window close to destroy the WebView2 instance cleanly; RunEvent::ExitRequested
            // keeps the pure-Rust tray & watchdog alive when `close_to_tray` is enabled.
            let _ = matches!(event, WindowEvent::CloseRequested { .. });
        })
        .build(tauri::generate_context!())
        .expect("error while building Latch Tauri application");

    app.run(move |_app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let explicit = state_for_run.explicit_quit.load(Ordering::SeqCst);
            let close_to_tray = state_for_run.settings.lock().unwrap().close_to_tray;
            if !explicit && close_to_tray {
                api.prevent_exit();
            }
        }
    });
}
