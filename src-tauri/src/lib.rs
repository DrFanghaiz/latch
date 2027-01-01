mod guard_actions;
mod health;
mod history;
mod icons;
mod main_window;
mod memory;
mod native_alert;
mod pauses;
mod pending;
mod snap;
mod storage;
mod updater;
mod workspace;

use das_core::applier::{apply_association_with_options, ApplyOutcome};
use das_core::assoc::{
    list_prog_id_candidates, query_current_default, resolve_prog_id_display_name,
    resolve_prog_id_executable, ProgIdCandidate, ProgIdMetaCache, RegisteredAppIndex,
};
use das_core::batch::{apply_target_prog_id_batch, list_category_app_options, CategoryAppOption};
use das_core::catalog::{
    build_summary, scan_associations as core_scan_associations, AssocCategory, AssocSummary,
};
use das_core::cleanup::{
    clean_stale_open_with, try_scan_stale_open_with, CleanupReport, StaleOpenWithItem,
};
use das_core::custom_app::{
    list_custom_apps, register_custom_app, unregister_custom_app, CustomAppInfo, CustomAppRequest,
};
use das_core::env::{probe_system_env, SystemEnv};
use das_core::profile::{
    apply_profile, default_data_dir, diff_profile, export_dism_xml, utc_now_compact, utc_now_iso,
    write_json_atomic, ApplyOptions, AssocProfile, AssociationRule, BatchApplyReport, DiffStatus,
    GuardMode, RestoreSnapshot, SnapshotEntry, SNAPSHOT_SCHEMA_VERSION,
};
use das_core::reg::{query_string, to_wide_null, RegKey, HKEY_CURRENT_USER};
use das_core::watcher::RegistryWatcher;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{Effect, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HWND};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE,
    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DWM_WINDOW_CORNER_PREFERENCE,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Registry::RegDeleteValueW;
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const RUN_KEY_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE_NAME: &str = "Latch";
const MAX_AUDIT_ENTRIES: usize = 200;
const AUTO_RESTORE_WINDOW_SECS: u64 = 60;
const AUTO_RESTORE_MAX_HITS: usize = 3;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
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

fn default_true() -> bool {
    true
}

fn default_retention_mode() -> String {
    "unlimited".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub active_profile_id: Option<String>,
    pub close_to_tray: bool,
    pub watchdog_enabled: bool,
    pub autostart_enabled: bool,
    #[serde(default = "default_true")]
    pub popup_alert_enabled: bool,
    #[serde(default)]
    pub auto_check_updates: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped_update_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_update_check_at: Option<String>,
    #[serde(default = "default_retention_mode")]
    pub snapshot_retention_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alert_dark: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alert_english: Option<bool>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            active_profile_id: None,
            close_to_tray: true,
            watchdog_enabled: true,
            autostart_enabled: false,
            popup_alert_enabled: true,
            auto_check_updates: false,
            skipped_update_version: None,
            last_update_check_at: None,
            snapshot_retention_mode: default_retention_mode(),
            alert_dark: None,
            alert_english: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageInfo {
    pub mode: String, // "default" | "custom" | "portable"
    pub active_dir: String,
    pub default_dir: String,
    pub portable_dir: String,
    pub custom_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct StoragePointer {
    custom_data_dir: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlertDriftItem {
    pub target: String,
    pub expected_prog_id: String,
    pub expected_display_name: String,
    pub actual_prog_id: Option<String>,
    pub actual_display_name: Option<String>,
    #[serde(default)]
    pub actual_executable_missing: bool,
    pub likely_ucpd_protected: bool,
    pub deeplink_uri: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingAlertPayload {
    pub profile_id: String,
    pub profile_name: String,
    pub is_preview: bool,
    pub items: Vec<AlertDriftItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub id: String,
    pub timestamp: String,
    pub kind: String, // "drifted" | "auto_restored" | "manual_apply" | "batch_restore" | "rollback"
    pub target: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_prog_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_prog_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_executable: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_clue: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    observation: Option<DriftObservation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DriftObservation {
    detected_via: String,
    same_name_process: bool,
    file_modified_within_30m: bool,
}

#[derive(Debug, Default, Clone)]
struct AuditEventMeta {
    profile_id: Option<String>,
    expected_prog_id: Option<String>,
    expected_app: Option<String>,
    actual_app: Option<String>,
    actual_prog_id: Option<String>,
    actual_executable: Option<String>,
    source_clue: Option<String>,
    observation: Option<DriftObservation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SingleApplyResult {
    pub outcome: ApplyOutcome,
    pub snapshot_path: Option<String>,
    pub updated_active_profile: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_sync_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriftNotificationPayload {
    pub profile_id: String,
    pub profile_name: String,
    pub drifted_targets: Vec<String>,
    pub auto_restored_targets: Vec<String>,
}

#[derive(Default)]
struct GlobalSnoozeState {
    generation: u64,
    until: Option<Instant>,
    pending_expiry_gen: Option<u64>,
}

#[derive(Default)]
struct AppState {
    default_data_dir: PathBuf,
    portable_data_dir: PathBuf,
    data_dir: RwLock<PathBuf>,
    storage_mode: RwLock<String>,
    settings: Mutex<AppSettings>,
    profile_writes: Mutex<()>,
    pending_alert: Mutex<Option<PendingAlertPayload>>,
    pending_restore: Mutex<pending::PendingRestore>,
    workspace: Mutex<workspace::Cache>,
    icons: icons::IconRegistry,
    suspend: memory::SuspendController,
    trusted_update: Mutex<Option<updater::TrustedUpdatePlan>>,
    update_task: Mutex<Option<updater::ActiveUpdateTask>>,
    update_check_in_progress: AtomicBool,
    last_auto_check_epoch: AtomicU64,
    notified_drifts: Mutex<HashSet<(String, String)>>,
    auto_restore_hits: Mutex<HashMap<String, guard_actions::AttemptWindow>>,
    guard_actions: Mutex<BTreeMap<String, guard_actions::Notice>>,
    snoozed_until: Mutex<GlobalSnoozeState>,
    pauses: Mutex<HashMap<String, pauses::Pause>>,
    menu_snooze_minutes: AtomicU64,
    explicit_quit: AtomicBool,
    watcher_state: AtomicU8,
    window_was_unfocused: AtomicBool,
    _watchers: Mutex<Vec<RegistryWatcher>>,
}

impl AppState {
    fn current_data_dir(&self) -> PathBuf {
        self.data_dir.read().unwrap().clone()
    }

    fn profiles_dir(&self) -> PathBuf {
        self.current_data_dir().join("profiles")
    }

    fn snapshots_dir(&self) -> PathBuf {
        self.current_data_dir().join("snapshots")
    }

    fn audit_path(&self) -> PathBuf {
        self.current_data_dir().join("audit.json")
    }

    fn storage_info(&self) -> StorageInfo {
        let mode = self.storage_mode.read().unwrap().clone();
        let active = self.current_data_dir();
        StorageInfo {
            custom_dir: if mode == "custom" {
                Some(active.to_string_lossy().to_string())
            } else {
                None
            },
            mode,
            active_dir: active.to_string_lossy().to_string(),
            default_dir: self.default_data_dir.to_string_lossy().to_string(),
            portable_dir: self.portable_data_dir.to_string_lossy().to_string(),
        }
    }

    fn profile_path(&self, id: &str) -> Result<PathBuf, String> {
        let safe = sanitize_id(id);
        if safe.is_empty() {
            return Err("Invalid profile id".into());
        }
        Ok(self.profiles_dir().join(format!("{safe}.json")))
    }

    fn load_profile(&self, id: &str) -> Result<(PathBuf, AssocProfile), String> {
        let path = self.profile_path(id)?;
        let profile = AssocProfile::load_from_file(&path)?;
        if profile.id != id {
            return Err("配置文件与所选配置不符".into());
        }
        Ok((path, profile))
    }

    fn persist_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let dir = self.current_data_dir();
        if dir == self.default_data_dir {
            storage::read_optional::<StoragePointer>(&storage_pointer_path(&dir))?;
        }
        let path = dir.join("settings.json");
        // Preserve a damaged settings file for recovery instead of replacing it with defaults.
        storage::read_optional::<AppSettings>(&path)?;
        write_json_atomic(&path, settings)
    }

    fn activate_profile(&self, id: Option<String>) -> Result<AppSettings, String> {
        let _write = self.profile_writes.lock().unwrap();
        if let Some(pid) = &id {
            self.load_profile(pid)?;
        }
        let mut settings = self.settings.lock().unwrap();
        let next = AppSettings {
            active_profile_id: id,
            ..settings.clone()
        };
        self.persist_settings(&next)?;
        if settings.active_profile_id != next.active_profile_id {
            self.pauses.lock().unwrap().clear();
        }
        *settings = next.clone();
        Ok(next)
    }

    fn delete_profile_file(&self, id: &str) -> Result<(), String> {
        let _write = self.profile_writes.lock().unwrap();
        let path = self.profile_path(id)?;
        if let Some(profile) = storage::read_optional::<AssocProfile>(&path)? {
            if profile.id != id {
                return Err("配置文件与所选配置不符，未删除".into());
            }
        }
        let mut settings = self.settings.lock().unwrap();
        let active = settings.active_profile_id.as_deref() == Some(id);
        let next = AppSettings {
            active_profile_id: None,
            ..settings.clone()
        };
        if active {
            self.persist_settings(&next)?;
        }
        if let Err(e) = std::fs::remove_file(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                if active {
                    if let Err(rollback) = self.persist_settings(&settings) {
                        *settings = next;
                        return Err(format!(
                            "无法删除配置文件：{e}，未能重新启用配置：{rollback}"
                        ));
                    }
                }
                return Err(format!("无法删除配置文件：{e}"));
            }
        }
        if active {
            self.pauses.lock().unwrap().clear();
            *settings = next;
        }
        Ok(())
    }

    fn append_audit(&self, app: &AppHandle, kind: &str, target: &str, detail: impl Into<String>) {
        let event = AuditEvent::new(kind, target, detail, AuditEventMeta::default());
        if let Err(e) = storage::append_audit(&self.audit_path(), vec![event]) {
            send_system_toast(app, "无法保存历史记录", &e);
        }
    }

    fn snooze_remaining_secs(&self) -> u64 {
        let mut guard = self.snoozed_until.lock().unwrap();
        if let Some(until) = guard.until {
            let now = Instant::now();
            if until > now {
                return until.duration_since(now).as_secs_f64().ceil() as u64;
            }
            // Clear `until` only; preserve `pending_expiry_gen` so a concurrent tray hover
            // right at the deadline cannot suppress the timer's scheduled resume re-check.
            guard.until = None;
        }
        0
    }

    fn set_snooze_with_meta(&self, minutes: u32) -> (u64, u64, Option<Instant>, bool) {
        let mut guard = self.snoozed_until.lock().unwrap();
        let now = Instant::now();
        let was_snoozed =
            guard.until.is_some_and(|u| u > now) || guard.pending_expiry_gen.is_some();
        if minutes == 0 {
            guard.until = None;
            guard.pending_expiry_gen = None;
            if was_snoozed {
                guard.generation = guard.generation.wrapping_add(1);
            }
            (0, guard.generation, None, was_snoozed)
        } else {
            guard.generation = guard.generation.wrapping_add(1);
            let gen = guard.generation;
            let dur = Duration::from_secs((minutes as u64).saturating_mul(60));
            let until = now + dur;
            guard.until = Some(until);
            guard.pending_expiry_gen = Some(gen);
            (dur.as_secs(), gen, Some(until), was_snoozed)
        }
    }

    /// Always clears any snooze state and advances generation — used when background
    /// protection transitions `false -> true` so any stale queued timer check is superseded.
    fn force_end_snooze_generation(&self) -> u64 {
        let mut guard = self.snoozed_until.lock().unwrap();
        guard.generation = guard.generation.wrapping_add(1);
        guard.until = None;
        guard.pending_expiry_gen = None;
        guard.generation
    }

    #[cfg(test)]
    fn set_snooze_minutes(&self, minutes: u32) -> u64 {
        self.set_snooze_with_meta(minutes).0
    }

    fn toggle_snooze_15_with_meta(&self) -> (u64, u64, Option<Instant>, bool) {
        let mut guard = self.snoozed_until.lock().unwrap();
        let now = Instant::now();
        let currently_active = guard.until.is_some_and(|u| u > now);
        let had_pending = guard.pending_expiry_gen.is_some();
        guard.generation = guard.generation.wrapping_add(1);
        let gen = guard.generation;
        if currently_active {
            guard.until = None;
            guard.pending_expiry_gen = None;
            (0, gen, None, true)
        } else {
            let dur = Duration::from_secs(15 * 60);
            let until = now + dur;
            guard.until = Some(until);
            guard.pending_expiry_gen = Some(gen);
            (dur.as_secs(), gen, Some(until), had_pending)
        }
    }

    fn consume_snooze_expiry(&self, gen: u64) -> bool {
        let mut guard = self.snoozed_until.lock().unwrap();
        if guard.generation == gen && guard.pending_expiry_gen == Some(gen) {
            guard.until = None;
            guard.pending_expiry_gen = None;
            true
        } else {
            false
        }
    }

    fn is_snooze_generation_current(&self, gen: u64) -> bool {
        self.snoozed_until.lock().unwrap().generation == gen
    }
}

fn sanitize_id(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

fn normalize_exe_path_for_compare(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = resolved.to_string_lossy();
    text.strip_prefix(r"\\?\")
        .unwrap_or(&text)
        .to_ascii_lowercase()
}

fn autostart_matches_exe(reg_value: &str, current_exe: &Path) -> bool {
    let Some(cmd_exe) = das_core::assoc::extract_exe_from_command(reg_value.trim()) else {
        return false;
    };
    normalize_exe_path_for_compare(Path::new(&cmd_exe))
        == normalize_exe_path_for_compare(current_exe)
}

fn is_autostart_enabled() -> bool {
    let Ok(val) = query_string(HKEY_CURRENT_USER, RUN_KEY_PATH, RUN_VALUE_NAME) else {
        return false;
    };
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    autostart_matches_exe(&val, &exe)
}

fn set_autostart(enabled: bool) -> Result<(), String> {
    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
        let cmd = format!("\"{}\" --minimized", exe.display());
        let key = RegKey::create_write(HKEY_CURRENT_USER, RUN_KEY_PATH)
            .map_err(|e| format!("open Run key failed: {e}"))?;
        key.set_string(RUN_VALUE_NAME, &cmd)
            .map_err(|e| format!("set Run value failed: {e}"))?;
    } else {
        let key = RegKey::open_write(HKEY_CURRENT_USER, RUN_KEY_PATH)
            .map_err(|e| format!("无法打开启动项：{e}"))?;
        let wide = to_wide_null(RUN_VALUE_NAME);
        if let Err(e) = unsafe { RegDeleteValueW(key.raw(), PCWSTR(wide.as_ptr())) } {
            use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, WIN32_ERROR};
            if WIN32_ERROR::from_error(&e) != Some(ERROR_FILE_NOT_FOUND) {
                return Err(format!("无法关闭开机自启：{e}"));
            }
        }
    }
    Ok(())
}

fn load_all_profiles(dir: &Path) -> Result<Vec<AssocProfile>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("无法读取配置目录 {}：{e}", dir.display())),
    };
    let mut profiles: Vec<AssocProfile> = Vec::new();
    let mut by_id: HashMap<String, (bool, AssocProfile)> = HashMap::new();
    let mut read_error = None;
    for entry in entries {
        let path = entry
            .map_err(|e| format!("无法读取配置目录条目：{e}"))?
            .path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        match AssocProfile::load_from_file(&path) {
            Ok(profile) => {
                let expected = format!("{}.json", sanitize_id(&profile.id));
                let canonical = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case(&expected));
                match by_id.get(&profile.id) {
                    Some((true, _)) if !canonical => {}
                    _ => {
                        by_id.insert(profile.id.clone(), (canonical, profile));
                    }
                }
            }
            Err(e) => {
                eprintln!("{e}");
                read_error = Some(e);
            }
        }
    }
    profiles.extend(by_id.into_values().map(|(_, p)| p));
    // A damaged file should not block access to other profiles.
    if profiles.is_empty() {
        if let Some(e) = read_error {
            return Err(e);
        }
    }
    profiles.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(profiles)
}

fn show_or_recreate_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let state = app.state::<Arc<AppState>>();
        memory::resume_main_webview(app, &state);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    if let Some(cfg) = app.config().app.windows.first() {
        match WebviewWindowBuilder::from_config(app, cfg).and_then(|b| b.build()) {
            Ok(win) => {
                let _ = win.show();
                let _ = win.set_focus();
            }
            Err(e) => send_system_toast(app, "无法打开 Latch 窗口", &e.to_string()),
        }
    }
}

fn storage_pointer_path(default_dir: &Path) -> PathBuf {
    default_dir.join("storage.json")
}

fn resolve_startup_storage(
    exe_dir: Option<&Path>,
    default_dir: &Path,
) -> Result<(String, PathBuf), String> {
    if let Some(ed) = exe_dir {
        let portable_dir = ed.join("data");
        let portable_marker = ed.join("latch.portable");
        if portable_dir.is_dir() || portable_marker.is_file() {
            return Ok(("portable".to_string(), portable_dir));
        }
    }

    let ptr = storage::read_optional::<StoragePointer>(&storage_pointer_path(default_dir))?;
    if let Some(custom) = ptr.and_then(|p| p.custom_data_dir) {
        if !custom.trim().is_empty() {
            return Ok(("custom".into(), PathBuf::from(custom.trim())));
        }
    }
    Ok(("default".into(), default_dir.to_path_buf()))
}

fn snapshot_running_process_names() -> HashSet<String> {
    let mut names = HashSet::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return names;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                if len > 0 {
                    let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    names.insert(name.to_ascii_lowercase());
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
    names
}

fn file_modified_within_secs(path: &str, max_age_secs: u64) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .map(|d| d.as_secs() <= max_age_secs)
        .unwrap_or(false)
}

fn observe_drift(
    trigger: WatchdogTrigger,
    actual_exe: Option<&str>,
    running_procs: &HashSet<String>,
    recently_modified: bool,
) -> DriftObservation {
    let name = actual_exe
        .and_then(|exe| Path::new(exe).file_name())
        .and_then(|s| s.to_str());
    DriftObservation {
        detected_via: match trigger {
            WatchdogTrigger::RegistryChange => "change",
            WatchdogTrigger::BootCheck => "startup",
            WatchdogTrigger::Manual { .. } => "manual",
            WatchdogTrigger::Resume | WatchdogTrigger::GlobalResume { .. } => "resume",
        }
        .into(),
        same_name_process: name
            .is_some_and(|file| running_procs.contains(&file.to_ascii_lowercase())),
        file_modified_within_30m: recently_modified,
    }
}

fn build_drift_audit_meta(
    profile_id: &str,
    item: &das_core::profile::DiffItem,
    actual_label: &str,
    running_procs_cache: &mut Option<HashSet<String>>,
    trigger: WatchdogTrigger,
) -> AuditEventMeta {
    let actual_prog_id = item.actual_prog_id.as_deref();
    let actual_exe = actual_prog_id.and_then(resolve_prog_id_executable);
    let procs = running_procs_cache.get_or_insert_with(snapshot_running_process_names);
    let recently_modified = actual_exe
        .as_deref()
        .is_some_and(|p| file_modified_within_secs(p, 1800));
    let observation = observe_drift(trigger, actual_exe.as_deref(), procs, recently_modified);
    let clue = if actual_prog_id.is_none() {
        Some("未检测到默认应用")
    } else if observation.same_name_process {
        Some("发现同名进程正在运行")
    } else if recently_modified {
        Some("程序文件在此前 30 分钟内有变化")
    } else if actual_prog_id.is_some_and(|id| id.starts_with("AppX")) {
        Some("系统内置或商店应用")
    } else {
        None
    };
    AuditEventMeta {
        profile_id: Some(profile_id.to_string()),
        expected_prog_id: Some(item.expected_prog_id.clone()),
        expected_app: Some(item.expected_display_name.clone()),
        actual_app: Some(actual_label.to_string()),
        actual_prog_id: actual_prog_id.map(str::to_string),
        actual_executable: actual_exe,
        source_clue: clue.map(str::to_owned),
        observation: Some(observation),
    }
}

fn validate_release_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    const ALLOWED_PREFIX: &str = "https://github.com/DrFanghaiz/latch/releases";
    if !trimmed.starts_with(ALLOWED_PREFIX) {
        return Err("仅允许打开 Latch 官方 GitHub Releases 页面".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c == '"' || c == '\'' || c == '<' || c == '>')
    {
        return Err("无效的发布页链接".into());
    }
    Ok(())
}

fn alert_window_size(_item_count: usize) -> (f64, f64) {
    (284.0, 56.0)
}

fn system_prefers_dark_mode() -> bool {
    das_core::reg::query_dword(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        "AppsUseLightTheme",
    )
    .map(|v| v == 0)
    .unwrap_or(false)
}

fn apply_win11_alert_chrome(hwnd: HWND, dark: bool) {
    {
        let pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
        let dark_flag: u32 = if dark { 1 } else { 0 };
        let full_glass = MARGINS {
            cxLeftWidth: -1,
            cxRightWidth: -1,
            cyTopHeight: -1,
            cyBottomHeight: -1,
        };
        unsafe {
            // Extend DWM glass frame across entire undecorated client area so Win11
            // DWMSBT_TRANSIENTWINDOW (Acrylic) renders translucent frosted glass edge-to-edge.
            let _ = DwmExtendFrameIntoClientArea(hwnd, &full_glass);
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&pref as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
                std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark_flag as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

fn show_or_update_alert_window(
    app: &AppHandle,
    state: &Arc<AppState>,
    payload: PendingAlertPayload,
) {
    let mut pending = state.pending_alert.lock().unwrap();
    if payload.is_preview && pending.as_ref().is_some_and(|a| !a.is_preview) {
        return;
    }
    *pending = Some(payload.clone());
    drop(pending);
    let handle = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        let state = handle.state::<Arc<AppState>>();
        if state.pending_alert.lock().unwrap().as_ref() != Some(&payload) {
            return;
        }
        if let Err(e) = native_alert::show(&handle, payload.clone()) {
            // Older hosts without the drawing backend can still show the web alert.
            eprintln!("Native alert unavailable: {e}");
            tauri::async_runtime::spawn_blocking(move || {
                if handle
                    .state::<Arc<AppState>>()
                    .pending_alert
                    .lock()
                    .unwrap()
                    .as_ref()
                    == Some(&payload)
                {
                    show_web_alert(&handle, &payload);
                }
            });
        }
    }) {
        send_system_toast(app, "无法显示提醒", &e.to_string());
    }
}

fn show_web_alert(app: &AppHandle, payload: &PendingAlertPayload) {
    let (width, height) = alert_window_size(payload.items.len());

    let compute_pos = || -> Option<(f64, f64)> {
        let mon = app.primary_monitor().ok()??;
        let scale = mon.scale_factor();
        let wa = mon.work_area();
        let right = (wa.position.x + wa.size.width as i32) as f64 / scale;
        let bottom = (wa.position.y + wa.size.height as i32) as f64 / scale;
        Some((
            (right - width - 14.0).max(12.0),
            (bottom - height - 14.0).max(12.0),
        ))
    };

    let default_dark = system_prefers_dark_mode();

    if let Some(win) = app.get_webview_window("alert") {
        let _ = win.set_size(tauri::LogicalSize::new(width, height));
        if let Some((x, y)) = compute_pos() {
            let _ = win.set_position(tauri::LogicalPosition::new(x, y));
        }
        if let Ok(handle) = win.hwnd() {
            apply_win11_alert_chrome(HWND(handle.0 as isize), default_dark);
        }
        let _ = app.emit("latch://alert-updated", ());
        let _ = win.show();
        return;
    }

    let effects = EffectsBuilder::new().effect(Effect::Acrylic).build();

    let mut builder = WebviewWindowBuilder::new(
        app,
        "alert",
        WebviewUrl::App("index.html?mode=alert".into()),
    )
    .title("Latch 提醒")
    .inner_size(width, height)
    .decorations(false)
    .transparent(true)
    .effects(effects)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(true)
    .focused(false)
    .visible(true);

    if let Some((x, y)) = compute_pos() {
        builder = builder.position(x, y);
    }

    match builder.build() {
        Ok(win) => {
            if let Ok(handle) = win.hwnd() {
                apply_win11_alert_chrome(HWND(handle.0 as isize), default_dark);
            }
        }
        Err(e) => {
            finish_alert(app, &app.state(), payload);
            send_system_toast(app, "无法显示提醒", &e.to_string());
        }
    }
}

fn finish_alert(app: &AppHandle, state: &Arc<AppState>, displayed: &PendingAlertPayload) {
    let mut pending = state.pending_alert.lock().unwrap();
    if pending.as_ref() != Some(displayed) {
        return;
    }
    *pending = None;
    drop(pending);
    dismiss_windows(app);
}

fn close_alert_window(app: &AppHandle, state: &Arc<AppState>) {
    *state.pending_alert.lock().unwrap() = None;
    dismiss_windows(app);
}

fn dismiss_windows(app: &AppHandle) {
    native_alert::dismiss(app);
    if let Some(win) = app.get_webview_window("alert") {
        let _ = win.close();
    }
}

fn reset_guard_context(app: &AppHandle, state: &Arc<AppState>) {
    *state.pending_restore.lock().unwrap() = pending::PendingRestore::default();
    state.notified_drifts.lock().unwrap().clear();
    state.auto_restore_hits.lock().unwrap().clear();
    state.guard_actions.lock().unwrap().clear();
    close_alert_window(app, state);
}

fn send_system_toast(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

fn parse_tray_profile_menu_id(menu_id: &str) -> Option<Option<&str>> {
    let rest = menu_id.strip_prefix("profile:")?;
    if rest == "__none__" {
        Some(None)
    } else if rest.is_empty() {
        None
    } else {
        Some(Some(rest))
    }
}

fn build_tray_menu(app: &AppHandle, state: &Arc<AppState>) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = state.settings.lock().unwrap().clone();
    let mins = state.snooze_remaining_secs().div_ceil(60);
    let (profiles, empty_label) = match load_all_profiles(&state.profiles_dir()) {
        Ok(profiles) => (profiles, "暂无已保存配置"),
        Err(e) => {
            eprintln!("{e}");
            (Vec::new(), "无法读取配置")
        }
    };

    let toggle_label = if settings.watchdog_enabled {
        "关闭后台保护"
    } else {
        "开启后台保护"
    };
    let snooze_label = if mins > 0 {
        format!("结束暂停（剩余 {mins} 分钟）")
    } else {
        "暂停后台保护 15 分钟".to_string()
    };

    let item_open = MenuItem::with_id(app, "open", "打开 Latch", true, None::<&str>)?;
    let check_label = if !settings.watchdog_enabled || mins > 0 {
        "仅核对默认应用"
    } else {
        "检查并按规则处理"
    };
    let item_check = MenuItem::with_id(app, "check_now", check_label, true, None::<&str>)?;
    let item_restore = MenuItem::with_id(
        app,
        "restore_all",
        "立即按当前配置改回所有不一致项",
        true,
        None::<&str>,
    )?;

    let profile_submenu = if profiles.is_empty() {
        let empty = MenuItem::with_id(app, "profile_empty", empty_label, false, None::<&str>)?;
        Submenu::with_items(app, "切换配置并检查", true, &[&empty])?
    } else {
        let submenu = Submenu::new(app, "切换配置并检查", true)?;
        for p in &profiles {
            let is_active = settings.active_profile_id.as_deref() == Some(p.id.as_str());
            let label = if is_active {
                format!("✓ {}（{} 项）", p.name, p.rules.len())
            } else {
                format!("{}（{} 项）", p.name, p.rules.len())
            };
            let item =
                MenuItem::with_id(app, format!("profile:{}", p.id), label, true, None::<&str>)?;
            submenu.append(&item)?;
        }
        if settings.active_profile_id.is_some() {
            let sep_p = PredefinedMenuItem::separator(app)?;
            let disable =
                MenuItem::with_id(app, "profile:__none__", "停用当前配置", true, None::<&str>)?;
            submenu.append(&sep_p)?;
            submenu.append(&disable)?;
        }
        submenu
    };

    let sep1 = PredefinedMenuItem::separator(app)?;
    let item_toggle = MenuItem::with_id(app, "toggle_guard", toggle_label, true, None::<&str>)?;
    let item_snooze = MenuItem::with_id(app, "snooze_15", snooze_label, true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let item_quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let has_rules = profiles
        .iter()
        .any(|p| settings.active_profile_id.as_ref() == Some(&p.id) && !p.rules.is_empty());
    let menu = Menu::with_items(app, &[&item_open])?;
    if has_rules {
        menu.append(&item_check)?;
        menu.append(&item_restore)?;
    }
    menu.append(&profile_submenu)?;
    if has_rules {
        menu.append(&sep1)?;
        menu.append(&item_toggle)?;
        if settings.watchdog_enabled {
            menu.append(&item_snooze)?;
        }
    }
    menu.append(&sep2)?;
    menu.append(&item_quit)?;
    state.menu_snooze_minutes.store(mins, Ordering::Relaxed);
    Ok(menu)
}

fn sync_tray_menu(app: &AppHandle, state: &Arc<AppState>) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Err(e) = build_tray_menu(app, state).and_then(|menu| tray.set_menu(Some(menu))) {
            eprintln!("无法更新托盘菜单：{e}");
        }
    }
}

fn sync_tray_ui(app: &AppHandle, state: &Arc<AppState>, abnormal_hint: Option<usize>) {
    sync_tray_menu(app, state);
    sync_tray_tooltip(app, state, abnormal_hint);
}

// Registry notifications change association status, not the menu's profile list.
fn sync_tray_tooltip(app: &AppHandle, state: &Arc<AppState>, abnormal_hint: Option<usize>) {
    let settings = state.settings.lock().unwrap().clone();
    let snooze_secs = state.snooze_remaining_secs();

    if let Some(tray) = app.tray_by_id("main-tray") {
        let tooltip = if settings.active_profile_id.is_none() {
            "Latch · 未启用配置".to_string()
        } else if !settings.watchdog_enabled {
            "Latch · 后台保护已关闭".to_string()
        } else if snooze_secs > 0 {
            let mins = snooze_secs.div_ceil(60);
            format!("Latch · 临时暂停（剩余 {mins} 分钟）")
        } else if let Some(n) = abnormal_hint.filter(|&n| n > 0) {
            format!("Latch · {n} 项与配置不一致")
        } else {
            "Latch · 保护中".to_string()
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

/// Load a single, explicitly selected profile before changing any defaults.
fn profile_for_sync(
    state: &AppState,
    sync: bool,
    expected_id: Option<&str>,
) -> Result<Option<(PathBuf, AssocProfile)>, String> {
    if !sync {
        return Ok(None);
    }
    let active = state.settings.lock().unwrap().active_profile_id.clone();
    let id = active.as_deref().ok_or("已停用配置，请刷新后重试")?;
    if expected_id.is_some_and(|expected| expected != id) {
        return Err("已切换配置，请刷新后重试".into());
    }
    let (path, profile) = state.load_profile(id)?;
    Ok(Some((path, profile)))
}

fn check_rule_app(cache: &mut ProgIdMetaCache, target: &str, prog_id: &str) -> Result<(), String> {
    if cache.executable_missing(prog_id) {
        return Err(format!("找不到 {target} 对应的程序文件，请更换应用后重试"));
    }
    Ok(())
}

fn update_default_rule(prof: &mut AssocProfile, target: &str, prog_id: &str, disp: &str) {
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
}

fn report_summary(report: &BatchApplyReport) -> String {
    let parts: Vec<_> = [
        (report.applied_count, "已更改"),
        (report.skipped_matched_count, "原本就一致"),
        (report.ucpd_protected_count, "需在 Windows 设置中确认"),
        (report.missing_target_count, "找不到指定应用"),
        (report.failed_count, "未确认生效"),
    ]
    .into_iter()
    .filter(|(count, _)| *count > 0)
    .map(|(count, result)| format!("{count} 项{result}"))
    .collect();
    if parts.is_empty() {
        "没有需要更改的默认应用".into()
    } else {
        parts.join("，")
    }
}

fn validate_alert(
    state: &AppState,
    displayed: &PendingAlertPayload,
    profile: &AssocProfile,
) -> Result<(), String> {
    let settings = state.settings.lock().unwrap();
    if settings.active_profile_id.as_deref() != Some(&displayed.profile_id)
        || !settings.watchdog_enabled
        || state.snooze_remaining_secs() > 0
        || state.pending_alert.lock().unwrap().as_ref() != Some(displayed)
    {
        return Err("提醒已更新，请查看当前配置".into());
    }
    drop(settings);
    let paused = state.paused_targets(profile);
    for item in &displayed.items {
        let rule = profile.rules.get(&item.target).ok_or("保护规则已移除")?;
        if paused.contains_key(&item.target)
            || rule.prog_id != item.expected_prog_id
            || rule.guard_mode == GuardMode::RecordOnly
            || query_current_default(&item.target)? != item.actual_prog_id
        {
            return Err(format!(
                "{} 的打开方式或保护规则已变化，请重新核对",
                item.target
            ));
        }
    }
    Ok(())
}

enum RestoreReview<'a> {
    Alert(&'a PendingAlertPayload),
    Selection {
        expected: Option<&'a BTreeMap<String, String>>,
        observed: Option<&'a BTreeMap<String, String>>,
    },
    Tray,
}

fn execute_profile_restore(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    only_drifted: bool,
    targets: Option<Vec<String>>,
    review: RestoreReview<'_>,
) -> Result<BatchApplyReport, String> {
    let write = state.profile_writes.lock().unwrap();
    if state.settings.lock().unwrap().active_profile_id.as_deref() != Some(id) {
        return Err("配置已切换，请核对后再更改默认应用".into());
    }
    let env = probe_system_env()?;
    let (_, profile) = state.load_profile(id)?;
    let observed = match review {
        RestoreReview::Selection { expected, observed } => {
            if let Some(expected) = expected {
                pending::check_rules(&profile, targets.as_deref(), expected)?;
            }
            if observed.is_some_and(|values| {
                values.is_empty() || Some(values.len()) != targets.as_ref().map(Vec::len)
            }) {
                return Err("请选择要处理的格式".into());
            }
            observed
        }
        RestoreReview::Alert(displayed) => {
            validate_alert(state, displayed, &profile)?;
            None
        }
        RestoreReview::Tray => None,
    };
    let report = das_core::profile::apply_profile_with_review(
        &env,
        &profile,
        &ApplyOptions {
            only_drifted,
            dry_run: false,
            target_filter: targets,
            snapshot_dir: Some(state.snapshots_dir()),
        },
        observed,
    )?;

    state
        .pending_restore
        .lock()
        .unwrap()
        .record(id, &report.items);
    if report.snapshot_path.is_some() {
        history::auto_prune_if_configured(state);
    }
    drop(write);
    state.append_audit(app, "batch_restore", &profile.name, report_summary(&report));
    state.notified_drifts.lock().unwrap().clear();
    match diff_profile(&profile) {
        Ok(diff) => sync_tray_ui(
            app,
            state,
            Some(diff.drifted_count + diff.unset_count + diff.missing_target_count),
        ),
        Err(e) => send_system_toast(app, "更改后无法核对默认应用", &e),
    }
    let _ = app.emit("latch://state-changed", ());
    Ok(report)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WatchdogTrigger {
    /// Live HKCU FileExts / UrlAssociations change reported by `RegistryWatcher`.
    RegistryChange,
    /// One-time startup check shortly after app boot.
    BootCheck,
    /// The timer for one format elapsed, or the user resumed its protection.
    Resume,
    /// Global snooze ended or background protection was re-enabled, tagged with snooze generation.
    GlobalResume { expected_gen: u64 },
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
        background_check(app, state, WatchdogTrigger::RegistryChange);
        if state
            .watcher_state
            .compare_exchange(RUNNING, IDLE, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            break;
        }
    }
}

fn background_check(app: &AppHandle, state: &Arc<AppState>, trigger: WatchdogTrigger) {
    if let Err(e) = run_watchdog_check(app, state, trigger, None) {
        emit_ui_state_changed_if_open(app);
        send_system_toast(app, "无法核对默认应用", &e);
    }
}

fn spawn_resume_watchdog_check(app: &AppHandle, state: &Arc<AppState>, expected_gen: u64) {
    let app_bg = app.clone();
    let st_bg = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !st_bg.is_snooze_generation_current(expected_gen) {
            return;
        }
        sync_tray_menu(&app_bg, &st_bg);
        background_check(
            &app_bg,
            &st_bg,
            WatchdogTrigger::GlobalResume { expected_gen },
        );
        if st_bg.is_snooze_generation_current(expected_gen) {
            emit_ui_state_changed_if_open(&app_bg);
        }
    });
}

fn finish_snooze_transition(
    app: &AppHandle,
    state: &Arc<AppState>,
    secs: u64,
    gen: u64,
    until: Option<Instant>,
    was_snoozed: bool,
) -> u64 {
    if let Some(deadline) = until {
        close_alert_window(app, state);
        let app_timer = app.clone();
        let state_timer = state.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep_until(deadline.into()).await;
            if !state_timer.consume_snooze_expiry(gen) {
                return;
            }
            spawn_resume_watchdog_check(&app_timer, &state_timer, gen);
        });
    }
    sync_tray_ui(app, state, None);
    let _ = app.emit("latch://state-changed", ());
    if secs == 0 && was_snoozed {
        spawn_resume_watchdog_check(app, state, gen);
    }
    secs
}

fn apply_global_snooze(app: &AppHandle, state: &Arc<AppState>, minutes: u32) -> u64 {
    let (secs, gen, until, was_snoozed) = state.set_snooze_with_meta(minutes);
    finish_snooze_transition(app, state, secs, gen, until, was_snoozed)
}

fn toggle_global_snooze_15(app: &AppHandle, state: &Arc<AppState>) -> bool {
    let (secs, gen, until, was_snoozed) = state.toggle_snooze_15_with_meta();
    finish_snooze_transition(app, state, secs, gen, until, was_snoozed) > 0
}

/// Dispatches tray refresh + a generation-scoped resume check after `settings` and snooze
/// generation have already been updated atomically under the `settings` lock.
fn dispatch_guard_resume_check(app: &AppHandle, state: &Arc<AppState>, resume_gen: u64) {
    sync_tray_ui(app, state, None);
    let _ = app.emit("latch://state-changed", ());
    spawn_resume_watchdog_check(app, state, resume_gen);
}

fn run_watchdog_check(
    app: &AppHandle,
    state: &Arc<AppState>,
    trigger: WatchdogTrigger,
    resume: Option<(&str, Instant)>,
) -> Result<WatchdogCheckResult, String> {
    let manual_trigger = matches!(trigger, WatchdogTrigger::Manual { .. });
    let notify_on_manual = matches!(
        trigger,
        WatchdogTrigger::Manual {
            notify_when_clean: true
        }
    );
    let is_registry_change = trigger == WatchdogTrigger::RegistryChange;

    let settings = state.settings.lock().unwrap().clone();
    if let WatchdogTrigger::GlobalResume { expected_gen } = trigger {
        if !state.is_snooze_generation_current(expected_gen) {
            return Ok(WatchdogCheckResult::default());
        }
    }
    let snooze_secs = state.snooze_remaining_secs();

    if !manual_trigger && (!settings.watchdog_enabled || snooze_secs > 0) {
        sync_tray_tooltip(app, state, None);
        // Preserve guard pause/snooze semantics (no diff/auto-restore/toast/audit),
        // while still notifying the open UI so system Settings changes appear immediately.
        if is_registry_change {
            emit_ui_state_changed_if_open(app);
        }
        return Ok(WatchdogCheckResult {
            has_active_profile: settings.active_profile_id.is_some(),
            profile_name: None,
            matched_count: 0,
            abnormal_count: 0,
            auto_restored_count: 0,
            recorded_only_count: 0,
            ucpd_blocked_count: 0,
            snoozed: snooze_secs > 0,
        });
    }
    let Some(active_id) = settings.active_profile_id else {
        if manual_trigger && notify_on_manual {
            send_system_toast(app, "尚未启用配置", "请打开 Latch，在左上角选择或新建配置");
        }
        sync_tray_tooltip(app, state, Some(0));
        // Even with no active guard profile, push live system association changes to the open UI.
        if is_registry_change {
            emit_ui_state_changed_if_open(app);
        }
        return Ok(WatchdogCheckResult {
            has_active_profile: false,
            profile_name: None,
            matched_count: 0,
            abnormal_count: 0,
            auto_restored_count: 0,
            recorded_only_count: 0,
            ucpd_blocked_count: 0,
            snoozed: false,
        });
    };
    let write = state.profile_writes.lock().unwrap();
    let (_, profile) = state.load_profile(&active_id)?;
    if let Some((target, until)) = resume {
        if !state.finish_pause(&profile, target, until) {
            return Ok(WatchdogCheckResult::default());
        }
    }
    let paused = state.paused_targets(&profile);
    let mut report = diff_profile(&profile)?;
    let current = state.settings.lock().unwrap().clone();
    if let WatchdogTrigger::GlobalResume { expected_gen } = trigger {
        if !state.is_snooze_generation_current(expected_gen) {
            return Ok(WatchdogCheckResult::default());
        }
    }
    if current.active_profile_id.as_deref() != Some(&active_id) {
        return Err("已切换配置，请重新检查".into());
    }
    let snooze_secs = state.snooze_remaining_secs();
    if !current.watchdog_enabled || snooze_secs > 0 {
        // A manual check during a pause is read-only, including AutoRestore rules.
        drop(write);
        let abnormal_count =
            report.drifted_count + report.unset_count + report.missing_target_count;
        if notify_on_manual {
            send_system_toast(
                app,
                "已核对默认应用，未执行保护规则",
                &format!("{abnormal_count} 项与配置不一致"),
            );
        }
        emit_ui_state_changed_if_open(app);
        return Ok(WatchdogCheckResult {
            has_active_profile: true,
            profile_name: Some(profile.name),
            matched_count: report.matched_count,
            abnormal_count,
            snoozed: snooze_secs > 0,
            ..Default::default()
        });
    }

    state
        .pending_restore
        .lock()
        .unwrap()
        .reconcile(&active_id, &report);
    let mut newly_drifted: Vec<String> = Vec::new();
    let mut alert_items: Vec<AlertDriftItem> = Vec::new();
    let mut auto_restored: Vec<String> = Vec::new();
    let mut ucpd_blocked: Vec<String> = Vec::new();
    let mut recorded_only_count = 0usize;
    let mut limited_targets = Vec::new();
    let mut audit_events = Vec::new();
    let mut remaining_abnormal = report.missing_target_count;

    let automatic = match guard_actions::apply_automatic(state, &profile, &report, &paused, resume)
    {
        Ok(outcomes) => outcomes,
        Err(error) => {
            // Keep ordinary notifications and RecordOnly entries available if
            // preparing a backup or reading the automatic batch failed.
            send_system_toast(app, "自动改回未完成，请核对默认应用", &error);
            HashMap::new()
        }
    };
    let mut running_procs_cache: Option<HashSet<String>> = None;

    {
        let mut notified = state.notified_drifts.lock().unwrap();

        // Keep only the current drift. A → B → A must notify again.
        let current_drifts: HashSet<_> = report
            .items
            .iter()
            .filter(|i| matches!(i.status, DiffStatus::Drifted | DiffStatus::Unset))
            .map(|i| {
                (
                    i.target.clone(),
                    i.actual_prog_id
                        .clone()
                        .unwrap_or_else(|| "__unset__".into()),
                )
            })
            .collect();
        notified.retain(|key| current_drifts.contains(key));

        for item in &mut report.items {
            let is_abnormal = matches!(item.status, DiffStatus::Drifted | DiffStatus::Unset);
            if !is_abnormal {
                continue;
            }

            if paused.contains_key(&item.target) || resume.is_some_and(|(t, _)| t != item.target) {
                remaining_abnormal += 1;
                continue;
            }
            // Registry changes can arrive between detection and the pre-write backup.
            // Always present the app from that backup, never an earlier observation.
            if let Some(guard_actions::Decision::Attempted(attempt)) = automatic.get(&item.target) {
                state.guard_actions.lock().unwrap().remove(&item.target);
                if matches!(attempt.outcome, Ok(ApplyOutcome::AlreadyMatched { .. })) {
                    report.matched_count += 1;
                    continue;
                }
                if item.actual_prog_id != attempt.previous_prog_id {
                    item.actual_prog_id.clone_from(&attempt.previous_prog_id);
                    let prev = item.actual_prog_id.as_deref();
                    item.actual_display_name = prev.map(resolve_prog_id_display_name);
                    item.actual_executable_missing =
                        prev.is_some_and(|pid| ProgIdMetaCache::default().executable_missing(pid));
                    item.status = if prev.is_some() {
                        DiffStatus::Drifted
                    } else {
                        DiffStatus::Unset
                    };
                }
            }
            let actual_key = item
                .actual_prog_id
                .clone()
                .unwrap_or_else(|| "__unset__".to_string());
            let actual_label = if item.status == DiffStatus::Unset {
                "未设置默认应用"
            } else {
                item.actual_display_name.as_deref().unwrap_or(&actual_key)
            };
            let drift_key = (item.target.clone(), actual_key.clone());

            // RecordOnly: quietly log drift to audit log, never raise popup toast spam.
            if item.guard_mode == GuardMode::RecordOnly {
                remaining_abnormal += 1;
                recorded_only_count += 1;
                if notified.insert(drift_key) {
                    let meta = build_drift_audit_meta(
                        &active_id,
                        item,
                        actual_label,
                        &mut running_procs_cache,
                        trigger,
                    );
                    audit_events.push(AuditEvent::new(
                        "drifted",
                        &item.target,
                        format!(
                            "仅记录差异。配置中使用 {}，当前为 {}",
                            item.expected_display_name, actual_label
                        ),
                        meta,
                    ));
                }
                continue;
            }

            match automatic.get(&item.target) {
                Some(guard_actions::Decision::Limited { first }) => {
                    remaining_abnormal += 1;
                    notified.insert(drift_key);
                    if *first {
                        limited_targets.push(item.target.clone());
                        let event = AuditEvent::new(
                            "drifted",
                            &item.target,
                            format!(
                                "过去 {AUTO_RESTORE_WINDOW_SECS} 秒内已尝试改回 {} 共 {AUTO_RESTORE_MAX_HITS} 次，暂不再自动尝试。配置中使用 {}，当前为 {}",
                                item.target, item.expected_display_name, actual_label
                            ),
                            build_drift_audit_meta(&active_id, item, actual_label, &mut running_procs_cache, trigger),
                        );
                        guard_actions::remember(state, &profile, item, &event);
                        audit_events.push(event);
                    }
                    continue;
                }
                Some(guard_actions::Decision::Attempted(attempt)) => match &attempt.outcome {
                    Ok(ApplyOutcome::Applied {
                        verified_match: true,
                        ..
                    }) => {
                        auto_restored.push(item.target.clone());
                        notified.retain(|(t, _)| t != &item.target);
                        let event = AuditEvent::new(
                            "auto_restored",
                            &item.target,
                            format!(
                                "检测到默认应用为 {}，已按配置自动改回 {}",
                                actual_label, item.expected_display_name
                            ),
                            build_drift_audit_meta(
                                &active_id,
                                item,
                                actual_label,
                                &mut running_procs_cache,
                                trigger,
                            ),
                        );
                        guard_actions::remember(state, &profile, item, &event);
                        audit_events.push(event);
                        continue;
                    }
                    Ok(
                        ApplyOutcome::UcpdProtected { .. }
                        | ApplyOutcome::UnsupportedHashVersion { .. },
                    ) => {
                        remaining_abnormal += 1;
                        if notified.insert(drift_key) || manual_trigger {
                            ucpd_blocked.push(item.target.clone());
                            alert_items.push(AlertDriftItem {
                                target: item.target.clone(),
                                expected_prog_id: item.expected_prog_id.clone(),
                                expected_display_name: item.expected_display_name.clone(),
                                actual_prog_id: item.actual_prog_id.clone(),
                                actual_executable_missing: item.actual_executable_missing,
                                actual_display_name: item.actual_display_name.clone(),
                                likely_ucpd_protected: true,
                                deeplink_uri: item.deeplink.uri.clone(),
                            });
                            audit_events.push(AuditEvent::new(
                                "drifted",
                                &item.target,
                                format!(
                                    "配置中使用 {}，当前为 {}。请在 Windows 设置中确认。",
                                    item.expected_display_name, actual_label
                                ),
                                build_drift_audit_meta(
                                    &active_id,
                                    item,
                                    actual_label,
                                    &mut running_procs_cache,
                                    trigger,
                                ),
                            ));
                        }
                        continue;
                    }
                    // Unverified or failed writes still follow the standard drift prompt.
                    _ => {}
                },
                None => {}
            }

            remaining_abnormal += 1;
            if notified.insert(drift_key) || manual_trigger {
                newly_drifted.push(item.target.clone());
                alert_items.push(AlertDriftItem {
                    target: item.target.clone(),
                    expected_prog_id: item.expected_prog_id.clone(),
                    expected_display_name: item.expected_display_name.clone(),
                    actual_prog_id: item.actual_prog_id.clone(),
                    actual_executable_missing: item.actual_executable_missing,
                    actual_display_name: item.actual_display_name.clone(),
                    likely_ucpd_protected: item.likely_ucpd_protected,
                    deeplink_uri: item.deeplink.uri.clone(),
                });
                let meta = build_drift_audit_meta(
                    &active_id,
                    item,
                    actual_label,
                    &mut running_procs_cache,
                    trigger,
                );
                audit_events.push(AuditEvent::new(
                    "drifted",
                    &item.target,
                    format!(
                        "配置中使用 {}，当前为 {}",
                        item.expected_display_name, actual_label
                    ),
                    meta,
                ));
            }
        }
    }

    let audit_path = state.audit_path();
    drop(write);
    let any_audit_written = !audit_events.is_empty();
    if any_audit_written {
        if let Err(e) = storage::append_audit(&audit_path, audit_events) {
            send_system_toast(app, "无法保存历史记录", &e);
        }
    }

    sync_tray_tooltip(app, state, Some(remaining_abnormal));

    let latest = state.settings.lock().unwrap().clone();
    let popup_enabled = latest.popup_alert_enabled
        && latest.watchdog_enabled
        && latest.active_profile_id.as_deref() == Some(&active_id)
        && state.snooze_remaining_secs() == 0;
    let main_focused = app
        .get_webview_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);

    if remaining_abnormal == 0
        && state
            .pending_alert
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|p| !p.is_preview)
    {
        close_alert_window(app, state);
    }

    // Only emit desktop popups / Windows system toasts when the main window is NOT focused,
    // avoiding duplicate notifications while the user is actively interacting with Latch.
    if !main_focused {
        if !limited_targets.is_empty() {
            let targets = limited_targets.join("、");
            if latest.alert_english == Some(true) {
                send_system_toast(
                    app,
                    "Auto-restore on hold",
                    &format!("{AUTO_RESTORE_MAX_HITS} attempts in one minute for {targets}. Open Latch to review protection."),
                );
            } else {
                send_system_toast(
                    app,
                    "已暂缓自动改回",
                    &format!("{targets} 在一分钟内已尝试改回 {AUTO_RESTORE_MAX_HITS} 次。打开 Latch 查看记录或调整保护。"),
                );
            }
        }
        if !auto_restored.is_empty() {
            let mut body = format!(
                "已按「{}」改回 {} 项（{}）",
                profile.name,
                auto_restored.len(),
                auto_restored.join("、")
            );
            if remaining_abnormal > 0 {
                body.push_str(&format!("，仍有 {remaining_abnormal} 项与配置不同"));
            }
            body.push_str("。可在 Latch 中查看");
            send_system_toast(app, "已自动改回默认应用", &body);
        }

        if !alert_items.is_empty() && popup_enabled {
            show_or_update_alert_window(
                app,
                state,
                PendingAlertPayload {
                    profile_id: active_id.clone(),
                    profile_name: profile.name.clone(),
                    is_preview: false,
                    items: alert_items,
                },
            );
        } else {
            if !ucpd_blocked.is_empty() {
                send_system_toast(
                    app,
                    "请在 Windows 设置中确认默认应用",
                    &format!(
                        "{} 无法自动改回，请打开 Latch 查看要选择的应用",
                        ucpd_blocked.join("、")
                    ),
                );
            }

            if !newly_drifted.is_empty() {
                send_system_toast(
                    app,
                    "默认应用与配置不同",
                    &format!(
                        "有 {} 项默认应用与「{}」不同（{}），打开 Latch 选择要改回的格式",
                        newly_drifted.len(),
                        profile.name,
                        newly_drifted.join("、")
                    ),
                );
            }
        }
    }

    if newly_drifted.is_empty()
        && manual_trigger
        && notify_on_manual
        && auto_restored.is_empty()
        && limited_targets.is_empty()
        && ucpd_blocked.is_empty()
    {
        send_system_toast(
            app,
            "检查完成",
            &format!(
                "与「{}」核对后，{} 项一致，{} 项不同，其中 {} 项找不到指定应用",
                profile.name, report.matched_count, remaining_abnormal, report.missing_target_count
            ),
        );
    }

    let should_emit = match trigger {
        WatchdogTrigger::BootCheck
        | WatchdogTrigger::Resume
        | WatchdogTrigger::GlobalResume { .. } => {
            !auto_restored.is_empty()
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

    Ok(WatchdogCheckResult {
        has_active_profile: true,
        profile_name: Some(profile.name),
        matched_count: report.matched_count + auto_restored.len(),
        abnormal_count: remaining_abnormal,
        auto_restored_count: auto_restored.len(),
        recorded_only_count,
        ucpd_blocked_count: ucpd_blocked.len(),
        snoozed: snooze_secs > 0,
    })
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
        Some(c) => {
            Some(AssocCategory::from_str_loose(c).ok_or_else(|| format!("Unknown category: {c}"))?)
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        core_scan_associations(cat_filter, include_all_user)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn inspect_target(target: String) -> Result<AssocSummary, String> {
    let trimmed = target.trim().to_string();
    if trimmed.is_empty() {
        return Err("扩展名或协议不能为空".into());
    }
    tauri::async_runtime::spawn_blocking(move || build_summary(&trimmed))
        .await
        .map_err(|e| format!("task join failed: {e}"))?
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
        .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn apply_category_batch(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    label: String,
    mappings: BTreeMap<String, String>,
    also_update_active_profile: bool,
    expected_profile_id: Option<String>,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let write = state.profile_writes.lock().unwrap();
        let profile = profile_for_sync(
            &state,
            also_update_active_profile,
            expected_profile_id.as_deref(),
        )?;
        let env = probe_system_env()?;
        let mut report =
            apply_target_prog_id_batch(&env, &label, &mappings, Some(&state.snapshots_dir()))?;

        if report.applied_count > 0 {
            let mut notified = state.notified_drifts.lock().unwrap();
            for item in report.verified_changes() {
                notified.retain(|(t, _)| t != &item.target);
            }
            drop(notified);
            if let Some(profile) = profile {
                report.profile_sync_error = history::save_synced_profile(
                    profile,
                    report.snapshot_path.as_deref(),
                    |prof| {
                        for item in report.verified_changes() {
                            let disp = resolve_prog_id_display_name(&item.expected_prog_id);
                            update_default_rule(prof, &item.target, &item.expected_prog_id, &disp);
                        }
                    },
                )
                .err();
            }
        }
        if report.snapshot_path.is_some() {
            history::auto_prune_if_configured(&state);
        }
        drop(write);
        state.append_audit(&app, "manual_apply", &label, report_summary(&report));
        if report.applied_count > 0 || report.failed_count > 0 {
            let _ = app.emit("latch://state-changed", ());
        }
        if let Some(e) = &report.profile_sync_error {
            send_system_toast(&app, "默认应用已更改，但配置未同步", e);
        } else if also_update_active_profile && report.applied_count > 0 {
            sync_tray_menu(&app, &state);
        }
        Ok(report)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn get_icons_batch(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    specs: Vec<String>,
) -> HashMap<String, String> {
    let (urls, evicted) = state.icons.register_specs(&specs);
    if evicted {
        let _ = app.emit("latch://icons-reset", ());
    }
    urls
}

#[tauri::command]
async fn apply_single(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    target: String,
    prog_id: String,
    also_update_active_profile: bool,
    expected_profile_id: Option<String>,
    guard_action_id: Option<String>,
) -> Result<SingleApplyResult, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let write = state.profile_writes.lock().unwrap();
        let profile = profile_for_sync(
            &state,
            also_update_active_profile || guard_action_id.is_some(),
            expected_profile_id.as_deref(),
        )?;
        let env = probe_system_env()?;
        let norm = das_core::assoc::normalize_target(&target);
        let prev = query_current_default(&norm)?;
        let undo = if let (Some(id), Some((_, profile))) = (&guard_action_id, &profile) {
            guard_actions::validate_undo(&state, profile, id, &norm, &prog_id, prev.as_deref())?;
            check_rule_app(&mut ProgIdMetaCache::default(), &norm, &prog_id)?;
            Some((profile.id.clone(), profile.rules[&norm].clone()))
        } else {
            None
        };
        let mut snapshot_path = None;
        if !prev
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case(&prog_id))
        {
            let entry = SnapshotEntry {
                profile_change: None,
                intended_prog_id: Some(prog_id.clone()),
                display_name: prev.as_deref().map(resolve_prog_id_display_name),
                prog_id: prev,
            };
            let snap = RestoreSnapshot {
                schema_version: SNAPSHOT_SCHEMA_VERSION,
                id: format!("snapshot-{}", utc_now_compact()),
                created_at: utc_now_iso(),
                reason: format!("切换 {norm} 默认打开方式前的自动备份"),
                source_profile_name: "单项切换".into(),
                pinned: false,
                previous_states: BTreeMap::from([(norm.clone(), entry)]),
            };
            let path = snap.save_to_dir(&state.snapshots_dir())?;
            snapshot_path = Some(path.to_string_lossy().into_owned());
        }

        let outcome = apply_association_with_options(&env, &norm, &prog_id, true, true)?;
        if !matches!(outcome, ApplyOutcome::Applied { .. }) {
            if let Some(path) = snapshot_path.take() {
                std::fs::remove_file(path).map_err(|e| format!("无法清理未用的还原点：{e}"))?;
            }
        } else if snapshot_path.is_some() {
            history::auto_prune_if_configured(&state);
        }
        let mut updated_active_profile = false;
        let mut profile_sync_error = None;
        let verified = matches!(
            outcome,
            ApplyOutcome::Applied {
                verified_match: true,
                ..
            }
        );
        let display = verified.then(|| resolve_prog_id_display_name(&prog_id));
        if let Some(disp) = &display {
            if let Some(profile) = profile.filter(|_| also_update_active_profile) {
                profile_sync_error =
                    history::save_synced_profile(profile, snapshot_path.as_deref(), |prof| {
                        update_default_rule(prof, &norm, &prog_id, disp)
                    })
                    .err();
                updated_active_profile = profile_sync_error.is_none();
            }
        }
        if let Some((profile_id, rule)) = undo {
            if !matches!(outcome, ApplyOutcome::TargetProgIdMissing { .. }) {
                // No watchdog can run between the write and the pause. Saving a
                // new rule needs no timer, but a failed sync or Windows prompt does.
                if !updated_active_profile {
                    pauses::update_pause(&app, &state, profile_id, norm.clone(), &rule, true);
                }
                state.guard_actions.lock().unwrap().remove(&norm);
            }
        }
        if let Some(disp) = display {
            state
                .notified_drifts
                .lock()
                .unwrap()
                .retain(|(t, _)| t != &norm);
            drop(write);
            state.append_audit(
                &app,
                "manual_apply",
                &norm,
                format!("手动将 {norm} 切换为 {disp} ({prog_id})"),
            );
            let _ = app.emit("latch://state-changed", ());
            if let Some(e) = &profile_sync_error {
                send_system_toast(&app, "默认应用已更改，但配置未同步", e);
            } else if updated_active_profile {
                sync_tray_menu(&app, &state);
            }
        }

        Ok(SingleApplyResult {
            outcome,
            snapshot_path,
            updated_active_profile,
            profile_sync_error,
        })
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn list_profiles(state: tauri::State<'_, Arc<AppState>>) -> Result<Vec<AssocProfile>, String> {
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
        let use_all = targets.is_empty();
        let target_list = if use_all {
            AssocCategory::all_curated()
                .iter()
                .flat_map(|c| c.preset_targets().iter().copied())
                .map(|s| s.to_string())
                .collect()
        } else {
            targets
        };
        let mut profile = AssocProfile::capture_from_system(name, &target_list, GuardMode::Notify)?;
        if profile.rules.is_empty() {
            return Err("没有可保存的默认应用，请先设置或更换应用".into());
        }
        if !use_all
            && target_list.iter().any(|t| {
                !profile
                    .rules
                    .contains_key(&das_core::assoc::normalize_target(t))
            })
        {
            return Err("部分默认应用已不可用，未创建配置，请刷新后重试".into());
        }
        profile.description = description;
        let write = state.profile_writes.lock().unwrap();
        let path = state.profile_path(&profile.id)?;
        profile.save_to_file(&path)?;
        drop(write);

        if set_active {
            state.activate_profile(Some(profile.id.clone()))?;
            reset_guard_context(&app, &state);
            sync_tray_ui(&app, &state, Some(0));
        } else {
            sync_tray_ui(&app, &state, None);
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
        let write = state.profile_writes.lock().unwrap();
        let (path, mut profile) = state.load_profile(&profile_id)?;
        let use_all = targets.is_empty();
        let target_list = if use_all {
            AssocCategory::all_curated()
                .iter()
                .flat_map(|c| c.preset_targets().iter().copied())
                .map(|s| s.to_string())
                .collect()
        } else {
            targets
        };
        let updated = profile.merge_from_system(&target_list, GuardMode::Notify)?;
        if updated == 0 {
            return Err("没有可保存的默认应用，原配置未更改".into());
        }
        if !use_all && updated < target_list.len() {
            return Err("部分默认应用已不可用，原配置未更改，请刷新后重试".into());
        }
        profile.save_to_file(&path)?;
        drop(write);
        state.notified_drifts.lock().unwrap().clear();
        sync_tray_menu(&app, &state);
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
    let write = state.profile_writes.lock().unwrap();
    let (path, mut profile) = state.load_profile(&id)?;
    profile.name = trimmed.to_string();
    profile.description = description.trim().to_string();
    profile.save_to_file(&path)?;
    drop(write);
    sync_tray_ui(&app, &state, None);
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
    let write = state.profile_writes.lock().unwrap();
    let (path, mut profile) = state.load_profile(&profile_id)?;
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
    drop(write);
    state.notified_drifts.lock().unwrap().clear();
    let _ = app.emit("latch://state-changed", ());
    Ok(profile)
}

#[tauri::command]
async fn set_targets_guard_mode(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    targets: Vec<String>,
    guard_mode: Option<GuardMode>,
) -> Result<AssocProfile, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let write = state.profile_writes.lock().unwrap();
        let (path, mut profile) = state.load_profile(&profile_id)?;
        let mut cache = ProgIdMetaCache::default();
        for raw_target in &targets {
            let norm = das_core::assoc::normalize_target(raw_target);
            if norm.is_empty() {
                continue;
            }
            match guard_mode {
                None => {
                    profile.rules.remove(&norm);
                }
                Some(mode) => {
                    if let Some(rule) = profile.rules.get_mut(&norm) {
                        rule.guard_mode = mode;
                    } else {
                        let pid = query_current_default(&norm)?
                            .ok_or_else(|| format!("{norm} 尚未设置默认应用，请先选择应用"))?;
                        check_rule_app(&mut cache, &norm, &pid)?;
                        let disp = cache.display_name(&pid);
                        let hint = exe_hint_for_prog_id(&pid);
                        profile.rules.insert(
                            norm,
                            AssociationRule {
                                prog_id: pid,
                                display_name: disp,
                                executable_hint: hint,
                                guard_mode: mode,
                                notes: None,
                            },
                        );
                    }
                }
            }
        }
        profile.save_to_file(&path)?;
        drop(write);
        state.notified_drifts.lock().unwrap().clear();
        sync_tray_ui(&app, &state, None);
        let _ = app.emit("latch://state-changed", ());
        Ok(profile)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn save_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    mut profile: AssocProfile,
) -> Result<AssocProfile, String> {
    let write = state.profile_writes.lock().unwrap();
    let path = state.profile_path(&profile.id)?;
    profile.save_to_file(&path)?;
    drop(write);
    sync_tray_ui(&app, &state, None);
    Ok(profile)
}

#[tauri::command]
fn upsert_rule_in_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    target: String,
    rule: AssociationRule,
) -> Result<AssocProfile, String> {
    let write = state.profile_writes.lock().unwrap();
    let (path, mut profile) = state.load_profile(&profile_id)?;
    let norm = das_core::assoc::normalize_target(&target);
    let same_app = profile
        .rules
        .get(&norm)
        .is_some_and(|old| old.prog_id.eq_ignore_ascii_case(&rule.prog_id));
    if !same_app {
        check_rule_app(&mut ProgIdMetaCache::default(), &norm, &rule.prog_id)?;
    }
    profile.rules.insert(norm, rule);
    profile.save_to_file(&path)?;
    drop(write);
    state
        .notified_drifts
        .lock()
        .unwrap()
        .retain(|(t, _)| !t.eq_ignore_ascii_case(&target));
    sync_tray_menu(&app, &state);
    Ok(profile)
}

#[tauri::command]
fn remove_rule_from_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    target: String,
) -> Result<AssocProfile, String> {
    let write = state.profile_writes.lock().unwrap();
    let (path, mut profile) = state.load_profile(&profile_id)?;
    profile
        .rules
        .remove(&das_core::assoc::normalize_target(&target));
    profile.save_to_file(&path)?;
    drop(write);
    state
        .notified_drifts
        .lock()
        .unwrap()
        .retain(|(t, _)| !t.eq_ignore_ascii_case(&target));
    sync_tray_menu(&app, &state);
    Ok(profile)
}

#[tauri::command]
fn delete_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    let result = state.delete_profile_file(&id);
    if state.settings.lock().unwrap().active_profile_id.is_none() {
        reset_guard_context(&app, &state);
    }
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    result
}

#[tauri::command]
fn set_active_profile(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: Option<String>,
) -> Result<AppSettings, String> {
    let cloned = state.activate_profile(id)?;
    reset_guard_context(&app, &state);
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    Ok(cloned)
}

#[derive(Serialize)]
struct Comparison {
    id: String,
    updated_at: String,
    view: pending::ProfileView,
}

fn profile_view(
    state: &AppState,
    profile: &AssocProfile,
    rows: &[AssocSummary],
) -> Result<pending::ProfileView, String> {
    let report = das_core::profile::diff_profile_from_scan(profile, rows)?;
    let actions = guard_actions::visible(state, profile, &report);
    let mut view = state
        .pending_restore
        .lock()
        .unwrap()
        .view(&profile.id, report);
    view.paused_targets = state.paused_targets(profile);
    view.guard_actions = actions;
    Ok(view)
}

#[tauri::command]
async fn diff_profile_by_id(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<pending::ProfileView, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let (_, profile) = state.load_profile(&id)?;
        profile_view(&state, &profile, &[])
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn dismiss_pending(
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    expected: BTreeMap<String, String>,
) {
    let _write = state.profile_writes.lock().unwrap();
    state
        .pending_restore
        .lock()
        .unwrap()
        .dismiss(&profile_id, &expected);
}

#[tauri::command]
async fn apply_profile_by_id(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    only_drifted: bool,
    targets: Option<Vec<String>>,
    expected: Option<BTreeMap<String, String>>,
    observed: Option<BTreeMap<String, String>>,
) -> Result<BatchApplyReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        execute_profile_restore(
            &app,
            &state,
            &id,
            only_drifted,
            targets,
            RestoreReview::Selection {
                expected: expected.as_ref(),
                observed: observed.as_ref(),
            },
        )
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

fn load_canonical_profile_optional(
    profiles_dir: &Path,
    profile_id: &str,
) -> Result<Option<AssocProfile>, String> {
    let safe = sanitize_id(profile_id);
    if safe.is_empty() {
        return Err("Invalid profile id".into());
    }
    let path = profiles_dir.join(format!("{safe}.json"));
    let Some(profile) = storage::read_optional::<AssocProfile>(&path)? else {
        return Ok(None);
    };
    if profile.id != profile_id {
        return Err("规范配置文件的内部编号不匹配，请先在配置健康检查中核对".into());
    }
    Ok(Some(profile))
}

#[tauri::command]
fn get_canonical_profile_by_id(
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
) -> Result<Option<AssocProfile>, String> {
    load_canonical_profile_optional(&state.profiles_dir(), &profile_id)
}

#[tauri::command]
fn read_profile_preview(path: String) -> Result<AssocProfile, String> {
    AssocProfile::load_from_file(Path::new(&path))
}

#[tauri::command]
fn merge_profile_rules(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    target_profile_id: String,
    incoming_rules: BTreeMap<String, AssociationRule>,
    remove_targets: Option<Vec<String>>,
) -> Result<AssocProfile, String> {
    let write = state.profile_writes.lock().unwrap();
    let (path, mut profile) = state.load_profile(&target_profile_id)?;
    for target in remove_targets.unwrap_or_default() {
        profile
            .rules
            .remove(&das_core::assoc::normalize_target(&target));
    }
    for (raw_target, rule) in incoming_rules {
        let norm = das_core::assoc::normalize_target(&raw_target);
        if !norm.is_empty() {
            profile.rules.insert(norm, rule);
        }
    }
    profile.save_to_file(&path)?;
    drop(write);
    state.notified_drifts.lock().unwrap().clear();
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    Ok(profile)
}

#[tauri::command]
fn import_profile_file(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<AssocProfile, String> {
    let mut profile = AssocProfile::load_from_file(Path::new(&path))?;
    let write = state.profile_writes.lock().unwrap();
    // Ensure unique id inside profiles directory
    if sanitize_id(&profile.id).is_empty()
        || state
            .profile_path(&profile.id)?
            .try_exists()
            .map_err(|e| e.to_string())?
    {
        profile.id = format!("profile-{}", utc_now_compact());
    }
    let dest = state.profile_path(&profile.id)?;
    profile.save_to_file(&dest)?;
    drop(write);
    sync_tray_ui(&app, &state, None);
    Ok(profile)
}

#[tauri::command]
async fn scan_stale_open_with_entries() -> Result<Vec<StaleOpenWithItem>, String> {
    tauri::async_runtime::spawn_blocking(try_scan_stale_open_with)
        .await
        .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
async fn clean_stale_open_with_entries(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    items: Vec<StaleOpenWithItem>,
) -> Result<CleanupReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _write = state.profile_writes.lock().unwrap();
        let report = clean_stale_open_with(&items, Some(&state.snapshots_dir()));
        if report.removed_count > 0 {
            state.append_audit(
                &app,
                "cleanup",
                "OpenWith",
                format!("清理 {} 条失效打开方式残留", report.removed_count),
            );
            let _ = app.emit("latch://state-changed", ());
        }
        Ok(report)
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

#[tauri::command]
fn export_profile_file(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    dest_path: String,
) -> Result<(), String> {
    let (_, mut profile) = state.load_profile(&id)?;
    profile.save_to_file(Path::new(&dest_path))
}

#[tauri::command]
fn export_dism_xml_file(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    dest_path: String,
) -> Result<(), String> {
    let (_, profile) = state.load_profile(&id)?;
    let xml = export_dism_xml(&profile);
    std::fs::write(&dest_path, xml).map_err(|e| format!("write XML failed: {e}"))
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
        return Err("只能打开 Windows 设置中的页面".into());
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
        return Err(format!(
            "请手动进入 Windows 设置 → 应用 → 默认应用（错误代码 {}）",
            rc.0 as isize
        ));
    }
    Ok(())
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn open_release_page(url: String) -> Result<(), String> {
    validate_release_url(&url)?;
    let verb = to_wide_null("open");
    let target = to_wide_null(url.trim());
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
        return Err(format!("无法打开下载页（错误代码 {}）", rc.0 as isize));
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
    history::parse_retention_mode(&settings.snapshot_retention_mode)?;
    let mut guard = state.settings.lock().unwrap();
    // Profile selection belongs to set_active_profile; update check timestamp is backend-owned.
    let cloned = AppSettings {
        active_profile_id: guard.active_profile_id.clone(),
        last_update_check_at: guard.last_update_check_at.clone(),
        alert_dark: guard.alert_dark,
        alert_english: guard.alert_english,
        ..settings
    };
    let previous_autostart = is_autostart_enabled();
    let update_autostart = cloned.autostart_enabled != previous_autostart;
    if update_autostart {
        set_autostart(cloned.autostart_enabled)?;
    }
    if let Err(e) = state.persist_settings(&cloned) {
        if update_autostart {
            set_autostart(previous_autostart)
                .map_err(|rollback| format!("{e}，恢复开机自启失败：{rollback}"))?;
        }
        return Err(e);
    }
    let was_enabled = guard.watchdog_enabled;
    // Bump snooze generation WHILE STILL HOLDING `settings` lock so no queued earlier timer
    // check can observe `watchdog_enabled == true` with its stale generation.
    let resume_gen = if !was_enabled && cloned.watchdog_enabled {
        Some(state.force_end_snooze_generation())
    } else {
        None
    };
    *guard = cloned.clone();
    drop(guard);
    if !cloned.watchdog_enabled || !cloned.popup_alert_enabled {
        close_alert_window(&app, &state);
    }
    if let Some(gen) = resume_gen {
        dispatch_guard_resume_check(&app, &state, gen);
    } else {
        sync_tray_ui(&app, &state, None);
        let _ = app.emit("latch://state-changed", ());
    }
    Ok(cloned)
}

#[tauri::command]
fn snooze_watchdog(app: AppHandle, state: tauri::State<'_, Arc<AppState>>, minutes: u32) -> u64 {
    apply_global_snooze(&app, &state, minutes)
}

#[tauri::command]
fn get_watchdog_snooze_remaining(state: tauri::State<'_, Arc<AppState>>) -> u64 {
    state.snooze_remaining_secs()
}

#[tauri::command]
fn get_audit_log(state: tauri::State<'_, Arc<AppState>>) -> Result<Vec<AuditEvent>, String> {
    storage::read_audit(&state.audit_path())
}

#[tauri::command]
fn clear_audit_log(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    storage::clear_audit(&state.audit_path())
}

#[tauri::command]
fn get_storage_info(state: tauri::State<'_, Arc<AppState>>) -> StorageInfo {
    state.storage_info()
}

#[tauri::command]
fn set_custom_data_dir(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: Option<String>,
    migrate_existing: bool,
) -> Result<StorageInfo, String> {
    if state.storage_mode.read().unwrap().as_str() == "portable" {
        return Err("当前正处于便携模式（程序目录旁存在 data 文件夹），如需改用自定义目录请先移走该 data 文件夹".into());
    }

    let _write = state.profile_writes.lock().unwrap();
    let mut settings = state.settings.lock().unwrap();
    let old_dir = state.current_data_dir();
    let custom = path.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let new_mode = if custom.is_some() {
        "custom"
    } else {
        "default"
    };
    let new_dir = custom
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| state.default_data_dir.clone());
    let loaded = storage::prepare_data_dir(&old_dir, &new_dir, &settings, migrate_existing)?;
    write_json_atomic(
        &storage_pointer_path(&state.default_data_dir),
        &StoragePointer {
            custom_data_dir: custom,
        },
    )?;
    *state.data_dir.write().unwrap() = new_dir;
    *state.storage_mode.write().unwrap() = new_mode.to_owned();
    *settings = loaded;
    state.pauses.lock().unwrap().clear();
    drop(settings);
    drop(_write);
    reset_guard_context(&app, &state);
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    Ok(state.storage_info())
}

#[tauri::command]
fn get_pending_alert(state: tauri::State<'_, Arc<AppState>>) -> Option<PendingAlertPayload> {
    state.pending_alert.lock().unwrap().clone()
}

#[tauri::command]
fn dismiss_alert_window(app: AppHandle, state: tauri::State<'_, Arc<AppState>>) {
    close_alert_window(&app, &state);
}

#[tauri::command]
async fn alert_open_main(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    close_alert_window(&app, &state);
    show_or_recreate_main_window(&app);
    Ok(())
}

#[tauri::command]
async fn alert_restore_all(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    displayed: PendingAlertPayload,
) -> Result<Option<BatchApplyReport>, String> {
    if displayed.is_preview {
        finish_alert(&app, &state, &displayed);
        return Ok(None);
    }
    let st = state.inner().clone();
    let app_clone = app.clone();
    let original = displayed.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let targets = displayed.items.iter().map(|i| i.target.clone()).collect();
        execute_profile_restore(
            &app_clone,
            &st,
            &displayed.profile_id,
            true,
            Some(targets),
            RestoreReview::Alert(&displayed),
        )
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))??;

    finish_alert(&app, &state, &original);
    if report.ucpd_protected_count + report.failed_count + report.missing_target_count > 0 {
        send_system_toast(&app, "部分格式仍需处理", &report_summary(&report));
        show_or_recreate_main_window(&app);
    }
    Ok(Some(report))
}

#[tauri::command]
fn alert_keep_current(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    displayed: PendingAlertPayload,
) -> Result<(), String> {
    if displayed.is_preview {
        finish_alert(&app, &state, &displayed);
        return Ok(());
    }
    let write = state.profile_writes.lock().unwrap();
    let (path, mut profile) = state.load_profile(&displayed.profile_id)?;
    validate_alert(&state, &displayed, &profile)?;
    let mut cache = ProgIdMetaCache::default();
    for item in &displayed.items {
        let pid = item
            .actual_prog_id
            .as_deref()
            .ok_or("有格式尚未设置默认应用，请打开 Latch 逐项核对")?;
        check_rule_app(&mut cache, &item.target, pid)?;
        let name = item.actual_display_name.as_deref().unwrap_or(pid);
        update_default_rule(&mut profile, &item.target, pid, name);
    }
    profile.save_to_file(&path)?;
    drop(write);
    state
        .notified_drifts
        .lock()
        .unwrap()
        .retain(|(target, _)| !displayed.items.iter().any(|i| &i.target == target));
    finish_alert(&app, &state, &displayed);
    sync_tray_ui(&app, &state, None);
    let _ = app.emit("latch://state-changed", ());
    Ok(())
}

#[tauri::command]
fn set_alert_theme(app: AppHandle, dark: bool) {
    if let Some(win) = app.get_webview_window("alert") {
        if let Ok(handle) = win.hwnd() {
            apply_win11_alert_chrome(HWND(handle.0 as isize), dark);
        }
    }
}

#[tauri::command]
fn set_alert_preferences(
    state: tauri::State<'_, Arc<AppState>>,
    dark: Option<bool>,
    english: Option<bool>,
) -> Result<(), String> {
    let mut guard = state.settings.lock().unwrap();
    if guard.alert_dark != dark || guard.alert_english != english {
        let next = AppSettings {
            alert_dark: dark,
            alert_english: english,
            ..guard.clone()
        };
        state.persist_settings(&next)?;
        *guard = next;
    }
    Ok(())
}

#[tauri::command]
async fn preview_alert_popup(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    if state
        .pending_alert
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|p| !p.is_preview)
    {
        return Err("请先处理当前提醒".into());
    }
    show_or_update_alert_window(
        &app,
        &state,
        PendingAlertPayload {
            profile_id: "preview".into(),
            profile_name: "演示配置".into(),
            is_preview: true,
            items: vec![
                AlertDriftItem {
                    target: ".mp4".into(),
                    expected_prog_id: "PotPlayerMini64.mp4".into(),
                    expected_display_name: "PotPlayer".into(),
                    actual_prog_id: Some("QQMusic.mp4".into()),
                    actual_executable_missing: false,
                    actual_display_name: Some("QQ 音乐".into()),
                    likely_ucpd_protected: false,
                    deeplink_uri: "ms-settings:defaultapps".into(),
                },
                AlertDriftItem {
                    target: ".png".into(),
                    expected_prog_id: "Photos".into(),
                    expected_display_name: "照片查看器".into(),
                    actual_prog_id: Some("WPS.PIC.png".into()),
                    actual_executable_missing: false,
                    actual_display_name: Some("WPS 图片".into()),
                    likely_ucpd_protected: false,
                    deeplink_uri: "ms-settings:defaultapps".into(),
                },
            ],
        },
    );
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
            None,
        )
    })
    .await
    .map_err(|e| format!("task join failed: {e}"))?
}

pub fn run() {
    updater::handle_post_update_startup();
    let start_minimized = std::env::args().any(|a| a == "--minimized");
    let default_dir = default_data_dir();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let portable_dir = exe_dir
        .as_deref()
        .map(|d| d.join("data"))
        .unwrap_or_else(|| default_dir.join("data"));
    let (storage_mode, active_dir, mut initial_settings, settings_error) =
        match resolve_startup_storage(exe_dir.as_deref(), &default_dir) {
            Ok((mode, dir)) => {
                match storage::read_optional::<AppSettings>(&dir.join("settings.json")) {
                    Ok(saved) => (mode, dir, saved.unwrap_or_default(), None),
                    Err(e) => (mode, dir, AppSettings::default(), Some(e)),
                }
            }
            // Never start a different profile's automatic guard after a damaged directory pointer.
            Err(e) => (
                "default".into(),
                default_dir.clone(),
                AppSettings::default(),
                Some(format!("无法确认配置目录，未启用保护。请重新选择目录。{e}")),
            ),
        };
    initial_settings.autostart_enabled = is_autostart_enabled();

    let shared_state = Arc::new(AppState {
        default_data_dir: default_dir,
        portable_data_dir: portable_dir,
        data_dir: RwLock::new(active_dir),
        storage_mode: RwLock::new(storage_mode),
        settings: Mutex::new(initial_settings),
        ..AppState::default()
    });

    let state_for_icons = shared_state.clone();
    let state_for_setup = shared_state.clone();
    let state_for_win = shared_state.clone();
    let state_for_run = shared_state.clone();

    // A sign-in launch has no main window to close and must not load WebView2.
    // Keep its configuration available for the first explicit open from the tray.
    let mut context = tauri::generate_context!();
    for window in &mut context.config_mut().app.windows {
        if window.label == "main" {
            window.transparent = main_window::supports_backdrop();
            if start_minimized {
                window.create = false;
            }
        }
    }

    let app = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("latch-icon", move |_ctx, req, responder| {
            icons::handle_icon_protocol(state_for_icons.clone(), req, responder);
        })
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
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Finished
            {
                main_window::fit_work_area(&webview.window());
            }
        })
        .invoke_handler(tauri::generate_handler![
            main_window::set_main_glass,
            snap::position_maximize_button,
            get_system_env,
            scan_associations,
            workspace::scan_workspace,
            workspace::refresh_workspace,
            workspace::workspace_preview,
            inspect_target,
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
            set_targets_guard_mode,
            save_profile,
            upsert_rule_in_profile,
            remove_rule_from_profile,
            delete_profile,
            set_active_profile,
            diff_profile_by_id,
            dismiss_pending,
            pauses::set_target_paused,
            guard_actions::dismiss_guard_actions,
            apply_profile_by_id,
            get_canonical_profile_by_id,
            read_profile_preview,
            merge_profile_rules,
            import_profile_file,
            export_profile_file,
            export_dism_xml_file,
            scan_stale_open_with_entries,
            clean_stale_open_with_entries,
            history::capture_install_backup,
            history::keep_detected_defaults,
            history::list_all_snapshots,
            history::get_snapshot_storage_stats,
            history::toggle_snapshot_pinned,
            history::delete_snapshot_backup,
            history::delete_cleanup_backup,
            history::prune_old_snapshots,
            history::snapshot_entries,
            history::preview_snapshot_file,
            history::rollback_snapshot_file,
            history::undo_profile_rules,
            history::list_cleanup_history,
            history::preview_cleanup_backup,
            history::undo_cleanup_backup,
            health::scan_config_health,
            health::quarantine_health_file,
            health::restore_canonical_profile_name,
            health::clear_dangling_active_profile,
            health::list_missing_rules_for_profile,
            health::repair_missing_profile_rules,
            health::relocate_portable_app,
            health::open_data_dir,
            updater::check_for_updates,
            updater::get_update_status,
            updater::cancel_update_download,
            updater::download_and_install_update,
            list_custom_portable_apps,
            register_custom_portable_app,
            unregister_custom_portable_app,
            open_settings_deeplink,
            get_app_version,
            open_release_page,
            get_app_settings,
            update_app_settings,
            snooze_watchdog,
            get_watchdog_snooze_remaining,
            get_audit_log,
            clear_audit_log,
            get_storage_info,
            set_custom_data_dir,
            get_pending_alert,
            dismiss_alert_window,
            alert_open_main,
            alert_restore_all,
            alert_keep_current,
            set_alert_theme,
            set_alert_preferences,
            preview_alert_popup,
            trigger_watchdog_check_now,
        ])
        .setup(move |app| {
            if let Some(e) = &settings_error {
                send_system_toast(app.handle(), "读取设置失败，原文件已保留", e);
            }
            // Build system tray icon & dynamic profile menu
            let menu = build_tray_menu(app.handle(), &state_for_setup)?;
            let tray_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
            let state_menu = state_for_setup.clone();

            TrayIconBuilder::with_id("main-tray")
                .icon(tray_icon)
                .tooltip("Latch")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    // Refresh the countdown on hover without keeping a timer alive in the tray.
                    if matches!(event, TrayIconEvent::Enter { .. }) {
                        let state = tray.app_handle().state::<Arc<AppState>>();
                        if state.menu_snooze_minutes.load(Ordering::Relaxed)
                            != state.snooze_remaining_secs().div_ceil(60)
                        {
                            sync_tray_ui(tray.app_handle(), &state, None);
                        }
                    }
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
                            background_check(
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
                            let active_id =
                                st_bg.settings.lock().unwrap().active_profile_id.clone();
                            let Some(id) = active_id else {
                                send_system_toast(
                                    &app_bg,
                                    "尚未启用配置",
                                    "请打开 Latch，在左上角选择或新建配置",
                                );
                                return;
                            };
                            match execute_profile_restore(
                                &app_bg,
                                &st_bg,
                                &id,
                                true,
                                None,
                                RestoreReview::Tray,
                            ) {
                                Ok(rep) => send_system_toast(
                                    &app_bg,
                                    &format!("按「{}」更改默认应用的结果", rep.profile_name),
                                    &report_summary(&rep),
                                ),
                                Err(e) => send_system_toast(&app_bg, "无法按配置更改默认应用", &e),
                            }
                        });
                    }
                    "toggle_guard" => {
                        let mut s = state_menu.settings.lock().unwrap();
                        let next = AppSettings {
                            watchdog_enabled: !s.watchdog_enabled,
                            ..s.clone()
                        };
                        let enabled = next.watchdog_enabled;
                        if let Err(e) = state_menu.persist_settings(&next) {
                            drop(s);
                            send_system_toast(app, "无法保存后台保护设置", &e);
                            return;
                        }
                        let resume_gen = if enabled {
                            Some(state_menu.force_end_snooze_generation())
                        } else {
                            None
                        };
                        *s = next;
                        drop(s);
                        if let Some(gen) = resume_gen {
                            dispatch_guard_resume_check(app, &state_menu, gen);
                        } else {
                            close_alert_window(app, &state_menu);
                            sync_tray_ui(app, &state_menu, None);
                            let _ = app.emit("latch://state-changed", ());
                        }
                        send_system_toast(
                            app,
                            if enabled {
                                "后台保护已开启"
                            } else {
                                "后台保护已关闭"
                            },
                            if enabled {
                                "启用配置后，Latch 会按规则处理默认应用的变化"
                            } else {
                                "不再自动记录差异、提醒或改回默认应用"
                            },
                        );
                    }
                    "snooze_15" => {
                        if toggle_global_snooze_15(app, &state_menu) {
                            send_system_toast(
                                app,
                                "已暂停后台保护 15 分钟",
                                "暂停期间不会自动记录差异、提醒或改回默认应用",
                            );
                        } else {
                            send_system_toast(app, "已结束临时暂停", "后台保护按当前设置运行");
                        }
                    }
                    "quit" => {
                        state_menu.explicit_quit.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    other => {
                        if let Some(target_profile) = parse_tray_profile_menu_id(other) {
                            let app_bg = app.clone();
                            let st_bg = state_menu.clone();
                            let next_id = target_profile.map(|s| s.to_string());
                            std::thread::spawn(move || {
                                if let Err(e) = st_bg.activate_profile(next_id.clone()) {
                                    send_system_toast(&app_bg, "无法切换配置", &e);
                                    return;
                                }
                                reset_guard_context(&app_bg, &st_bg);

                                if next_id.is_some() {
                                    sync_tray_ui(&app_bg, &st_bg, None);
                                    background_check(
                                        &app_bg,
                                        &st_bg,
                                        WatchdogTrigger::Manual {
                                            notify_when_clean: true,
                                        },
                                    );
                                } else {
                                    sync_tray_ui(&app_bg, &st_bg, Some(0));
                                    send_system_toast(
                                        &app_bg,
                                        "已停用配置",
                                        "暂不监控默认应用变更",
                                    );
                                    let _ = app_bg.emit("latch://state-changed", ());
                                }
                            });
                        }
                    }
                })
                .build(app)?;

            sync_tray_tooltip(app.handle(), &state_for_setup, None);

            // Start zero-polling RegNotifyChangeKeyValue watchers for FileExts & UrlAssociations
            let mut watchers = Vec::new();
            for subkey in [
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
                r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations",
            ] {
                let app_w = app.handle().clone();
                let st_w = state_for_setup.clone();
                match RegistryWatcher::start_hkcu(subkey, Duration::from_millis(250), move || {
                    handle_registry_change(&app_w, &st_w);
                }) {
                    Ok(w) => watchers.push(w),
                    Err(e) => send_system_toast(
                        app.handle(),
                        "无法监控默认应用的变化",
                        &format!("请在 Latch 中手动核对。{e}"),
                    ),
                }
            }
            *state_for_setup._watchers.lock().unwrap() = watchers;

            // Run a single initial check shortly after launch so tampering that happened while
            // Latch was closed (or during Windows updates/reboots) is detected immediately.
            let app_boot = app.handle().clone();
            let st_boot = state_for_setup.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1500));
                background_check(&app_boot, &st_boot, WatchdogTrigger::BootCheck);
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::ScaleFactorChanged { .. } => main_window::fit_work_area(window),
                    WindowEvent::Focused(false) => {
                        state_for_win
                            .window_was_unfocused
                            .store(true, Ordering::SeqCst);
                    }
                    WindowEvent::Focused(true) => {
                        memory::resume_main_webview(window.app_handle(), &state_for_win);
                        if state_for_win
                            .window_was_unfocused
                            .swap(false, Ordering::SeqCst)
                        {
                            let _ = window.app_handle().emit("latch://window-focused", ());
                        }
                    }
                    WindowEvent::Resized(_) => {
                        if window.is_minimized().unwrap_or(false) {
                            memory::schedule_minimize_suspend(window.app_handle(), &state_for_win);
                        } else {
                            memory::resume_main_webview(window.app_handle(), &state_for_win);
                        }
                    }
                    WindowEvent::Destroyed => {
                        state_for_win
                            .window_was_unfocused
                            .store(false, Ordering::SeqCst);
                        state_for_win.suspend.reset_on_destroy();
                        state_for_win.icons.clear_png_cache();
                    }
                    WindowEvent::CloseRequested { .. } => {
                        // Only a user closing the main window should honor the quit-on-close
                        // preference. An expiring notification must never stop the watcher.
                        if !state_for_win.settings.lock().unwrap().close_to_tray {
                            state_for_win.explicit_quit.store(true, Ordering::SeqCst);
                            window.app_handle().exit(0);
                        }
                    }
                    _ => {}
                }
            }
        })
        .build(context)
        .expect("error while building Latch Tauri application");

    app.run(move |_app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let explicit = state_for_run.explicit_quit.load(Ordering::SeqCst);
            if !explicit {
                api.prevent_exit();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alert_rechecks_the_visible_payload_guard_and_current_default() {
        let state = AppState::default();
        let mut profile = AssocProfile::new("test", "Test");
        let target = ".latch_nonexistent_ext";
        let expected = "Latch.Sample.App";
        let item = AlertDriftItem {
            target: target.into(),
            expected_prog_id: expected.into(),
            expected_display_name: "Sample".into(),
            actual_prog_id: query_current_default(target).unwrap(),
            actual_executable_missing: false,
            actual_display_name: None,
            likely_ucpd_protected: false,
            deeplink_uri: "ms-settings:defaultapps".into(),
        };
        let mut displayed = PendingAlertPayload {
            profile_id: profile.id.clone(),
            profile_name: profile.name.clone(),
            is_preview: false,
            items: vec![item],
        };
        state.settings.lock().unwrap().active_profile_id = Some(profile.id.clone());
        *state.pending_alert.lock().unwrap() = Some(displayed.clone());
        assert!(validate_alert(&state, &displayed, &profile).is_err());
        update_default_rule(&mut profile, target, expected, "Sample");
        validate_alert(&state, &displayed, &profile).unwrap();
        state.set_snooze_minutes(15);
        assert!(validate_alert(&state, &displayed, &profile).is_err());
        state.set_snooze_minutes(0);
        displayed.items[0].actual_prog_id = Some("Another.Sample.App".into());
        assert!(validate_alert(&state, &displayed, &profile)
            .unwrap_err()
            .contains("提醒已更新"));
        *state.pending_alert.lock().unwrap() = Some(displayed.clone());
        assert!(validate_alert(&state, &displayed, &profile)
            .unwrap_err()
            .contains("已变化"));
    }

    #[test]
    fn report_summary_separates_changes_from_unconfirmed_results() {
        let mut report = BatchApplyReport {
            profile_name: "Office".into(),
            dry_run: false,
            snapshot_path: None,
            profile_sync_error: None,
            applied_count: 2,
            skipped_matched_count: 0,
            ucpd_protected_count: 1,
            missing_target_count: 0,
            failed_count: 1,
            items: Vec::new(),
        };
        assert_eq!(
            report_summary(&report),
            "2 项已更改，1 项需在 Windows 设置中确认，1 项未确认生效"
        );
        report.applied_count = 0;
        report.ucpd_protected_count = 0;
        report.failed_count = 0;
        assert_eq!(report_summary(&report), "没有需要更改的默认应用");
    }

    #[test]
    fn test_parse_tray_profile_menu_id() {
        assert_eq!(
            parse_tray_profile_menu_id("profile:daily"),
            Some(Some("daily"))
        );
        assert_eq!(parse_tray_profile_menu_id("profile:__none__"), Some(None));
        assert_eq!(parse_tray_profile_menu_id("profile:"), None);
        assert_eq!(parse_tray_profile_menu_id("open"), None);
    }

    #[test]
    fn test_build_summary_custom_extension_is_safe() {
        let s = build_summary("  .LATCH_NONEXISTENT_EXT  ").unwrap();
        assert_eq!(s.target, ".latch_nonexistent_ext");
        assert_eq!(s.category, AssocCategory::Other);
        assert!(!s.is_protocol);
    }

    #[test]
    fn test_app_settings_backwards_compat_popup_default_true() {
        let legacy = r#"{"active_profile_id":null,"close_to_tray":true,"watchdog_enabled":true,"autostart_enabled":false}"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("parse legacy settings");
        assert!(parsed.popup_alert_enabled);
        assert!(!parsed.auto_check_updates);
        assert_eq!(parsed.snapshot_retention_mode, "unlimited");
        assert!(parsed.skipped_update_version.is_none());
        assert!(parsed.last_update_check_at.is_none());
    }

    #[test]
    fn test_resolve_startup_storage_precedence() {
        let base = std::env::temp_dir().join(format!("latch-storage-test-{}", utc_now_compact()));
        let exe_dir = base.join("bin");
        let default_dir = base.join("local");
        let custom_dir = base.join("onedrive");
        std::fs::create_dir_all(&exe_dir).unwrap();
        std::fs::create_dir_all(&default_dir).unwrap();

        // 1. Default mode when no portable dir and no storage.json
        let (mode, dir) = resolve_startup_storage(Some(&exe_dir), &default_dir).unwrap();
        assert_eq!(mode, "default");
        assert_eq!(dir, default_dir);

        // 2. Custom mode via storage.json
        let ptr = StoragePointer {
            custom_data_dir: Some(custom_dir.to_string_lossy().to_string()),
        };
        std::fs::write(
            storage_pointer_path(&default_dir),
            serde_json::to_string(&ptr).unwrap(),
        )
        .unwrap();
        let (mode, dir) = resolve_startup_storage(Some(&exe_dir), &default_dir).unwrap();
        assert_eq!(mode, "custom");
        assert_eq!(dir, custom_dir);

        std::fs::write(storage_pointer_path(&default_dir), b"{").unwrap();
        assert!(resolve_startup_storage(Some(&exe_dir), &default_dir).is_err());

        // 3. Portable mode overrides even a damaged storage pointer.
        let portable_dir = exe_dir.join("data");
        std::fs::create_dir_all(&portable_dir).unwrap();
        let (mode, dir) = resolve_startup_storage(Some(&exe_dir), &default_dir).unwrap();
        assert_eq!(mode, "portable");
        assert_eq!(dir, portable_dir);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_alert_window_stays_compact_lightweight() {
        let (w1, h1) = alert_window_size(1);
        let (w3, h3) = alert_window_size(5);
        assert!(w1 <= 296.0 && w3 <= 296.0);
        assert!(h1 <= 64.0 && h3 <= 64.0);
    }

    #[test]
    fn test_audit_event_backwards_compat_old_json() {
        let legacy = r#"{
            "id": "ev-1",
            "timestamp": "2026-12-22T11:32:18Z",
            "kind": "drifted",
            "target": ".mp4",
            "detail": "期望 PotPlayer，当前为 QQ 音乐"
        }"#;
        let ev: AuditEvent = serde_json::from_str(legacy).unwrap();
        assert_eq!(ev.target, ".mp4");
        assert!(ev.expected_app.is_none());
        assert!(ev.actual_app.is_none());
        assert!(ev.source_clue.is_none());
        assert!(ev.observation.is_none());
    }

    #[test]
    fn observations_record_both_clues_without_assigning_cause() {
        let names = HashSet::from(["player.exe".to_owned()]);
        let observed = observe_drift(
            WatchdogTrigger::RegistryChange,
            Some(r"C:\Apps\Player.exe"),
            &names,
            true,
        );
        assert_eq!(observed.detected_via, "change");
        assert!(observed.same_name_process);
        assert!(observed.file_modified_within_30m);
        let unknown = observe_drift(WatchdogTrigger::BootCheck, None, &names, false);
        assert_eq!(unknown.detected_via, "startup");
        assert!(!unknown.same_name_process);
        assert!(!unknown.file_modified_within_30m);
        let manual = observe_drift(
            WatchdogTrigger::Manual {
                notify_when_clean: false,
            },
            Some(r"C:\Apps\Different.exe"),
            &names,
            false,
        );
        assert_eq!(manual.detected_via, "manual");
        assert!(!manual.same_name_process);
    }

    #[test]
    fn test_validate_release_url_whitelist() {
        assert!(
            validate_release_url("https://github.com/DrFanghaiz/latch/releases/latest").is_ok()
        );
        assert!(
            validate_release_url("https://github.com/DrFanghaiz/latch/releases/tag/v0.4.0").is_ok()
        );
        assert!(validate_release_url("https://evil.example/latch/releases").is_err());
        assert!(validate_release_url("javascript:alert(1)").is_err());
        assert!(validate_release_url(
            "https://github.com/DrFanghaiz/latch/releases/latest \"foo\""
        )
        .is_err());
    }

    #[test]
    fn test_global_snooze_generation_and_expiry_consumption() {
        let state = AppState::default();
        let (secs1, gen1, until1, was1) = state.set_snooze_with_meta(15);
        assert_eq!(secs1, 900);
        assert!(until1.is_some());
        assert!(!was1);
        assert!(state.snooze_remaining_secs() > 0);

        // Superseding with a new snooze invalidates the earlier timer generation.
        let (_, gen2, _, was2) = state.set_snooze_with_meta(15);
        assert!(was2);
        assert_ne!(gen1, gen2);
        assert!(!state.consume_snooze_expiry(gen1));

        // Simulating a tray hover right at deadline: clearing `until` must NOT swallow expiry consumption.
        state.snoozed_until.lock().unwrap().until = Some(Instant::now() - Duration::from_secs(1));
        assert_eq!(state.snooze_remaining_secs(), 0);
        assert!(state.consume_snooze_expiry(gen2));
        // Second consumption is a no-op.
        assert!(!state.consume_snooze_expiry(gen2));

        // Manual resume cancels pending expiry and reports `was_snoozed == true`.
        let (_, gen3, _, _) = state.set_snooze_with_meta(15);
        assert!(state.is_snooze_generation_current(gen3));
        let (secs_end, gen4, until_end, was_end) = state.set_snooze_with_meta(0);
        assert_eq!(secs_end, 0);
        assert!(until_end.is_none());
        assert!(was_end);
        assert!(!state.consume_snooze_expiry(gen3));
        assert!(!state.is_snooze_generation_current(gen3));
        assert!(state.is_snooze_generation_current(gen4));

        // Redundant manual resume (already ended or timer already expired) must NOT advance
        // generation, so an in-flight resume check for `gen4` is never cancelled.
        let (_, gen4_repeat, _, was_repeat) = state.set_snooze_with_meta(0);
        assert!(!was_repeat);
        assert_eq!(gen4_repeat, gen4);
        assert!(state.is_snooze_generation_current(gen4));

        // Re-enabling guard forces a new generation even when not snoozed.
        let gen5 = state.force_end_snooze_generation();
        assert_ne!(gen5, gen4);
        assert!(!state.is_snooze_generation_current(gen4));
        assert!(state.is_snooze_generation_current(gen5));
    }

    #[test]
    fn test_autostart_matches_exe_path_accurately() {
        let exe = Path::new(r"C:\Apps\Latch\latch.exe");
        assert!(autostart_matches_exe(
            r#""C:\Apps\Latch\latch.exe" --minimized"#,
            exe
        ));
        assert!(autostart_matches_exe(
            r#""c:\apps\latch\LATCH.EXE" --minimized"#,
            exe
        ));
        assert!(!autostart_matches_exe(
            r#""D:\OldFolder\latch.exe" --minimized"#,
            exe
        ));
        assert!(!autostart_matches_exe("", exe));
        assert!(!autostart_matches_exe("not-a-valid-exe", exe));
    }

    #[test]
    fn test_load_canonical_profile_optional_ignores_conflict_copies() {
        let dir = std::env::temp_dir().join(format!(
            "latch-canonical-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        // Only a conflict copy exists (no canonical `work.json`) -> MUST return Ok(None)
        let mut work = AssocProfile::new("work", "Daily Work");
        work.save_to_file(&dir.join("work-DESKTOP-PC2.json"))
            .unwrap();
        assert!(load_canonical_profile_optional(&dir, "work")
            .unwrap()
            .is_none());

        // Canonical `work.json` exists with matching ID -> returns Ok(Some)
        work.save_to_file(&dir.join("work.json")).unwrap();
        let loaded = load_canonical_profile_optional(&dir, "work")
            .unwrap()
            .unwrap();
        assert_eq!(loaded.id, "work");

        // Canonical filename containing a mismatched ID -> returns Err
        let mut other = AssocProfile::new("other", "Other");
        other.save_to_file(&dir.join("work.json")).unwrap();
        assert!(load_canonical_profile_optional(&dir, "work").is_err());

        // Corrupted canonical file -> returns Err
        std::fs::write(dir.join("work.json"), b"{bad").unwrap();
        assert!(load_canonical_profile_optional(&dir, "work").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
