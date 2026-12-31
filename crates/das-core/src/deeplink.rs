//! Resolve Windows 11 `ms-settings:defaultapps` Deep Link URIs from a ProgId.
//!
//! Supported query parameters (Windows 11 21H2+ April 2023 update and later):
//! - `ms-settings:defaultapps?registeredAUMID=<AUMID>` (UWP / MSIX packaged apps, must contain `!`)
//! - `ms-settings:defaultapps?registeredAppUser=<Name>` (HKCU\Software\RegisteredApplications)
//! - `ms-settings:defaultapps?registeredAppMachine=<Name>` (HKLM\Software\RegisteredApplications)

use crate::assoc::resolve_prog_id_executable;
use crate::reg::{query_string, RegKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use windows::Win32::System::Registry::{
    HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum DeepLinkKind {
    RegisteredAumid(String),
    RegisteredAppUser(String),
    RegisteredAppMachine(String),
    GenericSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeepLinkResult {
    pub kind: DeepLinkKind,
    pub uri: String,
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Only returns genuine MSIX / UWP package AUMIDs (which contain `!`, e.g. `PkgFamily!App`).
/// Desktop Win32 apps like Chrome set `AppUserModelID = "Chrome"` for taskbar grouping, which
/// is NOT valid for `registeredAUMID` and must instead resolve via `RegisteredApplications`.
fn find_packaged_aumid_from_prog_id(prog_id: &str) -> Option<String> {
    let candidates = [
        (
            HKEY_CURRENT_USER,
            format!(r"Software\Classes\{prog_id}\Application"),
        ),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\Application")),
        (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}")),
        (HKEY_CLASSES_ROOT, prog_id.to_string()),
    ];
    for (root, path) in candidates {
        for val_name in ["AppUserModelID", "AppUserModelId"] {
            if let Ok(aumid) = query_string(root, &path, val_name) {
                if aumid.contains('!') {
                    return Some(aumid);
                }
            }
        }
    }
    None
}

fn strip_ksobak_suffix(prog_id: &str) -> Option<&str> {
    let lower = prog_id.to_ascii_lowercase();
    if lower.ends_with(".ksobak") && prog_id.len() > ".ksobak".len() {
        Some(&prog_id[..prog_id.len() - ".ksobak".len()])
    } else {
        None
    }
}

fn exe_file_name_lower(path: &str) -> Option<String> {
    Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
}

/// Checks if a RegisteredApplications entry's name/capabilities conflict with the target executable
/// (e.g., WPS hijacking `PowerPoint.Show.12` so `PowerPoint.Show.12` points to `wps.exe`, not `POWERPNT.EXE`).
fn registered_app_conflicts_with_exe(app_name: &str, target_exe: Option<&str>) -> bool {
    let Some(exe) = target_exe else {
        return false;
    };
    let exe_l = exe.to_ascii_lowercase();
    let app_l = app_name.to_ascii_lowercase();
    let is_ms_office_reg = app_l.starts_with("word.application")
        || app_l.starts_with("excel.application")
        || app_l.starts_with("powerpoint.application");
    let is_ms_office_exe = exe_l.contains("winword.exe")
        || exe_l.contains("excel.exe")
        || exe_l.contains("powerpnt.exe");
    is_ms_office_reg && !is_ms_office_exe
}

fn search_registered_apps_by_prog_id(
    root: HKEY,
    prog_id: &str,
    assoc: Option<&str>,
    target_exe: Option<&str>,
) -> Option<String> {
    let reg_apps = RegKey::open_read_any_view(root, r"Software\RegisteredApplications").ok()?;
    let entries = reg_apps.enum_string_values();

    for (app_name, caps_path) in &entries {
        if app_name.starts_with("AppX") {
            continue;
        }
        if registered_app_conflicts_with_exe(app_name, target_exe) {
            continue;
        }
        for sub in ["FileAssociations", "URLAssociations"] {
            let full = format!(r"{caps_path}\{sub}");
            if let Ok(k) = RegKey::open_read_any_view(root, &full) {
                for (key_assoc, val_prog_id) in k.enum_string_values() {
                    if val_prog_id.eq_ignore_ascii_case(prog_id) {
                        if let Some(target) = assoc {
                            if key_assoc.eq_ignore_ascii_case(target) {
                                return Some(app_name.clone());
                            }
                        } else {
                            return Some(app_name.clone());
                        }
                    }
                }
            }
        }
    }

    if assoc.is_some() {
        return search_registered_apps_by_prog_id(root, prog_id, None, target_exe);
    }
    None
}

/// Fallback: match a RegisteredApplications entry whose icon or any registered ProgId shares the
/// exact same executable path (handles WPS-hijacked Office ProgIds and `.ksobak` backups cleanly).
fn search_registered_apps_by_exe(root: HKEY, target_exe: &str) -> Option<String> {
    let target_exe_l = target_exe.trim().to_ascii_lowercase();
    let target_name_l = exe_file_name_lower(target_exe);
    let reg_apps = RegKey::open_read_any_view(root, r"Software\RegisteredApplications").ok()?;

    let mut name_fallback: Option<String> = None;

    for (app_name, caps_path) in reg_apps.enum_string_values() {
        if app_name.starts_with("AppX") {
            continue;
        }
        if registered_app_conflicts_with_exe(&app_name, Some(target_exe)) {
            continue;
        }
        if let Ok(cap_key) = RegKey::open_read_any_view(root, &caps_path) {
            if let Ok(icon) = cap_key.query_string("ApplicationIcon") {
                let icon_l = icon.to_ascii_lowercase();
                if icon_l.contains(&target_exe_l) {
                    return Some(app_name);
                }
            }
        }
        for sub in ["FileAssociations", "URLAssociations"] {
            let full = format!(r"{caps_path}\{sub}");
            if let Ok(k) = RegKey::open_read_any_view(root, &full) {
                for (_, val_prog_id) in k.enum_string_values().into_iter().take(48) {
                    if let Some(cand_exe) = resolve_prog_id_executable(&val_prog_id) {
                        let cand_l = cand_exe.trim().to_ascii_lowercase();
                        if cand_l == target_exe_l {
                            return Some(app_name);
                        }
                        if name_fallback.is_none()
                            && target_name_l.is_some()
                            && exe_file_name_lower(&cand_exe) == target_name_l
                        {
                            name_fallback = Some(app_name.clone());
                        }
                    }
                }
            }
        }
    }

    name_fallback
}

pub fn resolve_settings_deeplink(prog_id: &str, assoc: Option<&str>) -> DeepLinkResult {
    if prog_id.trim().is_empty() {
        return DeepLinkResult {
            kind: DeepLinkKind::GenericSettings,
            uri: "ms-settings:defaultapps".to_string(),
        };
    }

    // 1. Packaged MSIX / UWP apps (valid AUMID with `!`)
    if let Some(aumid) = find_packaged_aumid_from_prog_id(prog_id) {
        let uri = format!(
            "ms-settings:defaultapps?registeredAUMID={}",
            percent_encode(&aumid)
        );
        return DeepLinkResult {
            kind: DeepLinkKind::RegisteredAumid(aumid),
            uri,
        };
    }

    let target_exe = resolve_prog_id_executable(prog_id);
    let mut lookup_prog_ids = vec![prog_id];
    if let Some(stripped) = strip_ksobak_suffix(prog_id) {
        lookup_prog_ids.push(stripped);
    }

    // 2. Per-user registered Win32 apps (direct + .ksobak stripped)
    for pid in &lookup_prog_ids {
        if let Some(app_name) =
            search_registered_apps_by_prog_id(HKEY_CURRENT_USER, pid, assoc, target_exe.as_deref())
        {
            let uri = format!(
                "ms-settings:defaultapps?registeredAppUser={}",
                percent_encode(&app_name)
            );
            return DeepLinkResult {
                kind: DeepLinkKind::RegisteredAppUser(app_name),
                uri,
            };
        }
    }

    // 3. Per-machine registered Win32 apps (supports both 64-bit and WOW6432Node capabilities)
    for pid in &lookup_prog_ids {
        if let Some(app_name) =
            search_registered_apps_by_prog_id(HKEY_LOCAL_MACHINE, pid, assoc, target_exe.as_deref())
        {
            let uri = format!(
                "ms-settings:defaultapps?registeredAppMachine={}",
                percent_encode(&app_name)
            );
            return DeepLinkResult {
                kind: DeepLinkKind::RegisteredAppMachine(app_name),
                uri,
            };
        }
    }

    // 4. Executable-based fallback (handles WPS-hijacked Office ProgIds -> WPS Office, etc.)
    if let Some(exe) = &target_exe {
        if let Some(app_name) = search_registered_apps_by_exe(HKEY_CURRENT_USER, exe) {
            let uri = format!(
                "ms-settings:defaultapps?registeredAppUser={}",
                percent_encode(&app_name)
            );
            return DeepLinkResult {
                kind: DeepLinkKind::RegisteredAppUser(app_name),
                uri,
            };
        }
        if let Some(app_name) = search_registered_apps_by_exe(HKEY_LOCAL_MACHINE, exe) {
            let uri = format!(
                "ms-settings:defaultapps?registeredAppMachine={}",
                percent_encode(&app_name)
            );
            return DeepLinkResult {
                kind: DeepLinkKind::RegisteredAppMachine(app_name),
                uri,
            };
        }
    }

    // 5. Generic fallback
    DeepLinkResult {
        kind: DeepLinkKind::GenericSettings,
        uri: "ms-settings:defaultapps".to_string(),
    }
}

#[derive(Debug, Clone)]
struct IndexedAppCaps {
    app_name: String,
    caps_path: String,
    icon_lower: Option<Option<String>>,
    sample_prog_ids: Vec<String>,
}

#[derive(Debug, Default)]
struct ScopeDeepLinkIndex {
    /// prog_id_lower -> ordered list of (assoc_lower, app_name)
    by_prog_id: HashMap<String, Vec<(String, String)>>,
    apps: Vec<IndexedAppCaps>,
}

impl ScopeDeepLinkIndex {
    fn build(root: HKEY) -> Self {
        let mut by_prog_id: HashMap<String, Vec<(String, String)>> = HashMap::new();
        let mut apps = Vec::new();
        let Ok(reg_apps) = RegKey::open_read_any_view(root, r"Software\RegisteredApplications")
        else {
            return Self::default();
        };

        for (app_name, caps_path) in reg_apps.enum_string_values() {
            if app_name.starts_with("AppX") {
                continue;
            }
            let mut sample_prog_ids = Vec::new();
            let mut seen_sample_pids = std::collections::HashSet::new();
            for sub in ["FileAssociations", "URLAssociations"] {
                let full = format!(r"{caps_path}\{sub}");
                if let Ok(k) = RegKey::open_read_any_view(root, &full) {
                    let mut sub_count = 0usize;
                    for (key_assoc, val_prog_id) in k.enum_string_values() {
                        if val_prog_id.is_empty() {
                            continue;
                        }
                        let pid_lower = val_prog_id.to_ascii_lowercase();
                        if sub_count < 48 && seen_sample_pids.insert(pid_lower.clone()) {
                            sample_prog_ids.push(val_prog_id.clone());
                            sub_count += 1;
                        }
                        by_prog_id
                            .entry(pid_lower)
                            .or_default()
                            .push((key_assoc.to_ascii_lowercase(), app_name.clone()));
                    }
                }
            }
            apps.push(IndexedAppCaps {
                app_name,
                caps_path,
                icon_lower: None,
                sample_prog_ids,
            });
        }

        Self { by_prog_id, apps }
    }

    fn search_by_prog_id(
        &self,
        prog_id: &str,
        assoc: Option<&str>,
        target_exe: Option<&str>,
    ) -> Option<String> {
        let key = prog_id.to_ascii_lowercase();
        let entries = self.by_prog_id.get(&key)?;

        if let Some(target) = assoc {
            let target_lower = target.to_ascii_lowercase();
            for (key_assoc, app_name) in entries {
                if key_assoc == &target_lower
                    && !registered_app_conflicts_with_exe(app_name, target_exe)
                {
                    return Some(app_name.clone());
                }
            }
        }

        for (_, app_name) in entries {
            if !registered_app_conflicts_with_exe(app_name, target_exe) {
                return Some(app_name.clone());
            }
        }
        None
    }

    fn search_by_exe(
        &mut self,
        root: HKEY,
        target_exe: &str,
        exe_cache: &mut HashMap<String, Option<String>>,
    ) -> Option<String> {
        let target_exe_l = target_exe.trim().to_ascii_lowercase();
        let target_name_l = exe_file_name_lower(target_exe);
        let mut name_fallback: Option<String> = None;

        for app in &mut self.apps {
            if registered_app_conflicts_with_exe(&app.app_name, Some(target_exe)) {
                continue;
            }
            let icon_lower = app.icon_lower.get_or_insert_with(|| {
                RegKey::open_read_any_view(root, &app.caps_path)
                    .ok()
                    .and_then(|k| k.query_string("ApplicationIcon").ok())
                    .map(|s| s.to_ascii_lowercase())
            });
            if let Some(icon_l) = icon_lower.as_deref() {
                if icon_l.contains(&target_exe_l) {
                    return Some(app.app_name.clone());
                }
            }

            for val_prog_id in &app.sample_prog_ids {
                let pid_key = val_prog_id.to_ascii_lowercase();
                let cand_exe = exe_cache
                    .entry(pid_key)
                    .or_insert_with(|| resolve_prog_id_executable(val_prog_id));
                if let Some(cand_exe) = cand_exe.as_deref() {
                    let cand_l = cand_exe.trim().to_ascii_lowercase();
                    if cand_l == target_exe_l {
                        return Some(app.app_name.clone());
                    }
                    if name_fallback.is_none()
                        && target_name_l.is_some()
                        && exe_file_name_lower(cand_exe) == target_name_l
                    {
                        name_fallback = Some(app.app_name.clone());
                    }
                }
            }
        }

        name_fallback
    }
}

/// Per-batch index of HKCU/HKLM `RegisteredApplications` used to resolve Settings deep links
/// in O(1) without rescanning the registry for every extension or profile rule.
#[derive(Debug, Default)]
pub struct DeepLinkIndex {
    user: ScopeDeepLinkIndex,
    machine: ScopeDeepLinkIndex,
    aumid_cache: HashMap<String, Option<String>>,
    exe_cache: HashMap<String, Option<String>>,
    result_cache: HashMap<(String, Option<String>), DeepLinkResult>,
}

impl DeepLinkIndex {
    pub fn build() -> Self {
        Self {
            user: ScopeDeepLinkIndex::build(HKEY_CURRENT_USER),
            machine: ScopeDeepLinkIndex::build(HKEY_LOCAL_MACHINE),
            aumid_cache: HashMap::new(),
            exe_cache: HashMap::new(),
            result_cache: HashMap::new(),
        }
    }

    pub fn resolve(&mut self, prog_id: &str, assoc: Option<&str>) -> DeepLinkResult {
        self.resolve_with_exe(prog_id, assoc, None)
    }

    /// Resolves a deep link using this index. Pass `known_exe = Some(exe_opt)` when the caller has
    /// already resolved the ProgId's executable to avoid duplicate lookups.
    pub fn resolve_with_exe(
        &mut self,
        prog_id: &str,
        assoc: Option<&str>,
        known_exe: Option<Option<&str>>,
    ) -> DeepLinkResult {
        if prog_id.trim().is_empty() {
            return DeepLinkResult {
                kind: DeepLinkKind::GenericSettings,
                uri: "ms-settings:defaultapps".to_string(),
            };
        }

        let pid_lower = prog_id.to_ascii_lowercase();
        let cache_key = (pid_lower.clone(), assoc.map(|a| a.to_ascii_lowercase()));
        if let Some(hit) = self.result_cache.get(&cache_key) {
            return hit.clone();
        }

        // 1. Packaged MSIX / UWP apps (valid AUMID with `!`)
        let aumid_opt = self
            .aumid_cache
            .entry(pid_lower.clone())
            .or_insert_with(|| find_packaged_aumid_from_prog_id(prog_id))
            .clone();
        if let Some(aumid) = aumid_opt {
            let res = DeepLinkResult {
                uri: format!(
                    "ms-settings:defaultapps?registeredAUMID={}",
                    percent_encode(&aumid)
                ),
                kind: DeepLinkKind::RegisteredAumid(aumid),
            };
            self.result_cache.insert(cache_key, res.clone());
            return res;
        }

        let target_exe: Option<String> = match known_exe {
            Some(opt) => opt.map(|s| s.to_string()),
            None => self
                .exe_cache
                .entry(pid_lower.clone())
                .or_insert_with(|| resolve_prog_id_executable(prog_id))
                .clone(),
        };

        let mut lookup_prog_ids = vec![prog_id];
        if let Some(stripped) = strip_ksobak_suffix(prog_id) {
            lookup_prog_ids.push(stripped);
        }

        // 2. Per-user registered Win32 apps (direct + .ksobak stripped)
        for pid in &lookup_prog_ids {
            if let Some(app_name) = self
                .user
                .search_by_prog_id(pid, assoc, target_exe.as_deref())
            {
                let res = DeepLinkResult {
                    uri: format!(
                        "ms-settings:defaultapps?registeredAppUser={}",
                        percent_encode(&app_name)
                    ),
                    kind: DeepLinkKind::RegisteredAppUser(app_name),
                };
                self.result_cache.insert(cache_key, res.clone());
                return res;
            }
        }

        // 3. Per-machine registered Win32 apps
        for pid in &lookup_prog_ids {
            if let Some(app_name) =
                self.machine
                    .search_by_prog_id(pid, assoc, target_exe.as_deref())
            {
                let res = DeepLinkResult {
                    uri: format!(
                        "ms-settings:defaultapps?registeredAppMachine={}",
                        percent_encode(&app_name)
                    ),
                    kind: DeepLinkKind::RegisteredAppMachine(app_name),
                };
                self.result_cache.insert(cache_key, res.clone());
                return res;
            }
        }

        // 4. Executable-based fallback
        if let Some(exe) = target_exe.as_deref() {
            if let Some(app_name) =
                self.user
                    .search_by_exe(HKEY_CURRENT_USER, exe, &mut self.exe_cache)
            {
                let res = DeepLinkResult {
                    uri: format!(
                        "ms-settings:defaultapps?registeredAppUser={}",
                        percent_encode(&app_name)
                    ),
                    kind: DeepLinkKind::RegisteredAppUser(app_name),
                };
                self.result_cache.insert(cache_key, res.clone());
                return res;
            }
            if let Some(app_name) =
                self.machine
                    .search_by_exe(HKEY_LOCAL_MACHINE, exe, &mut self.exe_cache)
            {
                let res = DeepLinkResult {
                    uri: format!(
                        "ms-settings:defaultapps?registeredAppMachine={}",
                        percent_encode(&app_name)
                    ),
                    kind: DeepLinkKind::RegisteredAppMachine(app_name),
                };
                self.result_cache.insert(cache_key, res.clone());
                return res;
            }
        }

        // 5. Generic fallback
        let res = DeepLinkResult {
            kind: DeepLinkKind::GenericSettings,
            uri: "ms-settings:defaultapps".to_string(),
        };
        self.result_cache.insert(cache_key, res.clone());
        res
    }
}
