//! Environment probing: Windows build, user SID, MachineID, HashVersion, and UCPD driver status.

use crate::reg::{query_dword, query_string, to_wide_null};
use serde::{Deserialize, Serialize};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
    SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UcpdStatus {
    pub installed: bool,
    pub running: bool,
    pub start_type: Option<u32>,
    pub feature_v2: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemEnv {
    pub product_name: String,
    pub display_version: String,
    pub current_build: String,
    pub ubr: Option<u32>,
    pub user_sid: String,
    pub machine_id_raw: Option<String>,
    pub machine_id_trimmed: Option<String>,
    /// `None` or `Some(0)` => legacy `UserChoice`; `Some(1)` => `UserChoiceLatest`.
    pub hash_version: Option<u32>,
    pub ucpd: UcpdStatus,
}

impl SystemEnv {
    pub fn uses_user_choice_latest(&self) -> bool {
        matches!(self.hash_version, Some(v) if v >= 1)
    }
}

pub fn get_current_user_sid() -> Result<String, String> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)
            .map_err(|e| format!("OpenProcessToken failed: {e}"))?;

        let mut size = 0u32;
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut size);
        let mut buf = vec![0u8; size as usize];
        let res = GetTokenInformation(
            token,
            TokenUser,
            Some(buf.as_mut_ptr() as *mut _),
            size,
            &mut size,
        );
        let _ = CloseHandle(token);
        res.map_err(|e| format!("GetTokenInformation failed: {e}"))?;

        let token_user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut sid_ptr = PWSTR::null();
        ConvertSidToStringSidW(token_user.User.Sid, &mut sid_ptr)
            .map_err(|e| format!("ConvertSidToStringSidW failed: {e}"))?;

        let sid = sid_ptr
            .to_string()
            .map_err(|e| format!("SID UTF-16 decode error: {e}"))?;
        let _ = LocalFree(HLOCAL(sid_ptr.0 as *mut _));
        Ok(sid)
    }
}

pub fn strip_outer_braces(value: &str) -> String {
    if value.len() >= 2 && value.starts_with('{') && value.ends_with('}') {
        value[1..value.len() - 1].to_string()
    } else {
        value.to_string()
    }
}

fn probe_ucpd() -> UcpdStatus {
    let start_type = query_dword(
        HKEY_LOCAL_MACHINE,
        r"SYSTEM\CurrentControlSet\Services\UCPD",
        "Start",
    )
    .ok();
    let feature_v2 = query_dword(
        HKEY_LOCAL_MACHINE,
        r"SYSTEM\CurrentControlSet\Services\UCPD",
        "FeatureV2",
    )
    .ok();

    let mut installed = start_type.is_some();
    let mut running = false;

    unsafe {
        if let Ok(scm) = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) {
            let svc_name = to_wide_null("UCPD");
            if let Ok(svc) = OpenServiceW(scm, PCWSTR(svc_name.as_ptr()), SERVICE_QUERY_STATUS) {
                installed = true;
                let mut status = SERVICE_STATUS::default();
                if QueryServiceStatus(svc, &mut status).is_ok() {
                    running = status.dwCurrentState == SERVICE_RUNNING;
                }
                let _ = CloseServiceHandle(svc);
            }
            let _ = CloseServiceHandle(scm);
        }
    }

    UcpdStatus {
        installed,
        running,
        start_type,
        feature_v2,
    }
}

pub fn probe_system_env() -> Result<SystemEnv, String> {
    let cv_key = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let raw_product_name = query_string(HKEY_LOCAL_MACHINE, cv_key, "ProductName")
        .unwrap_or_else(|_| "Windows".into());
    let display_version =
        query_string(HKEY_LOCAL_MACHINE, cv_key, "DisplayVersion").unwrap_or_default();
    let current_build =
        query_string(HKEY_LOCAL_MACHINE, cv_key, "CurrentBuildNumber").unwrap_or_default();
    let ubr = query_dword(HKEY_LOCAL_MACHINE, cv_key, "UBR").ok();

    // Windows 11 keeps "Windows 10 ..." in CurrentVersion\ProductName for legacy compat.
    let build_num = current_build.trim().parse::<u32>().unwrap_or(0);
    let product_name = if build_num >= 22000 && raw_product_name.starts_with("Windows 10") {
        raw_product_name.replacen("Windows 10", "Windows 11", 1)
    } else {
        raw_product_name
    };

    let user_sid = get_current_user_sid()?;
    let machine_id_raw = query_string(
        HKEY_LOCAL_MACHINE,
        r"SOFTWARE\Microsoft\SQMClient",
        "MachineId",
    )
    .ok();
    let machine_id_trimmed = machine_id_raw.as_deref().map(strip_outer_braces);

    let hash_ver_path = format!(
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\SystemProtectedUserData\{user_sid}\AnyoneRead\AppDefaults"
    );
    let hash_version = query_dword(HKEY_LOCAL_MACHINE, &hash_ver_path, "HashVersion").ok();

    let ucpd = probe_ucpd();

    Ok(SystemEnv {
        product_name,
        display_version,
        current_build,
        ubr,
        user_sid,
        machine_id_raw,
        machine_id_trimmed,
        hash_version,
        ucpd,
    })
}
