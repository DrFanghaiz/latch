//! Query effective default apps, enumerate actionable ProgId candidates, and resolve icons/metadata.

use crate::deeplink::{DeepLinkIndex, DeepLinkResult};
use crate::reg::{
    from_wide_slice, key_exists, query_string, to_wide_null, RegKey, HKEY_CLASSES_ROOT,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    ERROR_FILE_NOT_FOUND, ERROR_NOT_FOUND, ERROR_NO_ASSOCIATION, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoIncrementMTAUsage, CoInitializeEx, CoTaskMemFree, CoUninitialize,
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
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

fn default_true() -> bool {
    true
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
    #[serde(default = "default_true")]
    pub is_valid: bool,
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
        for (root, scope) in [(HKEY_CURRENT_USER, "HKCU"), (HKEY_LOCAL_MACHINE, "HKLM")] {
            let Ok(reg_apps) = RegKey::open_read_any_view(root, r"Software\RegisteredApplications")
            else {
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
                            by_assoc.entry(assoc.to_lowercase()).or_default().push(
                                RegisteredCapEntry {
                                    app_name: app_name.clone(),
                                    prog_id,
                                    scope,
                                },
                            );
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

fn pin_process_com_runtime() {
    // Keep MTA COM support active across transient worker threads (e.g. headless tray checks)
    // so in-proc Shell/WinRT servers are less likely to tear down mid-flight.
    // Only cache a successful cookie so transient initialization failures can retry.
    static MTA_COOKIE: Mutex<Option<isize>> = Mutex::new(None);
    let mut guard = MTA_COOKIE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        match unsafe { CoIncrementMTAUsage() } {
            Ok(cookie) if cookie.0 != 0 => *guard = Some(cookie.0),
            Ok(_) => {}
            Err(e) => eprintln!("CoIncrementMTAUsage failed: {e}"),
        }
    }
}

pub struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    pub fn init_sta() -> Self {
        pin_process_com_runtime();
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

pub struct AssocQuerySession {
    // Field drop order is top-to-bottom in Rust: COM interfaces MUST be declared
    // before `ComGuard` so `IUnknown::Release` runs before `CoUninitialize`.
    reg: IApplicationAssociationRegistration,
    _com: ComGuard,
}

impl AssocQuerySession {
    pub fn new() -> Result<Self, String> {
        let _com = ComGuard::init_sta();
        let reg: IApplicationAssociationRegistration = unsafe {
            CoCreateInstance(
                &ApplicationAssociationRegistration,
                None,
                CLSCTX_INPROC_SERVER,
            )
            .map_err(|e| {
                format!("CoCreateInstance(ApplicationAssociationRegistration) failed: {e}")
            })?
        };
        Ok(Self { reg, _com })
    }

    pub fn query_current_default(&self, target: &str) -> Result<Option<String>, String> {
        let wide = to_wide_null(target);
        let assoc_type = if is_protocol(target) {
            AT_URLPROTOCOL
        } else {
            AT_FILEEXTENSION
        };

        unsafe {
            match self
                .reg
                .QueryCurrentDefault(PCWSTR(wide.as_ptr()), assoc_type, AL_EFFECTIVE)
            {
                Ok(pwstr) => {
                    let result = pwstr.to_string();
                    CoTaskMemFree(Some(pwstr.0 as *const _));
                    let s = result.map_err(|e| format!("Invalid default for {target}: {e}"))?;
                    if s.is_empty() {
                        Ok(None)
                    } else {
                        Ok(Some(s))
                    }
                }
                Err(e) => match WIN32_ERROR::from_error(&e) {
                    Some(ERROR_NO_ASSOCIATION | ERROR_FILE_NOT_FOUND | ERROR_NOT_FOUND) => Ok(None),
                    _ => Err(format!("QueryCurrentDefault({target}) failed: {e}")),
                },
            }
        }
    }
}

pub fn query_current_default(target: &str) -> Result<Option<String>, String> {
    AssocQuerySession::new()?.query_current_default(target)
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
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(hit) = cache.lock().unwrap().get(input) {
        return hit.clone();
    }

    let wide_in = to_wide_null(input);
    let mut out_buf = vec![0u16; 1024];
    let hr = unsafe { SHLoadIndirectString(PCWSTR(wide_in.as_ptr()), &mut out_buf, None) };
    let resolved = if hr.is_ok() {
        let s = from_wide_slice(&out_buf);
        if !s.is_empty() {
            Some(s)
        } else {
            None
        }
    } else {
        None
    };

    let mut guard = cache.lock().unwrap();
    if guard.len() < 1024 {
        guard.insert(input.to_string(), resolved.clone());
    }
    resolved
}

/// Checks whether a ProgId is actually registered and invokable on this machine.
/// Also filters out stale Win32 ProgIds whose backing `.exe` file no longer exists on disk.
pub fn is_prog_id_valid(prog_id: &str) -> bool {
    is_prog_id_valid_with_exe(prog_id, None)
}

pub fn is_prog_id_valid_with_exe(prog_id: &str, known_exe: Option<Option<&str>>) -> bool {
    if prog_id.is_empty() {
        return false;
    }
    let has_registration = if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        key_exists(
            HKEY_CURRENT_USER,
            &format!(r"Software\Classes\{prog_id}\shell\open\command"),
        ) || key_exists(HKEY_CLASSES_ROOT, &format!(r"{prog_id}\shell\open\command"))
    } else if assoc_query_string(prog_id, ASSOCSTR_COMMAND).is_some() {
        true
    } else {
        // UWP / MSIX ProgIds often rely on `shell\open\command` (DelegateExecute) or `Application\AppUserModelID`
        [
            (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}")),
            (HKEY_CLASSES_ROOT, prog_id.to_string()),
        ]
        .iter()
        .any(|(root, prefix)| {
            key_exists(*root, &format!(r"{prefix}\shell\open\command"))
                || query_string(*root, &format!(r"{prefix}\Application"), "AppUserModelID").is_ok()
                || query_string(*root, &format!(r"{prefix}\Application"), "AppUserModelId").is_ok()
        })
    };

    if !has_registration {
        return false;
    }

    // For classic Win32 ProgIds with an explicit absolute `.exe` path (outside protected WindowsApps),
    // verify the executable still exists on disk so uninstalled/stale versions don't pollute candidates.
    if !prog_id.starts_with("AppX") {
        let owned_exe;
        let exe_opt = match known_exe {
            Some(opt) => opt,
            None => {
                owned_exe = resolve_prog_id_executable(prog_id);
                owned_exe.as_deref()
            }
        };
        if let Some(exe) = exe_opt {
            let exe_lower = exe.to_ascii_lowercase();
            let p = Path::new(exe);
            if p.is_absolute()
                && !exe_lower.contains(r"\windowsapps\")
                && matches!(p.try_exists(), Ok(false))
            {
                return false;
            }
        }
    }

    true
}

fn expand_common_env_vars(raw: &str) -> String {
    let mut out = raw.trim().trim_matches('"').to_string();
    if !out.contains('%') {
        return out;
    }
    let mut result = String::with_capacity(out.len());
    let chars: Vec<char> = out.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let end = i + 1 + rel_end;
                let var_name: String = chars[i + 1..end].iter().collect();
                if !var_name.is_empty() {
                    if let Ok(val) = std::env::var(&var_name) {
                        result.push_str(&val);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        result.push(chars[i]);
        i += 1;
    }
    out = result;
    out
}

/// Extracts the executable path from a Windows shell command line like `"C:\Path\App.exe" "%1"`.
pub fn extract_exe_from_command(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let candidate = expand_common_env_vars(&rest[..end]);
        if candidate.to_ascii_lowercase().ends_with(".exe") {
            return Some(candidate);
        }
    } else {
        let lower = trimmed.to_ascii_lowercase();
        // An unquoted path can contain spaces and directory names such as "player.exe.data".
        let end = lower
            .match_indices(".exe")
            .map(|(i, _)| i + 4)
            .find(|&i| i == lower.len() || lower.as_bytes()[i].is_ascii_whitespace())?;
        let candidate = &trimmed[..end];
        if !candidate.contains('"') {
            return Some(expand_common_env_vars(candidate));
        }
    }
    None
}

pub fn resolve_prog_id_executable(prog_id: &str) -> Option<String> {
    // Fast path: read `shell\open\command` directly when it yields an absolute `.exe` path,
    // avoiding heavy Shell `AssocQueryStringW` initialization for standard Win32 ProgIds.
    for (root, path) in [
        (
            HKEY_CURRENT_USER,
            format!(r"Software\Classes\{prog_id}\shell\open\command"),
        ),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\shell\open\command")),
    ] {
        if let Ok(cmd) = query_string(root, &path, "") {
            if let Some(exe) = extract_exe_from_command(&cmd) {
                if Path::new(&exe).is_absolute() {
                    return Some(exe);
                }
            }
        }
    }

    // `Applications\<exe>` causes AssocQueryStringW to match `.exe` (`"%1"`), so fallback to non-absolute command parse.
    if !prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        if let Some(exe) = assoc_query_string(prog_id, ASSOCSTR_EXECUTABLE).filter(|s| s != "%1") {
            let expanded = expand_common_env_vars(&exe);
            if !expanded.is_empty() {
                return Some(expanded);
            }
        }
    }
    for (root, path) in [
        (
            HKEY_CURRENT_USER,
            format!(r"Software\Classes\{prog_id}\shell\open\command"),
        ),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\shell\open\command")),
    ] {
        if let Ok(cmd) = query_string(root, &path, "") {
            if let Some(exe) = extract_exe_from_command(&cmd) {
                return Some(exe);
            }
        }
    }
    None
}

fn is_generic_pe_label(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    if lower.ends_with(".exe") || lower.ends_with(".dll") {
        return true;
    }
    matches!(
        lower.as_str(),
        "application" | "launcher" | "installer" | "setup" | "client" | "main" | "program"
    )
}

fn is_low_quality_display_name(name: &str, prog_id: &str) -> bool {
    let t = name.trim();
    if t.is_empty() {
        return true;
    }
    if t.eq_ignore_ascii_case(prog_id) {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    if lower.ends_with(".exe") || lower.contains("_auto_file") || lower.ends_with(".ksobak") {
        return true;
    }
    // Single token like `QQMusic.mp4`, `WPS.Docx.6`, `WinRAR.ZIP`
    if !t.contains(' ') {
        if let Some((_, suffix)) = t.rsplit_once('.') {
            if !suffix.is_empty()
                && suffix.len() <= 6
                && suffix.chars().all(|c| c.is_ascii_alphanumeric())
            {
                return true;
            }
        }
    }
    false
}

fn ver_query_string(buf: &[u8], sub_block: &str) -> Option<String> {
    let wide = to_wide_null(sub_block);
    let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut len: u32 = 0;
    let ok = unsafe {
        VerQueryValueW(
            buf.as_ptr() as *const core::ffi::c_void,
            PCWSTR(wide.as_ptr()),
            &mut ptr,
            &mut len,
        )
    };
    if !ok.as_bool() || ptr.is_null() || len == 0 {
        return None;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr as *const u16, len as usize) };
    let val = from_wide_slice(slice).trim().to_string();
    if val.is_empty() {
        None
    } else {
        Some(val)
    }
}

fn read_pe_version_friendly_name_uncached(exe_path: &str) -> Option<String> {
    if !Path::new(exe_path).is_file() {
        return None;
    }
    let wide_path = to_wide_null(exe_path);
    let mut handle = 0u32;
    let size = unsafe { GetFileVersionInfoSizeW(PCWSTR(wide_path.as_ptr()), Some(&mut handle)) };
    if size == 0 {
        return None;
    }
    let mut buf = vec![0u8; size as usize];
    let ok = unsafe {
        GetFileVersionInfoW(
            PCWSTR(wide_path.as_ptr()),
            0,
            size,
            buf.as_mut_ptr() as *mut core::ffi::c_void,
        )
    };
    if ok.is_err() {
        return None;
    }

    // Collect language/codepage translation pairs from `\VarFileInfo\Translation`
    let mut pairs: Vec<(u16, u16)> = Vec::new();
    {
        let wide_trans = to_wide_null(r"\VarFileInfo\Translation");
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut cb: u32 = 0;
        let has_trans = unsafe {
            VerQueryValueW(
                buf.as_ptr() as *const core::ffi::c_void,
                PCWSTR(wide_trans.as_ptr()),
                &mut ptr,
                &mut cb,
            )
        };
        if has_trans.as_bool() && !ptr.is_null() && cb >= 4 {
            let count = (cb as usize) / 4;
            let raw = unsafe { std::slice::from_raw_parts(ptr as *const u16, count * 2) };
            for i in 0..count {
                pairs.push((raw[i * 2], raw[i * 2 + 1]));
            }
        }
    }

    // Prioritize Simplified Chinese (0x0804), Traditional Chinese (0x0404), English US (0x0409)
    pairs.sort_by_key(|&(lang, _)| match lang {
        0x0804 => 0u8,
        0x0404 => 1,
        0x0409 => 2,
        _ => 3,
    });
    for fallback in [(0x0804u16, 0x04B0u16), (0x0409, 0x04B0), (0x0409, 0x04E4)] {
        if !pairs.contains(&fallback) {
            pairs.push(fallback);
        }
    }

    // Prefer FileDescription (e.g. "Microsoft Word", "记事本"), then ProductName (e.g. "WPS Office", "QQ音乐")
    for &(lang, cp) in &pairs {
        let desc_key = format!(r"\StringFileInfo\{lang:04X}{cp:04X}\FileDescription");
        if let Some(desc) = ver_query_string(&buf, &desc_key) {
            if !is_generic_pe_label(&desc) {
                return Some(desc);
            }
        }
    }
    for &(lang, cp) in &pairs {
        let prod_key = format!(r"\StringFileInfo\{lang:04X}{cp:04X}\ProductName");
        if let Some(prod) = ver_query_string(&buf, &prod_key) {
            if !is_generic_pe_label(&prod) {
                return Some(prod);
            }
        }
    }
    None
}

fn read_muicache_friendly_name(exe_path: &str) -> Option<String> {
    const MUI_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\MuiCache";
    let exact_val = format!("{exe_path}.FriendlyAppName");
    if let Ok(name) = query_string(HKEY_CURRENT_USER, MUI_KEY, &exact_val) {
        let trimmed = name.trim();
        if !trimmed.is_empty() && !is_generic_pe_label(trimmed) {
            return Some(trimmed.to_string());
        }
    }
    // Handle versioned subdirectories (e.g., `...\QQMusic\QQMusic.exe` -> `...\QQMusic\QQMusic2291...\QQMusic.exe.FriendlyAppName`)
    let exe_p = Path::new(exe_path);
    let parent = exe_p.parent()?.to_string_lossy().to_ascii_lowercase();
    let file_name = exe_p.file_name()?.to_string_lossy().to_ascii_lowercase();
    let suffix = format!(r"\{file_name}.friendlyappname");
    let key = RegKey::open_read(HKEY_CURRENT_USER, MUI_KEY).ok()?;
    for val_name in key.enum_value_names() {
        let lower = val_name.to_ascii_lowercase();
        if lower.starts_with(&parent) && lower.ends_with(&suffix) {
            if let Ok(name) = query_string(HKEY_CURRENT_USER, MUI_KEY, &val_name) {
                let trimmed = name.trim();
                if !trimmed.is_empty() && !is_generic_pe_label(trimmed) {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    None
}

/// Reads the best human-readable application name from a `.exe`'s PE version resource
/// (FileDescription / ProductName) or Windows Shell MuiCache, cached per executable path.
pub fn resolve_exe_friendly_name(exe_path: &str) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = exe_path.trim().to_ascii_lowercase();
    if key.is_empty() {
        return None;
    }
    if let Some(hit) = cache.lock().unwrap().get(&key) {
        return hit.clone();
    }
    let resolved = read_pe_version_friendly_name_uncached(exe_path)
        .or_else(|| read_muicache_friendly_name(exe_path));
    cache.lock().unwrap().insert(key, resolved.clone());
    resolved
}

/// Resolves the best human-readable display name for a ProgId.
pub fn resolve_prog_id_display_name(prog_id: &str) -> String {
    resolve_prog_id_display_name_with_exe(prog_id, None)
}

pub fn resolve_prog_id_display_name_with_exe(
    prog_id: &str,
    known_exe: Option<Option<&str>>,
) -> String {
    let mut cached_exe: Option<Option<String>> = known_exe.map(|opt| opt.map(|s| s.to_string()));

    if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        for (root, path) in [
            (HKEY_CURRENT_USER, format!(r"Software\Classes\{prog_id}")),
            (HKEY_CLASSES_ROOT, prog_id.to_string()),
        ] {
            if let Ok(name) = query_string(root, &path, "FriendlyAppName") {
                let resolved = resolve_indirect_string(&name).unwrap_or(name);
                if !is_low_quality_display_name(&resolved, prog_id) {
                    return resolved;
                }
            }
        }
        let exe_opt = cached_exe.get_or_insert_with(|| resolve_prog_id_executable(prog_id));
        if let Some(exe) = exe_opt.as_deref() {
            if let Some(pe_name) = resolve_exe_friendly_name(exe) {
                return pe_name;
            }
            if let Some(stem) = Path::new(exe).file_stem().and_then(|s| s.to_str()) {
                return stem.to_string();
            }
        }
        return prog_id.to_string();
    }

    if let Some(name) = assoc_query_string(prog_id, ASSOCSTR_FRIENDLYAPPNAME) {
        let resolved = resolve_indirect_string(&name).unwrap_or(name);
        if !is_low_quality_display_name(&resolved, prog_id) {
            return resolved;
        }
    }

    // Try Application\ApplicationName (common for UWP/MSIX ProgIds)
    for (root, path) in [
        (
            HKEY_CURRENT_USER,
            format!(r"Software\Classes\{prog_id}\Application"),
        ),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\Application")),
    ] {
        if let Ok(app_name) = query_string(root, &path, "ApplicationName") {
            let resolved = resolve_indirect_string(&app_name).unwrap_or(app_name);
            if !is_low_quality_display_name(&resolved, prog_id) {
                return resolved;
            }
        }
    }

    // Read PE VersionInfo (FileDescription / ProductName) or MuiCache from the executable
    if let Some(exe) = cached_exe
        .get_or_insert_with(|| resolve_prog_id_executable(prog_id))
        .as_deref()
    {
        if let Some(pe_name) = resolve_exe_friendly_name(exe) {
            return pe_name;
        }
    }

    if let Some(doc_name) = assoc_query_string(prog_id, ASSOCSTR_FRIENDLYDOCNAME) {
        let resolved = resolve_indirect_string(&doc_name).unwrap_or(doc_name);
        if !is_low_quality_display_name(&resolved, prog_id) {
            return resolved;
        }
    }

    if let Ok(default_val) = query_string(HKEY_CLASSES_ROOT, prog_id, "") {
        let resolved = resolve_indirect_string(&default_val).unwrap_or(default_val);
        if !is_low_quality_display_name(&resolved, prog_id) {
            return resolved;
        }
    }

    if let Some(exe) = cached_exe
        .get_or_insert_with(|| resolve_prog_id_executable(prog_id))
        .as_deref()
    {
        if let Some(stem) = Path::new(exe).file_stem().and_then(|s| s.to_str()) {
            return stem.to_string();
        }
    }
    prog_id.to_string()
}

pub fn resolve_prog_id_icon(prog_id: &str) -> (Option<String>, Option<String>) {
    resolve_prog_id_icon_with_exe(prog_id, None)
}

pub fn resolve_prog_id_icon_with_exe(
    prog_id: &str,
    known_exe: Option<Option<&str>>,
) -> (Option<String>, Option<String>) {
    let resolve_exe = || -> Option<String> {
        match known_exe {
            Some(opt) => opt.map(|s| s.to_string()),
            None => resolve_prog_id_executable(prog_id),
        }
    };

    if prog_id.to_ascii_lowercase().starts_with(r"applications\") {
        if let Some(exe) = resolve_exe() {
            let spec = format!("{exe},0");
            return (Some(spec.clone()), Some(spec));
        }
        return (None, None);
    }
    // 1. Direct HKCU/HKCR DefaultIcon fast path, falling back to AssocQueryStringW (handles CurVer etc.)
    for (root, path) in [
        (
            HKEY_CURRENT_USER,
            format!(r"Software\Classes\{prog_id}\DefaultIcon"),
        ),
        (HKEY_CLASSES_ROOT, format!(r"{prog_id}\DefaultIcon")),
    ] {
        if let Ok(raw) = query_string(root, &path, "") {
            if !raw.trim().is_empty() {
                let resolved = resolve_indirect_string(&raw);
                return (Some(raw), resolved);
            }
        }
    }
    if let Some(raw) = assoc_query_string(prog_id, ASSOCSTR_DEFAULTICON) {
        let resolved = resolve_indirect_string(&raw);
        return (Some(raw), resolved);
    }
    // 2. UWP Application\ApplicationIcon
    for (root, path) in [
        (
            HKEY_CURRENT_USER,
            format!(r"Software\Classes\{prog_id}\Application"),
        ),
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
    if let Some(exe) = resolve_exe() {
        let spec = format!("{exe},0");
        return (Some(spec.clone()), Some(spec));
    }
    (None, None)
}

/// Per-batch cache for ProgId metadata so repeated extensions sharing the same ProgId
/// resolve executable/display_name/icon/validity at most once per scan or diff.
#[derive(Default)]
pub struct ProgIdMetaCache {
    executables: HashMap<String, Option<String>>,
    display_names: HashMap<String, String>,
    icons: HashMap<String, (Option<String>, Option<String>)>,
    validity: HashMap<String, bool>,
    missing_files: HashMap<String, bool>,
}

impl ProgIdMetaCache {
    pub fn executable(&mut self, prog_id: &str) -> Option<String> {
        let key = prog_id.to_ascii_lowercase();
        if let Some(hit) = self.executables.get(&key) {
            return hit.clone();
        }
        let val = resolve_prog_id_executable(prog_id);
        self.executables.insert(key, val.clone());
        val
    }

    /// A missing local program is stronger evidence than an unresolved Shell handler.
    /// Check shared executables once per scan, never across refreshes.
    pub fn executable_missing(&mut self, prog_id: &str) -> bool {
        if prog_id
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("AppX"))
        {
            return false;
        }
        let Some(exe) = self.executable(prog_id) else {
            return false;
        };
        let missing = *self.missing_files.entry(exe).or_insert_with_key(|path| {
            !path
                .split(['\\', '/'])
                .any(|part| part.eq_ignore_ascii_case("WindowsApps"))
                && crate::cleanup::is_confirmed_missing_local_exe(path)
        });
        // A delegated handler can open a file without using the fallback command.
        missing
            && matches!(
                query_string(
                    HKEY_CLASSES_ROOT,
                    &format!(r"{prog_id}\shell\open\command"),
                    "DelegateExecute"
                ),
                Err(crate::reg::RegError::NotFound)
            )
    }

    pub fn display_name(&mut self, prog_id: &str) -> String {
        let key = prog_id.to_ascii_lowercase();
        if let Some(hit) = self.display_names.get(&key) {
            return hit.clone();
        }
        let known_exe = self.executables.get(&key).map(|opt| opt.as_deref());
        let val = resolve_prog_id_display_name_with_exe(prog_id, known_exe);
        self.display_names.insert(key, val.clone());
        val
    }

    pub fn icon(&mut self, prog_id: &str) -> (Option<String>, Option<String>) {
        let key = prog_id.to_ascii_lowercase();
        if let Some(hit) = self.icons.get(&key) {
            return hit.clone();
        }
        let known_exe = self.executables.get(&key).map(|opt| opt.as_deref());
        let val = resolve_prog_id_icon_with_exe(prog_id, known_exe);
        self.icons.insert(key, val.clone());
        val
    }

    pub fn is_valid(&mut self, prog_id: &str) -> bool {
        let key = prog_id.to_ascii_lowercase();
        if let Some(&hit) = self.validity.get(&key) {
            return hit;
        }
        let known_exe = self.executables.get(&key).map(|opt| opt.as_deref());
        let val = is_prog_id_valid_with_exe(prog_id, known_exe);
        self.validity.insert(key, val);
        val
    }
}

pub fn inspect_association(target: &str) -> Result<AssocDetails, String> {
    let proto = is_protocol(target);
    let effective_prog_id = query_current_default(target)?;
    let query_key = effective_prog_id.as_deref().unwrap_or(target);

    let friendly_app_name = effective_prog_id
        .as_deref()
        .map(resolve_prog_id_display_name)
        .or_else(|| assoc_query_string(query_key, ASSOCSTR_FRIENDLYAPPNAME));
    let executable = effective_prog_id
        .as_deref()
        .and_then(resolve_prog_id_executable)
        .or_else(|| resolve_prog_id_executable(query_key));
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
    let session = AssocQuerySession::new().ok();
    let mut deeplink_index = DeepLinkIndex::build();
    let mut meta_cache = ProgIdMetaCache::default();
    list_prog_id_candidates_with_ctx(
        target,
        index,
        session.as_ref(),
        &mut deeplink_index,
        &mut meta_cache,
    )
}

pub fn list_prog_id_candidates_with_ctx(
    target: &str,
    index: Option<&RegisteredAppIndex>,
    session: Option<&AssocQuerySession>,
    deeplink_index: &mut DeepLinkIndex,
    meta_cache: &mut ProgIdMetaCache,
) -> Result<Vec<ProgIdCandidate>, String> {
    let proto = is_protocol(target);
    let current_prog_id = match session {
        Some(s) => s.query_current_default(target)?,
        None => query_current_default(target)?,
    };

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
                    if meta_cache.is_valid(&app_pid) {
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
        let is_valid = meta_cache.is_valid(&prog_id);
        if !is_current && !is_valid {
            continue;
        }

        let executable = meta_cache.executable(&prog_id);
        let display_name = meta_cache.display_name(&prog_id);
        let (default_icon, resolved_icon) = meta_cache.icon(&prog_id);
        let is_uwp = prog_id.starts_with("AppX");
        let is_custom = prog_id.starts_with(crate::custom_app::CUSTOM_PROG_ID_PREFIX);
        let deeplink =
            deeplink_index.resolve_with_exe(&prog_id, Some(target), Some(executable.as_deref()));

        out.push(ProgIdCandidate {
            prog_id,
            display_name,
            executable,
            default_icon,
            resolved_icon,
            is_current,
            is_valid,
            is_uwp,
            is_custom,
            source,
            deeplink,
        });
    }

    // Deduplicate entries pointing to the exact same executable (e.g., WPS hijacking `Word.Document.12`
    // alongside its own `WPS.Docx.6`, or redundant `Applications\<exe>` entries).
    fn candidate_rank(c: &ProgIdCandidate) -> (u8, u8, u8, u8) {
        let is_cur = if c.is_current { 0 } else { 1 };
        let is_app_fallback = if c.prog_id.to_ascii_lowercase().starts_with(r"applications\") {
            1
        } else {
            0
        };
        let is_custom = if c.is_custom { 0 } else { 1 };
        // Prefer native ProgIds (e.g. `WPS.Docx.6` for wps.exe) over cross-hijacked Office ProgIds
        let is_office_hijack = if let Some(exe) = &c.executable {
            let exe_l = exe.to_ascii_lowercase();
            let pid_l = c.prog_id.to_ascii_lowercase();
            let looks_ms_office = pid_l.starts_with("word.")
                || pid_l.starts_with("excel.")
                || pid_l.starts_with("powerpoint.");
            let is_ms_exe = exe_l.contains("winword.exe")
                || exe_l.contains("excel.exe")
                || exe_l.contains("powerpnt.exe");
            if looks_ms_office && !is_ms_exe {
                1
            } else {
                0
            }
        } else {
            0
        };
        (is_cur, is_app_fallback, is_office_hijack, is_custom)
    }

    let mut best_by_exe: HashMap<String, usize> = HashMap::new();
    let mut keep = vec![true; out.len()];
    for (idx, cand) in out.iter().enumerate() {
        let Some(exe) = &cand.executable else {
            continue;
        };
        let exe_key = exe.trim().to_ascii_lowercase();
        if exe_key.is_empty() {
            continue;
        }
        if let Some(&prev_idx) = best_by_exe.get(&exe_key) {
            if candidate_rank(cand) < candidate_rank(&out[prev_idx]) {
                keep[prev_idx] = false;
                best_by_exe.insert(exe_key, idx);
            } else {
                keep[idx] = false;
            }
        } else {
            best_by_exe.insert(exe_key, idx);
        }
    }
    let mut idx = 0usize;
    out.retain(|_| {
        let k = keep[idx];
        idx += 1;
        k
    });

    // Sort: current first, then custom, then alphabetical by display name
    out.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then_with(|| b.is_custom.cmp(&a.is_custom))
            .then_with(|| {
                a.display_name
                    .to_lowercase()
                    .cmp(&b.display_name.to_lowercase())
            })
    });

    Ok(out)
}

pub fn enumerate_handlers(
    extension: &str,
    recommended_only: bool,
) -> Result<Vec<CandidateHandler>, String> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_program_requires_a_confirmed_local_path_and_is_rechecked_next_scan() {
        let dir = std::env::temp_dir().join(format!("latch-program-{}", std::process::id()));
        let file = dir.join("missing.exe");
        let check = |id: &str, exe: &Path| {
            let mut cache = ProgIdMetaCache::default();
            cache.executables.insert(
                id.to_ascii_lowercase(),
                Some(exe.to_string_lossy().into_owned()),
            );
            cache.executable_missing(id)
        };
        let id = "Latch.Example.MissingExe";
        assert!(!check("appxExample", &file));
        assert!(!check(id, &dir.join("WindowsApps").join("app.exe")));
        assert!(!check(id, Path::new(r"\\server\share\gone.exe")));
        assert!(!check(id, Path::new("unknown.exe")));
        assert!(!check(id, Path::new(r"%APP_DIR%\unknown.exe")));
        std::fs::create_dir(&dir).unwrap();
        assert!(check(id, &file));
        std::fs::write(&file, []).unwrap();
        assert!(!check(id, &file));
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn test_executable_path_ends_at_argument_boundary() {
        let path = r"C:\My Tools\player.exe.data\播放器.EXE";
        for command in [
            format!(r#"{path} "%1""#),
            format!(r#""{path}" /play"#),
            path.into(),
        ] {
            assert_eq!(extract_exe_from_command(&command).as_deref(), Some(path));
        }
        assert!(extract_exe_from_command(r"C:\Tools\player.exe.data\readme").is_none());
        assert!(extract_exe_from_command(r#""C:\Tools\bad.exe"#).is_none());
    }

    #[test]
    fn test_low_quality_display_name_detection() {
        assert!(is_low_quality_display_name("QQMusic.mp4", "QQMusic.mp4"));
        assert!(is_low_quality_display_name("QQMusic.mp4", "OtherProgId"));
        assert!(is_low_quality_display_name("notepad.exe", "txtfile"));
        assert!(is_low_quality_display_name("md_auto_file", "md_auto_file"));
        assert!(!is_low_quality_display_name("QQ 音乐", "QQMusic.mp4"));
        assert!(!is_low_quality_display_name(
            "Adobe Acrobat DC",
            "Acrobat.Document.DC"
        ));
        assert!(!is_low_quality_display_name("WPS Office", "WPS.Docx.6"));
        assert!(!is_low_quality_display_name(
            "Word",
            "Word.Document.12.ksobak"
        ));
    }

    #[test]
    fn test_resolve_exe_friendly_name_system_notepad() {
        let name = resolve_exe_friendly_name(r"C:\Windows\System32\notepad.exe");
        assert!(name.is_some(), "Expected PE friendly name for notepad.exe");
        assert!(!name.unwrap().trim().is_empty());
    }

    #[test]
    fn test_assoc_query_session_drop_order_on_fresh_thread() {
        // Spawns a brand-new OS thread without pre-initialized COM so that dropping
        // `AssocQuerySession` would immediately segfault (0xc0000005) if `ComGuard`
        // were ever placed before `reg`.
        std::thread::spawn(|| {
            for _ in 0..3 {
                let session = AssocQuerySession::new().expect("AssocQuerySession::new");
                for target in [".latch_nonexistent_ext", "latch-nonexistent-protocol"] {
                    assert_eq!(session.query_current_default(target).unwrap(), None);
                }
                drop(session);
            }
        })
        .join()
        .expect("COM drop thread must not panic or crash");
    }

    #[test]
    fn test_assoc_query_session_concurrent_threads_do_not_unload_com_servers() {
        let handles: Vec<_> = (0..4)
            .map(|_| {
                std::thread::spawn(|| {
                    for _ in 0..5 {
                        let session = AssocQuerySession::new().expect("AssocQuerySession::new");
                        let _ = session
                            .query_current_default(".latch_nonexistent_ext")
                            .unwrap();
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().expect("concurrent COM worker must not crash");
        }
    }
}
