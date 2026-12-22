use das_core::applier::{apply_association_with_options, notify_shell_assoc_changed, ApplyOutcome};
use das_core::assoc::{
    list_prog_id_candidates, query_current_default, resolve_prog_id_display_name,
    resolve_prog_id_executable, ProgIdCandidate, RegisteredAppIndex,
};
use das_core::batch::{apply_target_prog_id_batch, list_category_app_options, CategoryAppOption};
use das_core::catalog::{scan_associations as core_scan_associations, AssocCategory, AssocSummary};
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
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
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
const AUTO_RESTORE_WINDOW_SECS: u64 = 60;
const AUTO_RESTORE_MAX_HITS: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchdogCheckResult {
    pub has_active_profile: bool,
    pub profile_name: Option<String>,
    pub matched_count: usize,
    pub abnormal_count: usize,
    pub auto_restored_count: usize,
    pub recorded_only_count: usize,
    pub ucpd_blocked_count: usize,
    pub snoozed: bool,
}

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
    auto_restore_hits: Mutex<HashMap<String, Vec<Instant>>>,
    snoozed_until: Mutex<Option<Instant>>,
    tray_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    tray_snooze_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    explicit_quit: AtomicBool,
    watcher_state: AtomicU8,
    window_was_unfocused: AtomicBool,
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

    fn snooze_remaining_secs(&self) -> u64 {
        let mut guard = self.snoozed_until.lock().unwrap();
        if let Some(until) = *guard {
            let now = Instant::now();
            if until > now {
                return until.duration_since(now).as_secs();
            }
            *guard = None;
        }
        0
    }

    fn set_snooze_minutes(&self, minutes: u32) -> u64 {
        let mut guard = self.snoozed_until.lock().unwrap();
        if minutes == 0 {
            *guard = None;
            0
        } else {
            let dur = Duration::from_secs((minutes as u64).saturating_mul(60));
            *guard = Some(Instant::now() + dur);
            dur.as_secs()
        }
    }

    /// Circuit breaker: returns `true` if `target` is allowed to auto-restore right now,
    /// or `false` if it has already been auto-restored too many times in the last 60s.
    fn record_auto_restore_attempt(&self, target: &str) -> bool {
        let now = Instant::now();
        let mut guard = self.auto_restore_hits.lock().unwrap();
        let list = guard.entry(target.to_string()).or_default();
        list.retain(|t| now.duration_since(*t).as_secs() < AUTO_RESTORE_WINDOW_SECS);
        if list.len() >= AUTO_RESTORE_MAX_HITS {
            return false;
        }
        list.push(now);
        true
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

fn sync_tray_ui(app: &AppHandle, state: &Arc<AppState>, abnormal_hint: Option<usize>) {
    let settings = state.settings.lock().unwrap().clone();
    let snooze_secs = state.snooze_remaining_secs();

    if let Some(item) = state.tray_toggle_item.lock().unwrap().as_ref() {
        let label = if settings.watchdog_enabled {
            "暂停监控"
        } else {
            "恢复监控"
        };
        let _ = item.set_text(label);
    }

    if let Some(item) = state.tray_snooze_item.lock().unwrap().as_ref() {
        let label = if snooze_secs > 0 {
            let mins = (snooze_secs + 59) / 60;
            format!("取消临时暂停（剩余 {mins} 分钟）")
        } else {
            "暂停监控 15 分钟".to_string()
        };
        let _ = item.set_text(&label);
    }

    if let Some(tray) = app.tray_by_id("main-tray") {
        let tooltip = if settings.active_profile_id.is_none() {
            "Latch · 未守护".to_string()
        } else if snooze_secs > 0 {
            let mins = (snooze_secs + 59) / 60;
            format!("Latch · 临时暂停（剩余 {mins} 分钟）")
        } else if !settings.watchdog_enabled {
            "Latch · 已暂停".to_string()
        } else if let Some(n) = abnormal_hint.filter(|&n| n > 0) {
            format!("Latch · 检测到 {n} 项变更")
        } else {
            "Latch · 守护中".to_string()
        };
        let _ = tray.set_tooltip(Some(&tooltip));
    }
}

fn exe_hint_for_prog_id(prog_id: &str) -> Option<String> {
    resolve_prog_id_executable(prog_id).map(|p| {
        Path::new(&p)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&p)
            .to_string()
    })
}

/// Upserts `target -> prog_id` into the active profile (updates existing rule or adds a new one
/// so newly configured extensions are also guarded).
fn upsert_in_active_profile(state: &Arc<AppState>, target: &str, prog_id: &str, disp: &str) -> bool {
    let active_id = state.settings.lock().unwrap().active_profile_id.clone();
    let Some(id) = active_id else {
        return false;
    };
    let Ok(p_path) = state.profile_path(&id) else {
        return false;
    };
    let Ok(mut prof) = AssocProfile::load_from_file(&p_path) else {
        return false;
    };
    let norm = das_core::assoc::normalize_target(target);
    let hint = exe_hint_for_prog_id(prog_id);
    if let Some(rule) = prof.rules.get_mut(&norm) {
        rule.prog_id = prog_id.to_string();
        rule.display_name = disp.to_string();
        rule.executable_hint = hint;
    } else {
        prof.rules.insert(
            norm,
            AssociationRule {
                prog_id: prog_id.to_string(),
                display_name: disp.to_string(),
                executable_hint: hint,
                guard_mode: GuardMode::Notify,
                notes: None,
            },
        );
    }
    prof.save_to_file(&p_path).is_ok()
}

fn execute_profile_restore(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    only_drifted: bool,
    targets: Option<Vec<String>>,
) -> Result<BatchApplyReport, String> {
    let env = probe_system_env()?;
    let path = state.profile_path(id)?;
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
            "应用配置：成功 {} 项，已一致跳过 {} 项，系统保护 {} 项，缺失 {} 项",
            report.applied_count,
            report.skipped_matched_count,
            report.ucpd_protected_count,
            report.missing_target_count
        ),
    );
    state.notified_drifts.lock().unwrap().clear();
    let remaining_abnormal = diff_profile(&profile);
    sync_tray_ui(
        app,
        state,
        Some(remaining_abnormal.drifted_count + remaining_abnormal.unset_count),
    );
    let _ = app.emit("latch://state-changed", ());
    Ok(report)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WatchdogTrigger {
    /// Live HKCU FileExts / UrlAssociations change reported by `RegistryWatcher`.
    RegistryChange,
    /// One-time startup check shortly after app boot.
    BootCheck,
    /// Explicit manual check initiated by the user from UI or tray menu.
    Manual { notify_when_clean: bool },
}

fn emit_ui_state_changed_if_open(app: &AppHandle) {
    if app.get_webview_window("main").is_some() {
        let _ = app.emit("latch://state-changed", ());
    }
}

/// Coalesces simultaneous callbacks from the `FileExts` and `UrlAssociations` watchers so
/// only one watchdog pass runs at a time while never dropping a trailing registry change.
fn handle_registry_change(app: &AppHandle, state: &Arc<AppState>) {
    const IDLE: u8 = 0;
    const RUNNING: u8 = 1;
    const PENDING: u8 = 2;
    // Mark pending and claim an idle worker in one operation. A concurrent event
    // either prevents the worker from going idle or starts the next pass itself.
    if state.watcher_state.swap(PENDING, Ordering::AcqRel) != IDLE {
        return;
    }
    loop {
        state.watcher_state.swap(RUNNING, Ordering::AcqRel);
        run_watchdog_check(app, state, WatchdogTrigger::RegistryChange);
        if state.watcher_state.compare_exchange(
            RUNNING, IDLE, Ordering::AcqRel, Ordering::Acquire,
        ).is_ok() {
            break;
        }
    }
}

fn run_watchdog_check(
    app: &AppHandle,
    state: &Arc<AppState>,
    trigger: WatchdogTrigger,
) -> WatchdogCheckResult {
    let manual_trigger = matches!(trigger, WatchdogTrigger::Manual { .. });
    let notify_on_manual = matches!(
        trigger,
        WatchdogTrigger::Manual {
            notify_when_clean: true
        }
    );
    let is_registry_change = trigger == WatchdogTrigger::RegistryChange;

    let settings = state.settings.lock().unwrap().clone();
    let snooze_secs = state.snooze_remaining_secs();

    if !manual_trigger && (!settings.watchdog_enabled || snooze_secs > 0) {
        sync_tray_ui(app, state, None);
        // Preserve guard pause/snooze semantics (no diff/auto-restore/toast/audit),
        // while still notifying the open UI so system Settings changes appear immediately.
        if is_registry_change {
            emit_ui_state_changed_if_open(app);
        }
        return WatchdogCheckResult {
            has_active_profile: settings.active_profile_id.is_some(),
            profile_name: None,
            matched_count: 0,
            abnormal_count: 0,
            auto_restored_count: 0,
            recorded_only_count: 0,
            ucpd_blocked_count: 0,
            snoozed: snooze_secs > 0,
        };
    }
    let Some(active_id) = settings.active_profile_id else {
        if manual_trigger && notify_on_manual {
            send_system_toast(
                app,
                "尚未启用守护配置",
                "请先打开 Latch 保存一套默认应用配置，再开始防篡改检查",
            );
        }
        sync_tray_ui(app, state, Some(0));
        // Even with no active guard profile, push live system association changes to the open UI.
        if is_registry_change {
            emit_ui_state_changed_if_open(app);
        }
        return WatchdogCheckResult {
            has_active_profile: false,
            profile_name: None,
            matched_count: 0,
            abnormal_count: 0,
            auto_restored_count: 0,
            recorded_only_count: 0,
            ucpd_blocked_count: 0,
            snoozed: false,
        };
    };
    let Ok(path) = state.profile_path(&active_id) else {
        if is_registry_change {
            emit_ui_state_changed_if_open(app);
        }
        return WatchdogCheckResult {
            has_active_profile: false,
            profile_name: None,
            matched_count: 0,
            abnormal_count: 0,
            auto_restored_count: 0,
            recorded_only_count: 0,
            ucpd_blocked_count: 0,
            snoozed: false,
        };
    };
    let Ok(profile) = AssocProfile::load_from_file(&path) else {
        if is_registry_change {
            emit_ui_state_changed_if_open(app);
        }
        return WatchdogCheckResult {
            has_active_profile: false,
            profile_name: None,
            matched_count: 0,
            abnormal_count: 0,
            auto_restored_count: 0,
            recorded_only_count: 0,
            ucpd_blocked_count: 0,
            snoozed: false,
        };
    };

    let report = diff_profile(&profile);
    let mut newly_drifted: Vec<String> = Vec::new();
    let mut auto_restored: Vec<String> = Vec::new();
    let mut ucpd_blocked: Vec<String> = Vec::new();
    let mut recorded_only_count = 0usize;
    let mut any_auto_written = false;
    let mut any_audit_written = false;
    let mut remaining_abnormal = 0usize;

    let mut env_cache: Option<Option<SystemEnv>> = None;

    {
        let mut notified = state.notified_drifts.lock().unwrap();

        // Clear previously notified entries that have since been restored
        for item in &report.items {
            if item.status == DiffStatus::Matched {
                notified.retain(|(t, _)| t != &item.target);
            }
        }

        for item in &report.items {
            let is_abnormal = matches!(item.status, DiffStatus::Drifted | DiffStatus::Unset);
            if !is_abnormal {
                continue;
            }

            let actual_key = item
                .actual_prog_id
                .clone()
                .unwrap_or_else(|| "__unset__".to_string());
            let actual_label = if item.status == DiffStatus::Unset {
                "未设置（关联已清空）"
            } else {
                item.actual_display_name
                    .as_deref()
                    .unwrap_or(&actual_key)
            };
            let drift_key = (item.target.clone(), actual_key.clone());

            // RecordOnly: quietly log drift to audit log, never raise popup toast spam.
            if item.guard_mode == GuardMode::RecordOnly {
                remaining_abnormal += 1;
                recorded_only_count += 1;
                if notified.insert(drift_key) {
                    any_audit_written = true;
                    state.append_audit(
                        "drifted",
                        &item.target,
                        format!(
                            "（仅记录）期望 {}，当前为 {}",
                            item.expected_display_name, actual_label
                        ),
                    );
                }
                continue;
            }

            if item.guard_mode == GuardMode::AutoRestore {
                if !state.record_auto_restore_attempt(&item.target) {
                    remaining_abnormal += 1;
                    if manual_trigger || notified.insert(drift_key) {
                        newly_drifted.push(item.target.clone());
                        any_audit_written = true;
                        state.append_audit(
                            "drifted",
                            &item.target,
                            format!(
                                "检测到外部程序在短时间内多次抢占 {}，已暂缓自动恢复以防冲突（期望 {}，当前 {}）",
                                item.target, item.expected_display_name, actual_label
                            ),
                        );
                    }
                    continue;
                }

                let env_opt = env_cache.get_or_insert_with(|| probe_system_env().ok());
                if let Some(env) = env_opt.as_ref() {
                    match apply_association_with_options(
                        env,
                        &item.target,
                        &item.expected_prog_id,
                        false,
                        true,
                    ) {
                        Ok(ApplyOutcome::Applied {
                            verified_match: true,
                            ..
                        }) => {
                            any_auto_written = true;
                            any_audit_written = true;
                            auto_restored.push(item.target.clone());
                            notified.retain(|(t, _)| t != &item.target);
                            state.append_audit(
                                "auto_restored",
                                &item.target,
                                format!(
                                    "检测到变更为 {}，已自动恢复为 {}",
                                    actual_label, item.expected_display_name
                                ),
                            );
                            continue;
                        }
                        Ok(ApplyOutcome::UcpdProtected { .. })
                        | Ok(ApplyOutcome::UnsupportedHashVersion { .. }) => {
                            remaining_abnormal += 1;
                            if manual_trigger || notified.insert(drift_key) {
                                ucpd_blocked.push(item.target.clone());
                                any_audit_written = true;
                                state.append_audit(
                                    "drifted",
                                    &item.target,
                                    format!(
                                        "期望 {}，当前为 {}（受系统保护无法自动恢复，需在系统设置确认）",
                                        item.expected_display_name, actual_label
                                    ),
                                );
                            }
                            continue;
                        }
                        _ => {}
                    }
                }
            }

            remaining_abnormal += 1;
            if manual_trigger || notified.insert(drift_key) {
                newly_drifted.push(item.target.clone());
                any_audit_written = true;
                state.append_audit(
                    "drifted",
                    &item.target,
                    format!(
                        "期望 {}，当前为 {}",
                        item.expected_display_name, actual_label
                    ),
                );
            }
        }
    }

    if any_auto_written {
        notify_shell_assoc_changed();
    }

    sync_tray_ui(app, state, Some(remaining_abnormal));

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

    if !ucpd_blocked.is_empty() {
        send_system_toast(
            app,
            "受保护关联发生变更",
            &format!(
                "{} 受 Windows 系统保护无法自动恢复，请打开 Latch 跳转系统设置确认",
                ucpd_blocked.join("、")
            ),
        );
    }

    if !newly_drifted.is_empty() {
        send_system_toast(
            app,
            "检测到默认应用被修改",
            &format!(
                "配置「{}」中有 {} 项变更（{}），打开 Latch 可一键恢复",
                profile.name,
                newly_drifted.len(),
                newly_drifted.join("、")
            ),
        );
    } else if manual_trigger && notify_on_manual && auto_restored.is_empty() && ucpd_blocked.is_empty() {
        send_system_toast(
            app,
            "检查完成",
            &format!(
                "配置「{}」{} 项保持一致{}",
                profile.name,
                report.matched_count,
                if recorded_only_count > 0 {
                    format!("（另有 {recorded_only_count} 项仅记录规则存在差异）")
                } else {
                    String::new()
                }
            ),
        );
    }

    let should_emit = match trigger {
        WatchdogTrigger::BootCheck => {
            any_auto_written
                || any_audit_written
                || !newly_drifted.is_empty()
                || !ucpd_blocked.is_empty()
        }
        WatchdogTrigger::RegistryChange | WatchdogTrigger::Manual { .. } => true,
    };

    if should_emit {
        let _ = app.emit(
            "latch://state-changed",
            DriftNotificationPayload {
                profile_id: active_id,
                profile_name: profile.name.clone(),
                drifted_targets: newly_drifted,
                auto_restored_targets: auto_restored.clone(),
            },
        );
    }

    WatchdogCheckResult {
        has_active_profile: true,
        profile_name: Some(profile.name),
        matched_count: report.matched_count + auto_restored.len(),
        abnormal_count: remaining_abnormal,
        auto_restored_count: auto_restored.len(),
        recorded_only_count,
        ucpd_blocked_count: ucpd_blocked.len(),
        snoozed: snooze_secs > 0,
    }
}

#[tauri::command]
async fn get_system_env() -> Result<SystemEnv, String> {
    tauri::async_runtime::spawn_blocking(probe_system_env)
        .await
        .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn scan_associations(
    category: Option<String>,
    include_all_user: bool,
) -> Result<Vec<AssocSummary>, String> {
    let cat_filter = match category.as_deref() {
        Some("all") | None | Some("") => None,
        Some(c) => Some(
            AssocCategory::from_str_loose(c)
                .ok_or_else(|| format!("Unknown category: {c}"))?,
        ),
    };

    tauri::async_runtime::spawn_blocking(move || core_scan_associations(cat_filter, include_all_user))
        .await
        .map_err(|e| format!("task join failed: {e}"))
}

#[tauri::command]
async fn get_candidates(target: String) -> Result<Vec<ProgIdCandidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let idx = RegisteredAppIndex::build();
        list_prog_id_candidates(&target, Some(&idx))
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn get_category_candidates(targets: Vec<String>) -> Result<Vec<CategoryAppOption>, String> {
    tauri::async_runtime::spawn_blocking(move || list_category_app_options(&targets))
        .await
        .map_err(|e| format!("task join failed: {e}"))
}

#[tauri::command]
async fn apply_category_batch(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    label: String,
    mappings: BTreeMap<String, String>,
    also_update_active_profile: bool,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env = probe_system_env()?;
        let report =
            apply_target_prog_id_batch(&env, &label, &mappings, Some(&state.snapshots_dir()))?;

        if report.applied_count > 0 {
            state.append_audit(
                "manual_apply",
                &label,
                format!(
                    "批量设置：成功 {} 项，已一致 {} 项，系统保护 {} 项",
                    report.applied_count, report.skipped_matched_count, report.ucpd_protected_count
                ),
            );

            let mut notified = state.notified_drifts.lock().unwrap();
            for item in &report.items {
                if matches!(
                    item.outcome,
                    Ok(ApplyOutcome::Applied {
                        verified_match: true,
                        ..
                    })
                ) {
                    notified.retain(|(t, _)| t != &item.target);
                }
            }
            drop(notified);

            if also_update_active_profile {
                for item in &report.items {
                    if matches!(
                        item.outcome,
                        Ok(ApplyOutcome::Applied {
                            verified_match: true,
                            ..
                        })
                    ) {
                        let disp = resolve_prog_id_display_name(&item.expected_prog_id);
                        let _ = upsert_in_active_profile(
                            &state,
                            &item.target,
                            &item.expected_prog_id,
                            &disp,
                        );
                    }
                }
            }

            let _ = app.emit("latch://state-changed", ());
        }

        Ok(report)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn get_icons_batch(
    state: tauri::State<'_, Arc<AppState>>,
    specs: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut unique_specs: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        for spec in specs {
            if spec.trim().is_empty() {
                continue;
            }
            if seen.insert(spec.clone()) {
                unique_specs.push(spec);
            }
        }

        let mut result = HashMap::new();
        let mut missing = Vec::new();
        {
            let cache = state.icon_cache.lock().unwrap();
            for spec in unique_specs {
                if let Some(cached) = cache.get(&spec) {
                    if let Some(url) = cached {
                        result.insert(spec, url.clone());
                    }
                } else {
                    missing.push(spec);
                }
            }
        }

        if missing.is_empty() {
            return result;
        }

        let extracted: Vec<(String, Option<String>)> = if missing.len() <= 2 {
            missing
                .into_iter()
                .map(|spec| {
                    let url = extract_icon_data_url(&spec);
                    (spec, url)
                })
                .collect()
        } else {
            let worker_count = missing.len().min(4);
            let chunk_size = (missing.len() + worker_count - 1) / worker_count;
            let mut pairs = Vec::with_capacity(missing.len());
            std::thread::scope(|scope| {
                let mut handles = Vec::with_capacity(worker_count);
                for chunk in missing.chunks(chunk_size) {
                    handles.push(scope.spawn(move || {
                        chunk
                            .iter()
                            .map(|spec| (spec.clone(), extract_icon_data_url(spec)))
                            .collect::<Vec<_>>()
                    }));
                }
                for h in handles {
                    if let Ok(part) = h.join() {
                        pairs.extend(part);
                    }
                }
            });
            pairs
        };

        let mut cache = state.icon_cache.lock().unwrap();
        for (spec, url_opt) in extracted {
            if let Some(ref url) = url_opt {
                result.insert(spec.clone(), url.clone());
            }
            cache.insert(spec, url_opt);
        }
        result
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))
}

#[tauri::command]
async fn apply_single(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    target: String,
    prog_id: String,
    also_update_active_profile: bool,
) -> Result<SingleApplyResult, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env = probe_system_env()?;
        let norm = das_core::assoc::normalize_target(&target);
        let prev = query_current_default(&norm).ok().flatten();

        let outcome = apply_association_with_options(&env, &norm, &prog_id, true, true)?;
        let mut snapshot_path = None;
        let mut updated_active_profile = false;

        if matches!(outcome, ApplyOutcome::Applied { verified_match: true, .. }) {
            // Persist rollback snapshot only after the write actually succeeded (avoids stale snapshots on UCPD block).
            if prev
                .as_deref()
                .map(|p| !p.eq_ignore_ascii_case(&prog_id))
                .unwrap_or(true)
            {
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
                updated_active_profile = upsert_in_active_profile(&state, &norm, &prog_id, &disp);
            }
            let _ = app.emit("latch://state-changed", ());
        }

        Ok(SingleApplyResult {
            outcome,
            snapshot_path,
            updated_active_profile,
        })
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn list_profiles(state: tauri::State<'_, Arc<AppState>>) -> Vec<AssocProfile> {
    load_all_profiles(&state.profiles_dir())
}

#[tauri::command]
async fn capture_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    name: String,
    description: String,
    targets: Vec<String>,
    set_active: bool,
) -> Result<AssocProfile, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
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
            drop(settings);
            state.notified_drifts.lock().unwrap().clear();
            sync_tray_ui(&app, &state, Some(0));
        }
        let _ = app.emit("latch://state-changed", ());
        Ok(profile)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn merge_capture_into_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    targets: Vec<String>,
) -> Result<AssocProfile, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = state.profile_path(&profile_id)?;
        let mut profile = AssocProfile::load_from_file(&path)?;
        let target_list = if targets.is_empty() {
            AssocCategory::all_curated()
                .iter()
                .flat_map(|c| c.preset_targets().iter().copied())
                .map(|s| s.to_string())
                .collect()
        } else {
            targets
        };
        profile.merge_from_system(&target_list, GuardMode::Notify);
        profile.save_to_file(&path)?;
        state.notified_drifts.lock().unwrap().clear();
        let _ = app.emit("latch://state-changed", ());
        Ok(profile)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn update_profile_meta(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    name: String,
    description: String,
) -> Result<AssocProfile, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("配置名称不能为空".into());
    }
    let path = state.profile_path(&id)?;
    let mut profile = AssocProfile::load_from_file(&path)?;
    profile.name = trimmed.to_string();
    profile.description = description.trim().to_string();
    profile.save_to_file(&path)?;
    let _ = app.emit("latch://state-changed", ());
    Ok(profile)
}

#[tauri::command]
fn batch_update_guard_mode(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    guard_mode: GuardMode,
    targets: Option<Vec<String>>,
) -> Result<AssocProfile, String> {
    let path = state.profile_path(&profile_id)?;
    let mut profile = AssocProfile::load_from_file(&path)?;
    let filter: Option<HashSet<String>> = targets.map(|list| {
        list.into_iter()
            .map(|t| das_core::assoc::normalize_target(&t))
            .collect()
    });
    for (target, rule) in &mut profile.rules {
        if let Some(ref set) = filter {
            if !set.contains(target) {
                continue;
            }
        }
        rule.guard_mode = guard_mode;
    }
    profile.save_to_file(&path)?;
    let _ = app.emit("latch://state-changed", ());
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
fn delete_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    let path = state.profile_path(&id)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("delete profile failed: {e}"))?;
    }
    let mut settings = state.settings.lock().unwrap();
    if settings.active_profile_id.as_deref() == Some(&id) {
        settings.active_profile_id = None;
        state.persist_settings(&settings)?;
        drop(settings);
        sync_tray_ui(&app, &state, Some(0));
    }
    let _ = app.emit("latch://state-changed", ());
    Ok(())
}

#[tauri::command]
fn set_active_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: Option<String>,
) -> Result<AppSettings, String> {
    let mut settings = state.settings.lock().unwrap();
    settings.active_profile_id = id;
    state.persist_settings(&settings)?;
    let cloned = settings.clone();
    drop(settings);
    state.notified_drifts.lock().unwrap().clear();
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    Ok(cloned)
}

#[tauri::command]
async fn diff_profile_by_id(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<DiffReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = state.profile_path(&id)?;
        let profile = AssocProfile::load_from_file(&path)?;
        Ok(diff_profile(&profile))
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn apply_profile_by_id(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    only_drifted: bool,
    targets: Option<Vec<String>>,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        execute_profile_restore(&app, &state, &id, only_drifted, targets)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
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
async fn rollback_snapshot_file(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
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
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    set_autostart(settings.autostart_enabled)?;
    let mut guard = state.settings.lock().unwrap();
    *guard = settings.clone();
    state.persist_settings(&guard)?;
    let cloned = guard.clone();
    drop(guard);
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    Ok(cloned)
}

#[tauri::command]
fn snooze_watchdog(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    minutes: u32,
) -> u64 {
    let secs = state.set_snooze_minutes(minutes);
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    secs
}

#[tauri::command]
fn get_watchdog_snooze_remaining(state: tauri::State<'_, Arc<AppState>>) -> u64 {
    state.snooze_remaining_secs()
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
async fn trigger_watchdog_check_now(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<WatchdogCheckResult, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_watchdog_check(
            &app,
            &state,
            WatchdogTrigger::Manual {
                notify_when_clean: false,
            },
        )
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))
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
        auto_restore_hits: Mutex::new(HashMap::new()),
        snoozed_until: Mutex::new(None),
        tray_toggle_item: Mutex::new(None),
        tray_snooze_item: Mutex::new(None),
        explicit_quit: AtomicBool::new(false),
        watcher_state: AtomicU8::new(0),
        window_was_unfocused: AtomicBool::new(false),
        _watchers: Mutex::new(Vec::new()),
    });

    let state_for_setup = shared_state.clone();
    let state_for_win = shared_state.clone();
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
            get_category_candidates,
            apply_category_batch,
            get_icons_batch,
            apply_single,
            list_profiles,
            capture_profile,
            merge_capture_into_profile,
            update_profile_meta,
            batch_update_guard_mode,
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
            snooze_watchdog,
            get_watchdog_snooze_remaining,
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

            let initial_enabled = state_for_setup.settings.lock().unwrap().watchdog_enabled;
            let toggle_label = if initial_enabled { "暂停监控" } else { "恢复监控" };

            // Build system tray icon & menu
            let item_open = MenuItem::with_id(app, "open", "打开", true, None::<&str>)?;
            let item_check = MenuItem::with_id(app, "check_now", "立即检查", true, None::<&str>)?;
            let item_restore =
                MenuItem::with_id(app, "restore_all", "恢复全部", true, None::<&str>)?;
            let item_toggle =
                MenuItem::with_id(app, "toggle_guard", toggle_label, true, None::<&str>)?;
            let item_snooze =
                MenuItem::with_id(app, "snooze_15", "暂停监控 15 分钟", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let item_quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &item_open,
                    &item_check,
                    &item_restore,
                    &item_toggle,
                    &item_snooze,
                    &sep,
                    &item_quit,
                ],
            )?;

            *state_for_setup.tray_toggle_item.lock().unwrap() = Some(item_toggle);
            *state_for_setup.tray_snooze_item.lock().unwrap() = Some(item_snooze);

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
                        std::thread::spawn(move || {
                            run_watchdog_check(
                                &app_bg,
                                &st_bg,
                                WatchdogTrigger::Manual {
                                    notify_when_clean: true,
                                },
                            );
                        });
                    }
                    "restore_all" => {
                        let app_bg = app.clone();
                        let st_bg = state_menu.clone();
                        std::thread::spawn(move || {
                            let active_id = st_bg.settings.lock().unwrap().active_profile_id.clone();
                            let Some(id) = active_id else {
                                send_system_toast(
                                    &app_bg,
                                    "尚未启用守护配置",
                                    "请先打开 Latch 创建或启用一套默认应用配置",
                                );
                                return;
                            };
                            if let Ok(rep) = execute_profile_restore(&app_bg, &st_bg, &id, true, None) {
                                send_system_toast(
                                    &app_bg,
                                    "一键恢复已完成",
                                    &format!(
                                        "恢复 {} 项，系统保护 {} 项，已一致跳过 {} 项",
                                        rep.applied_count,
                                        rep.ucpd_protected_count,
                                        rep.skipped_matched_count
                                    ),
                                );
                            }
                        });
                    }
                    "toggle_guard" => {
                        let mut s = state_menu.settings.lock().unwrap();
                        s.watchdog_enabled = !s.watchdog_enabled;
                        let enabled = s.watchdog_enabled;
                        let _ = state_menu.persist_settings(&s);
                        drop(s);
                        if enabled {
                            state_menu.set_snooze_minutes(0);
                        }
                        sync_tray_ui(app, &state_menu, None);
                        send_system_toast(
                            app,
                            if enabled { "实时守护已开启" } else { "实时守护已暂停" },
                            if enabled {
                                "正在监听默认应用变更"
                            } else {
                                "已暂停后台篡改提醒"
                            },
                        );
                        let _ = app.emit("latch://state-changed", ());
                    }
                    "snooze_15" => {
                        let was_snoozed = state_menu.snooze_remaining_secs() > 0;
                        if was_snoozed {
                            state_menu.set_snooze_minutes(0);
                            sync_tray_ui(app, &state_menu, None);
                            send_system_toast(app, "已恢复实时守护", "临时暂停已取消");
                        } else {
                            state_menu.set_snooze_minutes(15);
                            sync_tray_ui(app, &state_menu, None);
                            send_system_toast(
                                app,
                                "已暂停守护 15 分钟",
                                "期间手动更改默认应用不会触发自动恢复或提醒",
                            );
                        }
                        let _ = app.emit("latch://state-changed", ());
                    }
                    "quit" => {
                        state_menu.explicit_quit.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            sync_tray_ui(app.handle(), &state_for_setup, None);

            // Start zero-polling RegNotifyChangeKeyValue watchers for FileExts & UrlAssociations
            let mut watchers = Vec::new();
            for subkey in [
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
                r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations",
            ] {
                let app_w = app.handle().clone();
                let st_w = state_for_setup.clone();
                if let Ok(w) =
                    RegistryWatcher::start_hkcu(subkey, Duration::from_millis(250), move || {
                        handle_registry_change(&app_w, &st_w);
                    })
                {
                    watchers.push(w);
                }
            }
            *state_for_setup._watchers.lock().unwrap() = watchers;

            // Run a single initial check shortly after launch so tampering that happened while
            // Latch was closed (or during Windows updates/reboots) is detected immediately.
            let app_boot = app.handle().clone();
            let st_boot = state_for_setup.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1500));
                run_watchdog_check(&app_boot, &st_boot, WatchdogTrigger::BootCheck);
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::Focused(false) => {
                        state_for_win
                            .window_was_unfocused
                            .store(true, Ordering::SeqCst);
                    }
                    WindowEvent::Focused(true) => {
                        if state_for_win
                            .window_was_unfocused
                            .swap(false, Ordering::SeqCst)
                        {
                            let _ = window.app_handle().emit("latch://window-focused", ());
                        }
                    }
                    WindowEvent::Destroyed => {
                        state_for_win
                            .window_was_unfocused
                            .store(false, Ordering::SeqCst);
                    }
                    // Allow window close to destroy the WebView2 instance cleanly; RunEvent::ExitRequested
                    // keeps the pure-Rust tray & watchdog alive when `close_to_tray` is enabled.
                    WindowEvent::CloseRequested { .. } => {}
                    _ => {}
                }
            }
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
