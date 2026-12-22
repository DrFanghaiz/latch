//! Query effective default apps, enumerate actionable ProgId candidates, and resolve icons/metadata.

use crate::deeplink::{resolve_settings_deeplink, DeepLinkResult};
use crate::reg::{
    from_wide_slice, key_exists, query_string, to_wide_null, RegKey, HKEY_CLASSES_ROOT,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    ApplicationAssociationRegistration, AssocQueryStringW, IApplicationAssociationRegistration,
    IAssocHandler, SHAssocEnumHandlers, SHLoadIndirectString, AL_EFFECTIVE, ASSOCF_NONE,
    ASSOCSTR_COMMAND, ASSOCSTR_DEFAULTICON, ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME,
    ASSOCSTR_FRIENDLYDOCNAME, ASSOC_FILTER_NONE, ASSOC_FILTER_RECOMMENDED, AT_FILEEXTENSION,
    AT_URLPROTOCOL,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssocDetails {
    pub target: String,
    pub is_protocol: bool,
    pub effective_prog_id: Option<String>,
    pub friendly_app_name: Option<String>,
    pub executable: Option<String>,
    pub command: Option<String>,
    pub default_icon: Option<String>,
    pub resolved_icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CandidateHandler {
    pub ui_name: String,
    pub name: String,
    pub icon_location: String,
    pub icon_index: i32,
    pub resolved_icon: Option<String>,
    pub is_recommended: bool,
}

/// An actionable ProgId candidate that can be directly written to `UserChoice` / `UserChoiceLatest`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgIdCandidate {
    pub prog_id: String,
    pub display_name: String,
    pub executable: Option<String>,
    pub default_icon: Option<String>,
    pub resolved_icon: Option<String>,
    pub is_current: bool,
    pub is_uwp: bool,
    pub is_custom: bool,
    pub source: String,
    pub deeplink: DeepLinkResult,
}

#[derive(Debug, Clone)]
pub struct RegisteredCapEntry {
    pub app_name: String,
    pub prog_id: String,
    pub scope: &'static str,
}

/// Cached index of `HKCU` and `HKLM` (including WOW6432Node) `RegisteredApplications` Capabilities.
#[derive(Debug, Default)]
pub struct RegisteredAppIndex {
    /// lowercase extension/protocol -> list of registered ProgId entries
    by_assoc: HashMap<String, Vec<RegisteredCapEntry>>,
}

impl RegisteredAppIndex {
    pub fn build() -> Self {
        let mut by_assoc: HashMap<String, Vec<RegisteredCapEntry>> = HashMap::new();
        for (root, scope) in [
            (HKEY_CURRENT_USER, "HKCU"),
            (HKEY_LOCAL_MACHINE, "HKLM"),
        ] {
            let Ok(reg_apps) = RegKey::open_read_any_view(root, r"Software\RegisteredApplications") else {
                continue;
            };
            for (app_name, caps_path) in reg_apps.enum_string_values() {
                for sub in ["FileAssociations", "URLAssociations"] {
                    let full = format!(r"{caps_path}\{sub}");
                    if let Ok(k) = RegKey::open_read_any_view(root, &full) {
                        for (assoc, prog_id) in k.enum_string_values() {
                            if prog_id.is_empty() {
                                continue;
                            }
                            by_assoc
                                .entry(assoc.to_lowercase())
                                .or_default()
                                .push(RegisteredCapEntry {
                                    app_name: app_name.clone(),
                                    prog_id,
                                    scope,
                                });
                        }
                    }
                }
            }
        }
        Self { by_assoc }
    }

    pub fn entries_for(&self, assoc: &str) -> &[RegisteredCapEntry] {
        self.by_assoc
            .get(&assoc.to_lowercase())
            .map(|v| v.as_slice())
            .unwrap_or(&[])
    }
}

pub struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    pub fn init_sta() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        Self {
            should_uninit: hr.is_ok(),
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

pub fn is_protocol(target: &str) -> bool {
    !target.starts_with('.')
}

pub fn normalize_target(target: &str) -> String {
    target.trim().to_lowercase()
}

pub fn query_current_default(target: &str) -> Result<Option<String>, String> {
    let _com = ComGuard::init_sta();
    unsafe {
        let reg: IApplicationAssociationRegistration =
            CoCreateInstance(&ApplicationAssociationRegistration, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("CoCreateInstance(ApplicationAssociationRegistration) failed: {e}"))?;

        let wide = to_wide_null(target);
        let assoc_type = if is_protocol(target) {
            AT_URLPROTOCOL
        } else {
            AT_FILEEXTENSION
        };

        match reg.QueryCurrentDefault(PCWSTR(wide.as_ptr()), assoc_type, AL_EFFECTIVE) {
            Ok(pwstr) => {
                let s = pwstr.to_string().unwrap_or_default();
                CoTaskMemFree(Some(pwstr.0 as *const _));
                if s.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(s))
                }
            }
            Err(_) => Ok(None),
        }
    }
}

pub fn assoc_query_string(
    assoc: &str,
    str_kind: windows::Win32::UI::Shell::ASSOCSTR,
) -> Option<String> {
    let wide_assoc = to_wide_null(assoc);
    let mut len = 0u32;
    let hr = unsafe {
        AssocQueryStringW(
            ASSOCF_NONE,
            str_kind,
            PCWSTR(wide_assoc.as_ptr()),
            PCWSTR::null(),
            PWSTR::null(),
            &mut len,
        )
    };
    if hr.is_err() || len == 0 {
        return None;
    }
    let mut buf = vec![0u16; len as usize];
    let hr = unsafe {
        AssocQueryStringW(
            ASSOCF_NONE,
            str_kind,
            PCWSTR(wide_assoc.as_ptr()),
            PCWSTR::null(),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
    };
    if hr.is_err() {
        return None;
    }
    let s = from_wide_slice(&buf);
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Resolves indirect resource strings such as `@{PackageFullName?ms-resource://...}` or `@shell32.dll,-123`.
pub fn resolve_indirect_string(input: &str) -> Option<String> {
    if !input.starts_with('@') {
        return Some(input.to_string());
    }
    let wide_in = to_wide_null(input);
    let mut out_buf = vec![0u16; 1024];
    let hr = unsafe { SHLoadIndirectString(PCWSTR(wide_in.as_ptr()), &mut out_buf, None) };
    if hr.is_ok() {
        let s = from_wide_slice(&out_buf);
        if !s.is_empty() {
            return Some(s);
        }
    }
    None
}

/// Checks whether a ProgId is actually registered and invokable on this machine.
pub fn is_prog_id_valid(prog_id: &str) -> bool {
    if prog_id.is_empty() {
        return false;
    }
    // `Applications\<exe>` must have an explicit command key; otherwise AssocQueryStringW falls back to `.exe` ("%1").
    if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        return key_exists(
            HKEY_CURRENT_USER,
            &format!(r"Software\Classes\{prog_id}\shell\open\command"),
        ) || key_exists(HKEY_CLASSES_ROOT, &format!(r"{prog_id}\shell\open\command"));
    }
    if assoc_query_string(prog_id, ASSOCSTR_COMMAND).is_some() {
        return true;
    }
    // UWP / MSIX ProgIds often rely on `shell\open\command` (DelegateExecute) or `Application\AppUserModelID`
    for (root, prefix) in [
        (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}")),
        (HKEY_CLASSES_ROOT, prog_id.to_string()),
    ] {
        if key_exists(root, &format!(r"{prefix}\shell\open\command"))
            || query_string(root, &format!(r"{prefix}\Application"), "AppUserModelID").is_ok()
            || query_string(root, &format!(r"{prefix}\Application"), "AppUserModelId").is_ok()
        {
            return true;
        }
    }
    false
}

/// Extracts the executable path from a Windows shell command line like `"C:\Path\App.exe" "%1"`.
fn extract_exe_from_command(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let candidate = &rest[..end];
        if candidate.to_ascii_lowercase().ends_with(".exe") {
            return Some(candidate.to_string());
        }
    } else {
        let lower = trimmed.to_ascii_lowercase();
        if let Some(pos) = lower.find(".exe") {
            return Some(trimmed[..pos + 4].to_string());
        }
    }
    None
}

fn resolve_prog_id_executable(prog_id: &str) -> Option<String> {
    // `Applications\<exe>` causes AssocQueryStringW to match `.exe` (`"%1"`), so read its command key directly.
    if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        for (root, path) in [
            (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}\shell\open\command")),
            (HKEY_CLASSES_ROOT, format!(r"{prog_id}\shell\open\command")),
        ] {
            if let Ok(cmd) = query_string(root, &path, "") {
                if let Some(exe) = extract_exe_from_command(&cmd) {
                    return Some(exe);
                }
            }
        }
        return None;
    }
    assoc_query_string(prog_id, ASSOCSTR_EXECUTABLE).filter(|s| s != "%1")
}

/// Resolves the best human-readable display name for a ProgId.
pub fn resolve_prog_id_display_name(prog_id: &str) -> String {
    if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        for (root, path) in [
            (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}")),
            (HKEY_CLASSES_ROOT, prog_id.to_string()),
        ] {
            if let Ok(name) = query_string(root, &path, "FriendlyAppName") {
                if !name.trim().is_empty() {
                    return resolve_indirect_string(&name).unwrap_or(name);
                }
            }
        }
        if let Some(exe) = resolve_prog_id_executable(prog_id) {
            if let Some(stem) = std::path::Path::new(&exe).file_stem().and_then(|s| s.to_str()) {
                return stem.to_string();
            }
        }
        return prog_id.to_string();
    }
    if let Some(name) = assoc_query_string(prog_id, ASSOCSTR_FRIENDLYAPPNAME) {
        if !name.trim().is_empty() {
            return resolve_indirect_string(&name).unwrap_or(name);
        }
    }
    // Try Application\ApplicationName (common for UWP/MSIX ProgIds)
    for (root, path) in [
        (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}\Application")),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\Application")),
    ] {
        if let Ok(app_name) = query_string(root, &path, "ApplicationName") {
            if !app_name.trim().is_empty() {
                return resolve_indirect_string(&app_name).unwrap_or(app_name);
            }
        }
    }
    if let Some(doc_name) = assoc_query_string(prog_id, ASSOCSTR_FRIENDLYDOCNAME) {
        if !doc_name.trim().is_empty() {
            return resolve_indirect_string(&doc_name).unwrap_or(doc_name);
        }
    }
    if let Ok(default_val) = query_string(HKEY_CLASSES_ROOT, prog_id, "") {
        if !default_val.trim().is_empty() {
            return resolve_indirect_string(&default_val).unwrap_or(default_val);
        }
    }
    if let Some(exe) = assoc_query_string(prog_id, ASSOCSTR_EXECUTABLE) {
        if let Some(stem) = std::path::Path::new(&exe).file_stem().and_then(|s| s.to_str()) {
            return stem.to_string();
        }
    }
    prog_id.to_string()
}

pub fn resolve_prog_id_icon(prog_id: &str) -> (Option<String>, Option<String>) {
    if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        if let Some(exe) = resolve_prog_id_executable(prog_id) {
            let spec = format!("{exe},0");
            return (Some(spec.clone()), Some(spec));
        }
        return (None, None);
    }
    // 1. AssocQueryString DefaultIcon
    if let Some(raw) = assoc_query_string(prog_id, ASSOCSTR_DEFAULTICON) {
        let resolved = resolve_indirect_string(&raw);
        return (Some(raw), resolved);
    }
    // 2. UWP Application\ApplicationIcon
    for (root, path) in [
        (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}\Application")),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\Application")),
    ] {
        if let Ok(raw) = query_string(root, &path, "ApplicationIcon") {
            if !raw.is_empty() {
                let resolved = resolve_indirect_string(&raw);
                return (Some(raw), resolved);
            }
        }
    }
    // 3. Fallback to executable icon
    if let Some(exe) = assoc_query_string(prog_id, ASSOCSTR_EXECUTABLE) {
        let spec = format!("{exe},0");
        return (Some(spec.clone()), Some(spec));
    }
    (None, None)
}

pub fn inspect_association(target: &str) -> Result<AssocDetails, String> {
    let proto = is_protocol(target);
    let effective_prog_id = query_current_default(target)?;
    let query_key = effective_prog_id.as_deref().unwrap_or(target);

    let friendly_app_name = effective_prog_id
        .as_deref()
        .map(resolve_prog_id_display_name)
        .or_else(|| assoc_query_string(query_key, ASSOCSTR_FRIENDLYAPPNAME));
    let executable = assoc_query_string(query_key, ASSOCSTR_EXECUTABLE);
    let command = assoc_query_string(query_key, ASSOCSTR_COMMAND);
    let (default_icon, resolved_icon) = resolve_prog_id_icon(query_key);

    Ok(AssocDetails {
        target: target.to_string(),
        is_protocol: proto,
        effective_prog_id,
        friendly_app_name,
        executable,
        command,
        default_icon,
        resolved_icon,
    })
}

pub fn list_prog_id_candidates(
    target: &str,
    index: Option<&RegisteredAppIndex>,
) -> Result<Vec<ProgIdCandidate>, String> {
    let proto = is_protocol(target);
    let current_prog_id = query_current_default(target)?;

    // Ordered list of (prog_id, source)
    let mut raw_list: Vec<(String, String)> = Vec::new();

    if let Some(cur) = &current_prog_id {
        raw_list.push((cur.clone(), "CurrentDefault".into()));
    }

    if !proto {
        // HKCU FileExts\<ext>\OpenWithProgids
        let cu_owp = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{target}\OpenWithProgids"
        );
        if let Ok(k) = RegKey::open_read(HKEY_CURRENT_USER, &cu_owp) {
            for pid in k.enum_value_names() {
                raw_list.push((pid, "HKCU OpenWithProgids".into()));
            }
        }

        // HKCU\Software\Classes\<ext>\OpenWithProgids (includes DAS custom registrations)
        let cu_cls_owp = format!(r"Software\Classes\{target}\OpenWithProgids");
        if let Ok(k) = RegKey::open_read(HKEY_CURRENT_USER, &cu_cls_owp) {
            for pid in k.enum_value_names() {
                raw_list.push((pid, "HKCU Classes OpenWithProgids".into()));
            }
        }

        // HKCR\<ext>\OpenWithProgids
        if let Ok(k) = RegKey::open_read(HKEY_CLASSES_ROOT, &format!(r"{target}\OpenWithProgids")) {
            for pid in k.enum_value_names() {
                raw_list.push((pid, "HKCR OpenWithProgids".into()));
            }
        }

        // HKCR\<ext> default ProgId
        if let Ok(default_pid) = query_string(HKEY_CLASSES_ROOT, target, "") {
            if !default_pid.is_empty() {
                raw_list.push((default_pid, "HKCR Default".into()));
            }
        }

        // OpenWithList -> Applications\<exe>
        let cu_owl = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{target}\OpenWithList"
        );
        if let Ok(k) = RegKey::open_read(HKEY_CURRENT_USER, &cu_owl) {
            for (val_name, exe_or_aumid) in k.enum_string_values() {
                if val_name.eq_ignore_ascii_case("MRUList")
                    || exe_or_aumid.is_empty()
                    || exe_or_aumid.eq_ignore_ascii_case("PickerHost.exe")
                {
                    continue;
                }
                if exe_or_aumid.to_lowercase().ends_with(".exe") {
                    let app_pid = format!(r"Applications\{exe_or_aumid}");
                    if is_prog_id_valid(&app_pid) {
                        raw_list.push((app_pid, "OpenWithList".into()));
                    }
                }
            }
        }
    }

    // RegisteredApplications Capabilities (HKCU + HKLM + WOW6432Node + UWP AppX*)
    let owned_index;
    let idx = match index {
        Some(existing) => existing,
        None => {
            owned_index = RegisteredAppIndex::build();
            &owned_index
        }
    };
    for entry in idx.entries_for(target) {
        raw_list.push((
            entry.prog_id.clone(),
            format!("RegisteredApp({}:{})", entry.scope, entry.app_name),
        ));
    }

    // Deduplicate case-insensitively and validate
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<ProgIdCandidate> = Vec::new();
    for (prog_id, source) in raw_list {
        let key = prog_id.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let is_current = current_prog_id
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case(&prog_id))
            .unwrap_or(false);
        if !is_current && !is_prog_id_valid(&prog_id) {
            continue;
        }

        let display_name = resolve_prog_id_display_name(&prog_id);
        let executable = resolve_prog_id_executable(&prog_id);
        let (default_icon, resolved_icon) = resolve_prog_id_icon(&prog_id);
        let is_uwp = prog_id.starts_with("AppX");
        let is_custom = prog_id.starts_with(crate::custom_app::CUSTOM_PROG_ID_PREFIX);
        let deeplink = resolve_settings_deeplink(&prog_id, Some(target));

        out.push(ProgIdCandidate {
            prog_id,
            display_name,
            executable,
            default_icon,
            resolved_icon,
            is_current,
            is_uwp,
            is_custom,
            source,
            deeplink,
        });
    }

    // Drop redundant `Applications\<exe>` entries when a proper ProgId already targets the same executable
    let primary_exes: HashSet<String> = out
        .iter()
        .filter(|c| !c.prog_id.to_ascii_lowercase().starts_with(r"applications\"))
        .filter_map(|c| c.executable.as_ref().map(|e| e.to_ascii_lowercase()))
        .collect();
    out.retain(|c| {
        if c.is_current || !c.prog_id.to_ascii_lowercase().starts_with(r"applications\") {
            return true;
        }
        match &c.executable {
            Some(exe) => !primary_exes.contains(&exe.to_ascii_lowercase()),
            None => false,
        }
    });

    // Sort: current first, then custom, then alphabetical by display name
    out.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then_with(|| b.is_custom.cmp(&a.is_custom))
            .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
    });

    Ok(out)
}

pub fn enumerate_handlers(extension: &str, recommended_only: bool) -> Result<Vec<CandidateHandler>, String> {
    if !extension.starts_with('.') {
        return Ok(Vec::new());
    }
    let _com = ComGuard::init_sta();
    unsafe {
        let wide = to_wide_null(extension);
        let filter = if recommended_only {
            ASSOC_FILTER_RECOMMENDED
        } else {
            ASSOC_FILTER_NONE
        };
        let enumerator = SHAssocEnumHandlers(PCWSTR(wide.as_ptr()), filter)
            .map_err(|e| format!("SHAssocEnumHandlers({extension}) failed: {e}"))?;

        let mut results = Vec::new();
        loop {
            let mut handlers: [Option<IAssocHandler>; 1] = [None];
            let mut fetched = 0u32;
            let hr = enumerator.Next(&mut handlers, Some(&mut fetched));
            if hr.is_err() || fetched == 0 {
                break;
            }
            if let Some(h) = handlers[0].take() {
                let ui_name = h
                    .GetUIName()
                    .ok()
                    .map(|p| {
                        let s = p.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(p.0 as *const _));
                        s
                    })
                    .unwrap_or_default();

                let name = h
                    .GetName()
                    .ok()
                    .map(|p| {
                        let s = p.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(p.0 as *const _));
                        s
                    })
                    .unwrap_or_default();

                let mut icon_loc = PWSTR::null();
                let mut icon_idx = 0i32;
                let icon_location = if h.GetIconLocation(&mut icon_loc, &mut icon_idx).is_ok()
                    && !icon_loc.is_null()
                {
                    let s = icon_loc.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(icon_loc.0 as *const _));
                    s
                } else {
                    String::new()
                };

                let resolved_icon = if icon_location.is_empty() {
                    None
                } else {
                    resolve_indirect_string(&icon_location)
                };

                let is_rec = h.IsRecommended().is_ok();

                results.push(CandidateHandler {
                    ui_name,
                    name,
                    icon_location,
                    icon_index: icon_idx,
                    resolved_icon,
                    is_recommended: is_rec,
                });
            }
        }
        Ok(results)
    }
}
