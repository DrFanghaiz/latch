//! In-app update check, WinHTTP streaming download, SHA-256 verification, and
//! distribution-aware upgrade handoff (NSIS installer, atomic Portable EXE swap, and MSI manual download guidance).
//!
//! Security & reliability invariants:
//! - Install commands NEVER accept download URLs or SHA-256 hashes from the frontend; they only
//!   consume the backend-stored `TrustedUpdatePlan` produced by `check_for_updates`.
//! - Initial URLs are strictly limited to Latch's official GitHub repo endpoints; shared GitHub
//!   asset CDN hosts are only accepted on HTTP redirects from an official initial URL.
//! - WinHTTP redirect suppression (`WINHTTP_OPTION_REDIRECT_POLICY_NEVER`) and timeouts fail closed.
//! - Download uses a unique non-overwriting file path and re-verifies SHA-256 on disk under
//!   read-only sharing before handoff; watchers are only stopped AFTER installer/relaunch spawn succeeds.

use super::AppState;
use das_core::crypto::Sha256Hasher;
use das_core::profile::{parse_utc_iso_epoch, utc_now_compact, utc_now_iso};
use das_core::reg::{query_string, to_wide_null, RegKey, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Url};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, BOOLEAN, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetOption, WinHttpSetTimeouts, WINHTTP_ACCESS_TYPE, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
    WINHTTP_FLAG_SECURE, WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
    WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_LOCATION,
    WINHTTP_QUERY_STATUS_CODE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FileDispositionInfo, FileRenameInfo, GetFileInformationByHandle, MoveFileExW,
    SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE, FILE_DISPOSITION_INFO,
    FILE_FLAGS_AND_ATTRIBUTES, FILE_READ_ATTRIBUTES, FILE_RENAME_INFO, FILE_SHARE_MODE,
    MOVE_FILE_FLAGS, OPEN_EXISTING,
};
use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

const LATEST_MANIFEST_URL: &str =
    "https://github.com/DrFanghaiz/latch/releases/latest/download/latest.json";
const GITHUB_RELEASE_API_URL: &str =
    "https://api.github.com/repos/DrFanghaiz/latch/releases/latest";
const RELEASE_PAGE_FALLBACK: &str = "https://github.com/DrFanghaiz/latch/releases/latest";
const AUTO_CHECK_INTERVAL_SECS: u64 = 24 * 60 * 60;
const MAX_REDIRECTS: usize = 6;
const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES: u64 = 150 * 1024 * 1024;
const MIN_DOWNLOAD_BYTES: u64 = 64 * 1024;
const REDIRECT_ASSET_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "github-releases.githubusercontent.com",
];
const BACKUP_MARKER: &str = ".latch-old-";
const FILE_SHARE_READ_ONLY: u32 = 1;

static TASK_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallKind {
    Nsis,
    Msi,
    Portable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateAssetInfo {
    pub name: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckInfo {
    pub current_version: String,
    pub latest_version: String,
    pub tag_name: String,
    pub has_update: bool,
    pub published_at: Option<String>,
    pub html_url: String,
    pub notes: String,
    pub install_kind: InstallKind,
    pub asset: Option<UpdateAssetInfo>,
    pub can_auto_install: bool,
    pub manual_only_code: Option<String>,
    pub manual_only_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProgressEvent {
    pub task_id: u64,
    pub latest_version: String,
    pub stage: String, // "downloading" | "verifying" | "installing" | "cancelled" | "error"
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
    pub error_code: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateTaskStatus {
    pub task_id: u64,
    pub active: bool,
    pub latest_version: Option<String>,
    pub progress: UpdateProgressEvent,
}

#[derive(Debug, Clone)]
pub(super) struct TrustedUpdatePlan {
    pub latest_version: String,
    pub install_kind: InstallKind,
    pub asset: UpdateAssetInfo,
}

pub(super) struct ActiveUpdateTask {
    pub task_id: u64,
    pub cancel: Arc<AtomicBool>,
    pub cancellable: bool,
    pub status: UpdateTaskStatus,
}

#[derive(Debug, Deserialize)]
struct LatestManifest {
    version: String,
    tag_name: Option<String>,
    published_at: Option<String>,
    html_url: Option<String>,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    assets: LatestManifestAssets,
}

#[derive(Debug, Default, Deserialize)]
struct LatestManifestAssets {
    nsis: Option<UpdateAssetInfo>,
    msi: Option<UpdateAssetInfo>,
    portable: Option<UpdateAssetInfo>,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseResponse {
    tag_name: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseAsset {
    name: String,
    size: u64,
    browser_download_url: String,
}

struct WinHttpHandle(*mut c_void);

impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

pub fn parse_strict_semver(raw: &str) -> Option<semver::Version> {
    let trimmed = raw.trim();
    let without_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    semver::Version::parse(without_v).ok()
}

pub fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    match (parse_strict_semver(a), parse_strict_semver(b)) {
        // SemVer 2.0.0 §10: build metadata MUST be ignored when determining version precedence.
        (Some(va), Some(vb)) => va.cmp_precedence(&vb),
        _ => std::cmp::Ordering::Equal,
    }
}

pub fn is_valid_sha256(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
}

fn parse_https_443(raw: &str) -> Result<(Url, String), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("更新地址格式无效".into());
    }
    let url = Url::parse(trimmed).map_err(|_| "无法解析更新地址".to_string())?;
    if url.scheme() != "https" {
        return Err("更新地址必须使用 HTTPS".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("更新地址不能包含凭据信息".into());
    }
    if let Some(port) = url.port() {
        if port != 443 {
            return Err("更新地址端口不受允许".into());
        }
    }
    let host = url
        .host_str()
        .ok_or_else(|| "更新地址缺少主机名".to_string())?
        .to_ascii_lowercase();
    Ok((url, host))
}

/// Validates an initial request URL: MUST point directly to Latch's official GitHub repo endpoints.
pub fn validate_official_initial_url(raw: &str) -> Result<Url, String> {
    let (url, host) = parse_https_443(raw)?;
    match host.as_str() {
        "github.com" if url.path().starts_with("/DrFanghaiz/latch/releases") => Ok(url),
        "api.github.com" if url.path().starts_with("/repos/DrFanghaiz/latch/releases") => Ok(url),
        _ => Err(format!("拒绝访问非官方 Latch 更新地址：{host}")),
    }
}

/// Validates a redirect hop returned by an official GitHub endpoint (allows GitHub release CDNs).
pub fn validate_redirect_url(raw: &str) -> Result<Url, String> {
    let (url, host) = parse_https_443(raw)?;
    if !REDIRECT_ASSET_HOSTS.contains(&host.as_str()) {
        return Err(format!("拒绝访问未在白名单内的重定向域名：{host}"));
    }
    if host == "github.com" && !url.path().starts_with("/DrFanghaiz/latch/releases") {
        return Err("重定向地址不属于 Latch 官方发布页面".into());
    }
    Ok(url)
}

pub fn parse_sha256sums(content: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let Some(hash) = parts.next().map(str::trim) else {
            continue;
        };
        let Some(name) = parts.next().map(|s| s.trim().trim_start_matches('*')) else {
            continue;
        };
        if is_valid_sha256(hash) && !name.is_empty() {
            map.insert(name.to_ascii_lowercase(), hash.to_ascii_lowercase());
        }
    }
    map
}

fn truncate_notes(raw: &str, max_chars: usize) -> String {
    let cleaned = raw.replace("\r\n", "\n").trim().to_string();
    if cleaned.chars().count() <= max_chars {
        return cleaned;
    }
    let mut out: String = cleaned.chars().take(max_chars).collect();
    out.push('…');
    out
}

fn normalize_dir_key(path: &Path) -> String {
    path.to_string_lossy()
        .trim()
        .trim_matches('"')
        .trim_end_matches(['\\', '/'])
        .to_ascii_lowercase()
}

fn matches_uninstall_location(
    hkey: windows::Win32::System::Registry::HKEY,
    subkey: &str,
    exe_dir: &str,
) -> Option<bool> {
    let display = query_string(hkey, subkey, "DisplayName").ok()?;
    if !display.trim().eq_ignore_ascii_case("Latch") {
        return None;
    }
    let loc = query_string(hkey, subkey, "InstallLocation").ok()?;
    if normalize_dir_key(Path::new(&loc)) != exe_dir {
        return None;
    }
    let uninstall = query_string(hkey, subkey, "UninstallString").unwrap_or_default();
    Some(uninstall.to_ascii_lowercase().contains("msiexec"))
}

/// Detects installation kind prioritizing Tauri's embedded bundle marker and explicit Windows
/// uninstall registration over directory heuristics.
pub fn detect_install_kind(storage_mode: &str, current_exe: &Path) -> InstallKind {
    match tauri::utils::platform::bundle_type() {
        Some(tauri::utils::config::BundleType::Nsis) => return InstallKind::Nsis,
        Some(tauri::utils::config::BundleType::Msi) => return InstallKind::Msi,
        _ => {}
    }
    let Some(exe_dir) = current_exe.parent() else {
        return InstallKind::Portable;
    };
    let exe_key = normalize_dir_key(exe_dir);
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let direct = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Latch";
        if let Some(is_msi) = matches_uninstall_location(root, direct, &exe_key) {
            return if is_msi {
                InstallKind::Msi
            } else {
                InstallKind::Nsis
            };
        }
        if let Ok(uninstall_root) =
            RegKey::open_read(root, r"Software\Microsoft\Windows\CurrentVersion\Uninstall")
        {
            for sub in uninstall_root.enum_subkeys() {
                let path = format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{sub}");
                if let Some(is_msi) = matches_uninstall_location(root, &path, &exe_key) {
                    return if is_msi {
                        InstallKind::Msi
                    } else {
                        InstallKind::Nsis
                    };
                }
            }
        }
    }
    if storage_mode == "portable" {
        return InstallKind::Portable;
    }
    if exe_dir.join("uninstall.exe").is_file() {
        return InstallKind::Nsis;
    }
    InstallKind::Portable
}

fn check_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(
        ".latch-update-probe-{}-{}.tmp",
        std::process::id(),
        utc_now_compact()
    ));
    match File::create_new(&probe) {
        Ok(f) => {
            drop(f);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn open_winhttp_session() -> Result<WinHttpHandle, String> {
    let agent = to_wide_null(&format!("Latch/{} (Windows)", env!("CARGO_PKG_VERSION")));
    let handle = unsafe {
        let h = WinHttpOpen(
            PCWSTR(agent.as_ptr()),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        );
        if h.is_null() {
            WinHttpOpen(
                PCWSTR(agent.as_ptr()),
                WINHTTP_ACCESS_TYPE(0),
                PCWSTR::null(),
                PCWSTR::null(),
                0,
            )
        } else {
            h
        }
    };
    if handle.is_null() {
        return Err(format!(
            "无法初始化网络会话：{}",
            windows::core::Error::from_win32()
        ));
    }
    let session = WinHttpHandle(handle);
    let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER.to_ne_bytes();
    unsafe {
        WinHttpSetTimeouts(session.0, 10_000, 10_000, 15_000, 30_000)
            .map_err(|e| format!("配置网络超时失败：{e}"))?;
        WinHttpSetOption(
            Some(session.0 as *const c_void),
            WINHTTP_OPTION_REDIRECT_POLICY,
            Some(&policy),
        )
        .map_err(|e| format!("配置重定向策略失败：{e}"))?;
    }
    Ok(session)
}

fn query_status_code(request: *mut c_void) -> Result<u16, String> {
    let mut status: u32 = 0;
    let mut len = std::mem::size_of::<u32>() as u32;
    let mut index = 0u32;
    unsafe {
        WinHttpQueryHeaders(
            request,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(&mut status as *mut u32 as *mut c_void),
            &mut len,
            &mut index,
        )
        .map_err(|e| format!("读取 HTTP 状态码失败：{e}"))?;
    }
    Ok(status as u16)
}

fn query_header_string(request: *mut c_void, query_flag: u32) -> Option<String> {
    let mut len = 0u32;
    let mut index = 0u32;
    let _ = unsafe {
        WinHttpQueryHeaders(
            request,
            query_flag,
            PCWSTR::null(),
            None,
            &mut len,
            &mut index,
        )
    };
    if len == 0 {
        return None;
    }
    let words = (len as usize / 2) + 1;
    let mut buf = vec![0u16; words];
    let mut actual_len = (words * 2) as u32;
    index = 0;
    unsafe {
        WinHttpQueryHeaders(
            request,
            query_flag,
            PCWSTR::null(),
            Some(buf.as_mut_ptr() as *mut c_void),
            &mut actual_len,
            &mut index,
        )
        .ok()?;
    }
    let count = (actual_len as usize / 2).min(buf.len());
    Some(String::from_utf16_lossy(&buf[..count]).trim().to_string())
}

struct OpenResponse {
    _session: WinHttpHandle,
    _connect: WinHttpHandle,
    request: WinHttpHandle,
    status: u16,
    content_length: Option<u64>,
}

fn winhttp_open_following_allowed_redirects(
    initial_url: &str,
    accept_header: &str,
) -> Result<OpenResponse, String> {
    let session = open_winhttp_session()?;
    let mut current = validate_official_initial_url(initial_url)?;

    for _ in 0..=MAX_REDIRECTS {
        let host = current
            .host_str()
            .ok_or_else(|| "更新地址缺少主机名".to_string())?;
        let port = current.port_or_known_default().unwrap_or(443);
        let mut target_path = current.path().to_string();
        if let Some(q) = current.query() {
            target_path.push('?');
            target_path.push_str(q);
        }

        let host_w = to_wide_null(host);
        let conn_raw = unsafe { WinHttpConnect(session.0, PCWSTR(host_w.as_ptr()), port, 0) };
        if conn_raw.is_null() {
            return Err(format!(
                "无法连接更新服务器：{host}（{}）",
                windows::core::Error::from_win32()
            ));
        }
        let connect = WinHttpHandle(conn_raw);

        let verb_w = to_wide_null("GET");
        let path_w = to_wide_null(&target_path);
        let req_raw = unsafe {
            WinHttpOpenRequest(
                connect.0,
                PCWSTR(verb_w.as_ptr()),
                PCWSTR(path_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                std::ptr::null(),
                WINHTTP_FLAG_SECURE,
            )
        };
        if req_raw.is_null() {
            return Err(format!(
                "创建更新请求失败：{}",
                windows::core::Error::from_win32()
            ));
        }
        let request = WinHttpHandle(req_raw);
        let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER.to_ne_bytes();
        unsafe {
            WinHttpSetOption(
                Some(request.0 as *const c_void),
                WINHTTP_OPTION_REDIRECT_POLICY,
                Some(&policy),
            )
            .map_err(|e| format!("配置请求重定向策略失败：{e}"))?;
        }

        let headers_utf16: Vec<u16> = format!("Accept: {accept_header}\r\n")
            .encode_utf16()
            .collect();
        unsafe {
            WinHttpSendRequest(request.0, Some(&headers_utf16), None, 0, 0, 0)
                .map_err(|e| format!("发送更新请求失败：{e}"))?;
            WinHttpReceiveResponse(request.0, std::ptr::null_mut())
                .map_err(|e| format!("等待更新服务器响应超时或失败：{e}"))?;
        }

        let status = query_status_code(request.0)?;
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            let loc = query_header_string(request.0, WINHTTP_QUERY_LOCATION)
                .ok_or_else(|| format!("更新服务器返回重定向（HTTP {status}）但缺少目标地址"))?;
            let resolved = current
                .join(&loc)
                .map_err(|_| "更新重定向地址无效".to_string())?;
            current = validate_redirect_url(resolved.as_str())?;
            continue;
        }

        let content_length = query_header_string(request.0, WINHTTP_QUERY_CONTENT_LENGTH)
            .and_then(|s| s.parse::<u64>().ok());
        return Ok(OpenResponse {
            _session: session,
            _connect: connect,
            request,
            status,
            content_length,
        });
    }

    Err("更新地址重定向次数过多".into())
}

fn winhttp_get_bytes(url: &str, accept: &str, max_bytes: usize) -> Result<(u16, Vec<u8>), String> {
    let resp = winhttp_open_following_allowed_redirects(url, accept)?;
    if resp.status != 200 {
        return Ok((resp.status, Vec::new()));
    }
    let mut out = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    loop {
        let mut avail = 0u32;
        unsafe {
            WinHttpQueryDataAvailable(resp.request.0, &mut avail)
                .map_err(|e| format!("读取响应大小失败：{e}"))?;
        }
        if avail == 0 {
            break;
        }
        let to_read = (avail as usize).min(buf.len()) as u32;
        let mut read = 0u32;
        unsafe {
            WinHttpReadData(
                resp.request.0,
                buf.as_mut_ptr() as *mut c_void,
                to_read,
                &mut read,
            )
            .map_err(|e| format!("读取更新信息失败：{e}"))?;
        }
        if read == 0 {
            break;
        }
        if out.len() + read as usize > max_bytes {
            return Err("更新清单体积超出安全限制".into());
        }
        out.extend_from_slice(&buf[..read as usize]);
    }
    Ok((resp.status, out))
}

/// Streams a download into an exclusively created file, verifies SHA-256 directly from disk under
/// read-only sharing (closing the TOCTOU window), and cleans up on any error or cancellation.
fn winhttp_download_to_exclusive_file<F>(
    url: &str,
    dest_path: &Path,
    fallback_total: u64,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(u64, String, File, FileIdentity), String>
where
    F: FnMut(u64, u64),
{
    let resp = winhttp_open_following_allowed_redirects(url, "application/octet-stream")?;
    if resp.status != 200 {
        return Err(format!("下载失败，服务器返回 HTTP {}", resp.status));
    }
    let total = resp.content_length.unwrap_or(fallback_total);
    if total > MAX_DOWNLOAD_BYTES {
        return Err("更新包体积超出安全上限，已中止下载".into());
    }

    let file = OpenOptions::new()
        .create_new(true)
        .access_mode(0x4000_0000 | DELETE.0 | FILE_READ_ATTRIBUTES.0) // GENERIC_WRITE | DELETE | FILE_READ_ATTRIBUTES
        .share_mode(0) // exclusive during write
        .open(dest_path)
        .map_err(|e| format!("无法创建临时更新文件：{e}"))?;
    let Some(dest_file_id) = file_identity_from_handle(HANDLE(file.as_raw_handle() as isize))
    else {
        let disp = FILE_DISPOSITION_INFO {
            DeleteFile: BOOLEAN(1),
        };
        unsafe {
            let _ = SetFileInformationByHandle(
                HANDLE(file.as_raw_handle() as isize),
                FileDispositionInfo,
                &disp as *const FILE_DISPOSITION_INFO as *const c_void,
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            );
        }
        return Err("无法读取临时更新文件标识".to_string());
    };
    let mut writer = BufWriter::with_capacity(64 * 1024, file);
    let mut downloaded = 0u64;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut buf = [0u8; 32 * 1024];

    let write_res = (|| -> Result<u64, String> {
        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("__CANCELLED__".into());
            }
            let mut avail = 0u32;
            unsafe {
                WinHttpQueryDataAvailable(resp.request.0, &mut avail)
                    .map_err(|e| format!("下载中断：{e}"))?;
            }
            if avail == 0 {
                break;
            }
            let to_read = (avail as usize).min(buf.len()) as u32;
            let mut read = 0u32;
            unsafe {
                WinHttpReadData(
                    resp.request.0,
                    buf.as_mut_ptr() as *mut c_void,
                    to_read,
                    &mut read,
                )
                .map_err(|e| format!("读取下载数据失败：{e}"))?;
            }
            if read == 0 {
                break;
            }
            let slice = &buf[..read as usize];
            downloaded += slice.len() as u64;
            if downloaded > MAX_DOWNLOAD_BYTES {
                return Err("下载数据超过安全大小上限，已中止".into());
            }
            writer
                .write_all(slice)
                .map_err(|e| format!("写入临时更新文件失败：{e}"))?;

            if last_emit.elapsed() >= Duration::from_millis(120)
                || (total > 0 && downloaded >= total)
            {
                on_progress(downloaded, total.max(downloaded));
                last_emit = Instant::now();
            }
        }

        if downloaded < MIN_DOWNLOAD_BYTES {
            return Err("下载文件体积异常偏小，已放弃安装".into());
        }
        writer
            .flush()
            .and_then(|_| writer.into_inner().map_err(|e| e.into_error()))
            .and_then(|f| f.sync_all())
            .map_err(|e| format!("刷盘临时更新文件失败：{e}"))?;
        Ok(downloaded)
    })();

    let bytes_written = match write_res {
        Ok(n) => n,
        Err(e) => {
            let _ = delete_file_if_identity_matches(dest_path, dest_file_id);
            return Err(e);
        }
    };

    if cancel_flag.load(Ordering::SeqCst) {
        let _ = delete_file_if_identity_matches(dest_path, dest_file_id);
        return Err("__CANCELLED__".into());
    }

    // Re-hash directly from disk with read-only sharing (blocks concurrent writers), confirm
    // the reopened file has the exact NTFS identity we wrote, and return the guard handle.
    match hash_file_sha256_readonly(dest_path) {
        Ok((sha, guard_file)) => {
            if file_identity_from_handle(HANDLE(guard_file.as_raw_handle() as isize))
                != Some(dest_file_id)
            {
                drop(guard_file);
                return Err("临时更新文件在校验前发生外部变动，已中止安装".into());
            }
            Ok((bytes_written, sha, guard_file, dest_file_id))
        }
        Err(e) => {
            let _ = delete_file_if_identity_matches(dest_path, dest_file_id);
            Err(e)
        }
    }
}

/// Computes the SHA-256 of an on-disk file while holding a read-only share lock (`FILE_SHARE_READ`).
fn hash_file_sha256_readonly(path: &Path) -> Result<(String, File), String> {
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ_ONLY)
        .open(path)
        .map_err(|e| format!("无法打开下载文件校验：{e}"))?;
    let mut hasher = Sha256Hasher::new()?;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取下载文件校验失败：{e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n])?;
    }
    Ok((hasher.finalize_hex()?, file))
}

fn pick_manifest_asset(
    assets: &LatestManifestAssets,
    kind: InstallKind,
) -> Option<UpdateAssetInfo> {
    match kind {
        InstallKind::Nsis => assets.nsis.clone(),
        InstallKind::Msi => assets.msi.clone(),
        InstallKind::Portable => assets.portable.clone(),
    }
}

fn pick_github_asset(
    assets: &[GithubReleaseAsset],
    kind: InstallKind,
) -> Option<&GithubReleaseAsset> {
    assets.iter().find(|a| {
        let lower = a.name.to_ascii_lowercase();
        match kind {
            InstallKind::Nsis => lower.ends_with("-setup.exe"),
            InstallKind::Msi => lower.ends_with(".msi"),
            InstallKind::Portable => lower.ends_with("-portable.exe"),
        }
    })
}

struct RawReleaseMeta {
    latest_version: String,
    tag_name: String,
    published_at: Option<String>,
    html_url: String,
    notes: String,
}

fn finalize_update_info(
    current_version: String,
    meta: RawReleaseMeta,
    install_kind: InstallKind,
    asset: Option<UpdateAssetInfo>,
    exe_dir: Option<&Path>,
) -> UpdateCheckInfo {
    let RawReleaseMeta {
        latest_version,
        tag_name,
        published_at,
        html_url,
        notes,
    } = meta;
    let has_update =
        compare_semver(&latest_version, &current_version) == std::cmp::Ordering::Greater;
    let safe_html_url = if validate_official_initial_url(&html_url).is_ok() {
        html_url
    } else {
        RELEASE_PAGE_FALLBACK.to_string()
    };

    let mut valid_asset = None;
    let mut manual_only_code = None;
    let mut manual_only_reason = None;
    if has_update {
        match asset {
            Some(a) => {
                if validate_official_initial_url(&a.url).is_err() {
                    manual_only_code = Some("untrusted_url".into());
                    manual_only_reason =
                        Some("下载链接未指向官方发布地址，请手动前往发布页下载".into());
                } else if !is_valid_sha256(&a.sha256) {
                    manual_only_code = Some("missing_sha256".into());
                    manual_only_reason =
                        Some("发布包缺少 SHA-256 校验值，请手动前往发布页下载".into());
                } else if install_kind == InstallKind::Msi {
                    // MSI upgrades run asynchronously via `msiexec.exe` after Latch exits, so
                    // keeping an in-process read lock until msiexec reads the file without causing
                    // FilesInUse requires an external helper; guide MSI builds to manual download.
                    valid_asset = Some(a);
                    manual_only_code = Some("msi_manual_install".into());
                    manual_only_reason = Some("MSI 安装版请前往发布页手动下载安装包升级，以保证 Windows Installer 完整校验".into());
                } else if install_kind == InstallKind::Portable
                    && exe_dir.is_some_and(|d| !check_dir_writable(d))
                {
                    valid_asset = Some(a);
                    manual_only_code = Some("dir_not_writable".into());
                    manual_only_reason =
                        Some("当前免安装版所在目录没有写入权限，请手动下载替换".into());
                } else {
                    valid_asset = Some(a);
                }
            }
            None => {
                manual_only_code = Some("missing_asset".into());
                manual_only_reason =
                    Some("当前版本未附带匹配的安装文件，请前往发布页手动下载".into());
            }
        }
    }

    let can_auto_install = has_update && valid_asset.is_some() && manual_only_code.is_none();
    UpdateCheckInfo {
        current_version,
        latest_version,
        tag_name,
        has_update,
        published_at,
        html_url: safe_html_url,
        notes: truncate_notes(&notes, 1600),
        install_kind,
        asset: valid_asset,
        can_auto_install,
        manual_only_code,
        manual_only_reason,
    }
}

fn try_fetch_manifest(
    current_version: &str,
    install_kind: InstallKind,
    exe_dir: Option<&Path>,
) -> Result<Option<UpdateCheckInfo>, String> {
    let (status, bytes) =
        winhttp_get_bytes(LATEST_MANIFEST_URL, "application/json", MAX_MANIFEST_BYTES)?;
    if status != 200 {
        return Ok(None);
    }
    let manifest: LatestManifest =
        serde_json::from_slice(&bytes).map_err(|e| format!("解析更新清单失败：{e}"))?;
    let parsed_ver = parse_strict_semver(&manifest.version)
        .ok_or_else(|| "更新清单版本号格式无效".to_string())?;
    let version = parsed_ver.to_string();
    let tag_name = manifest
        .tag_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("v{version}"));
    let html_url = manifest
        .html_url
        .unwrap_or_else(|| format!("https://github.com/DrFanghaiz/latch/releases/tag/{tag_name}"));
    let asset = pick_manifest_asset(&manifest.assets, install_kind);
    let info = finalize_update_info(
        current_version.to_string(),
        RawReleaseMeta {
            latest_version: version,
            tag_name,
            published_at: manifest.published_at,
            html_url,
            notes: manifest.notes,
        },
        install_kind,
        asset,
        exe_dir,
    );
    // If the static manifest reports an update but has missing/untrusted/unhashed asset metadata,
    // fall back to the official GitHub Releases API + SHA256SUMS.txt.
    if info.has_update
        && matches!(
            info.manual_only_code.as_deref(),
            Some("missing_asset" | "untrusted_url" | "missing_sha256")
        )
    {
        return Err("更新清单缺少有效的目标产物元数据，回退到官方 API".into());
    }
    Ok(Some(info))
}

fn fetch_update_info(storage_mode: &str) -> Result<UpdateCheckInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let current_exe = std::env::current_exe().unwrap_or_default();
    let install_kind = detect_install_kind(storage_mode, &current_exe);
    let exe_dir = current_exe.parent();

    // 1. Primary path: static latest.json (avoids GitHub API rate limits).
    // If latest.json returns non-200 OR fails to parse/connect, fall back to Releases API.
    if let Ok(Some(info)) = try_fetch_manifest(&current_version, install_kind, exe_dir) {
        return Ok(info);
    }

    // 2. Fallback path: GitHub Releases REST API + SHA256SUMS.txt
    let (api_status, api_bytes) = winhttp_get_bytes(
        GITHUB_RELEASE_API_URL,
        "application/vnd.github+json",
        MAX_MANIFEST_BYTES,
    )?;
    if api_status == 404 {
        return Err("暂未发布公开版本".into());
    }
    if api_status == 403 {
        return Err("GitHub 接口请求频率受限，请稍后再试".into());
    }
    if api_status != 200 {
        return Err(format!("检查更新失败（HTTP {api_status}）"));
    }

    let release: GithubReleaseResponse =
        serde_json::from_slice(&api_bytes).map_err(|e| format!("解析发布信息失败：{e}"))?;
    let tag_name = release
        .tag_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "响应中缺少版本标签".to_string())?;
    let parsed_ver = parse_strict_semver(&tag_name)
        .ok_or_else(|| format!("发布标签版本号格式无效：{tag_name}"))?;
    let latest_version = parsed_ver.to_string();
    let html_url = release
        .html_url
        .unwrap_or_else(|| format!("https://github.com/DrFanghaiz/latch/releases/tag/{tag_name}"));

    let mut asset_info = None;
    if compare_semver(&latest_version, &current_version) == std::cmp::Ordering::Greater {
        if let Some(matched) = pick_github_asset(&release.assets, install_kind) {
            let mut sha = String::new();
            if let Some(sums_asset) = release
                .assets
                .iter()
                .find(|a| a.name.eq_ignore_ascii_case("SHA256SUMS.txt"))
            {
                if let Ok((200, sum_bytes)) =
                    winhttp_get_bytes(&sums_asset.browser_download_url, "text/plain", 256 * 1024)
                {
                    if let Ok(text) = String::from_utf8(sum_bytes) {
                        let sums = parse_sha256sums(&text);
                        if let Some(found) = sums.get(&matched.name.to_ascii_lowercase()) {
                            sha = found.clone();
                        }
                    }
                }
            }
            asset_info = Some(UpdateAssetInfo {
                name: matched.name.clone(),
                url: matched.browser_download_url.clone(),
                sha256: sha,
                size: matched.size,
            });
        }
    }

    Ok(finalize_update_info(
        current_version,
        RawReleaseMeta {
            latest_version,
            tag_name,
            published_at: release.published_at,
            html_url,
            notes: release.body.unwrap_or_default(),
        },
        install_kind,
        asset_info,
        exe_dir,
    ))
}

fn make_tx_backup_path(current_exe: &Path) -> Result<(PathBuf, String), String> {
    let dir = current_exe
        .parent()
        .ok_or_else(|| "无法确定程序所在目录".to_string())?;
    let base_name = current_exe
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的程序文件名".to_string())?;
    let backup_name = format!(
        "{base_name}{BACKUP_MARKER}{}-{}",
        std::process::id(),
        utc_now_compact()
    );
    Ok((dir.join(&backup_name), backup_name))
}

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

pub type FileIdentity = (u32, u32, u32);

struct OwnedWinHandle(HANDLE);
impl Drop for OwnedWinHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

fn file_identity_from_handle(handle: HANDLE) -> Option<FileIdentity> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe {
        GetFileInformationByHandle(handle, &mut info).ok()?;
    }
    Some((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

#[cfg(test)]
fn file_identity(path: &Path) -> Option<FileIdentity> {
    let f = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ_ONLY)
        .open(path)
        .ok()?;
    file_identity_from_handle(HANDLE(f.as_raw_handle() as isize))
}

fn open_exclusive_for_meta_and_delete(path: &Path) -> Result<OwnedWinHandle, String> {
    let wide = to_wide_null(&path.to_string_lossy());
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wide.as_ptr()),
            (DELETE | FILE_READ_ATTRIBUTES).0,
            FILE_SHARE_MODE(0), // exclusive: blocks any concurrent rename/write/delete
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
        .map_err(|e| format!("{e}"))?
    };
    Ok(OwnedWinHandle(handle))
}

/// Handle-bound TOCTOU-free non-overwriting rename: opens `src` exclusively, verifies its NTFS
/// file identity on THAT handle, and calls `SetFileInformationByHandle(FileRenameInfo)` with
/// `ReplaceIfExists = FALSE` on THAT exact handle.
fn rename_if_identity_matches(
    src: &Path,
    expected_id: FileIdentity,
    dst: &Path,
) -> Result<bool, String> {
    let handle = open_exclusive_for_meta_and_delete(src)?;
    if file_identity_from_handle(handle.0) != Some(expected_id) {
        return Ok(false);
    }
    let dst_utf16: Vec<u16> = dst.to_string_lossy().encode_utf16().collect();
    if dst_utf16.is_empty() {
        return Err("目标路径为空".into());
    }
    let header_size = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let name_bytes = dst_utf16.len() * std::mem::size_of::<u16>();
    let total_bytes = header_size + name_bytes + std::mem::size_of::<u16>();
    let words = total_bytes.div_ceil(std::mem::size_of::<u64>());
    let mut buf = vec![0u64; words];
    unsafe {
        let info = buf.as_mut_ptr() as *mut FILE_RENAME_INFO;
        (*info).Anonymous.ReplaceIfExists = BOOLEAN(0);
        (*info).RootDirectory = HANDLE(0);
        (*info).FileNameLength = name_bytes as u32;
        let name_dst = (buf.as_mut_ptr() as *mut u8).add(header_size) as *mut u16;
        std::ptr::copy_nonoverlapping(dst_utf16.as_ptr(), name_dst, dst_utf16.len());
        SetFileInformationByHandle(
            handle.0,
            FileRenameInfo,
            buf.as_ptr() as *const c_void,
            total_bytes as u32,
        )
        .map_err(|e| format!("{e}"))?;
    }
    Ok(true)
}

/// Handle-bound TOCTOU-free delete: opens `path` exclusively, verifies its NTFS file identity on
/// THAT handle, and sets `FileDispositionInfo { DeleteFile: TRUE }` on THAT exact handle.
fn delete_file_if_identity_matches(path: &Path, expected_id: FileIdentity) -> Result<bool, String> {
    let handle = open_exclusive_for_meta_and_delete(path)?;
    if file_identity_from_handle(handle.0) != Some(expected_id) {
        return Ok(false);
    }
    let disp = FILE_DISPOSITION_INFO {
        DeleteFile: BOOLEAN(1),
    };
    unsafe {
        SetFileInformationByHandle(
            handle.0,
            FileDispositionInfo,
            &disp as *const FILE_DISPOSITION_INFO as *const c_void,
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
        .map_err(|e| format!("{e}"))?;
    }
    Ok(true)
}

/// Atomically swaps a running portable executable on Windows using a transaction-unique backup
/// filename without ever overwriting existing backup files. Binds the replacement move directly
/// to the download-verified `expected_new_id` via handle-bound `rename_if_identity_matches` so
/// no path-based TOCTOU window exists between verification, swap, and rollback.
pub fn swap_portable_executable(
    current_exe: &Path,
    verified_new: &Path,
    expected_new_id: FileIdentity,
) -> Result<(PathBuf, String), String> {
    let (backup_path, backup_name) = make_tx_backup_path(current_exe)?;
    rename_no_replace(current_exe, &backup_path)
        .map_err(|e| format!("无法准备主程序替换（目录可能受限或被占用）：{e}"))?;
    let place_res = match rename_if_identity_matches(verified_new, expected_new_id, current_exe) {
        Ok(true) => Ok(()),
        Ok(false) => Err("待替换程序文件身份已变动，已拒绝替换".to_string()),
        Err(e) => Err(e),
    };
    if let Err(e) = place_res {
        match rename_no_replace(&backup_path, current_exe) {
            Ok(()) => return Err(format!("写入新版程序失败，已还原原程序：{e}")),
            Err(rb) => {
                return Err(format!(
                    "写入新版程序失败（{e}），且自动还原原程序也失败（{rb}）。原程序备份保留在：{}",
                    backup_path.display()
                ));
            }
        }
    }
    Ok((backup_path, backup_name))
}

/// Strictly validates that `name` is an exact transaction backup created for `current_exe` and
/// `wait_pid`: `<exe_file_name>.latch-old-<wait_pid>-<YYYYMMDD-HHMMSS-mmm>`.
fn validate_cleanup_backup_name(current_exe: &Path, wait_pid: u32, name: &str) -> bool {
    if name.is_empty() || name.contains(['\\', '/', ':', '\0']) || name.starts_with('.') {
        return false;
    }
    let Some(exe_name) = current_exe.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let expected_prefix = format!("{exe_name}{BACKUP_MARKER}{wait_pid}-");
    if name.len() != expected_prefix.len() + 19 {
        return false;
    }
    let Some(prefix) = name.get(..expected_prefix.len()) else {
        return false;
    };
    if !prefix.eq_ignore_ascii_case(&expected_prefix) {
        return false;
    }
    let ts = &name[expected_prefix.len()..];
    let bytes = ts.as_bytes();
    bytes.len() == 19
        && bytes[0..8].iter().all(u8::is_ascii_digit)
        && bytes[8] == b'-'
        && bytes[9..15].iter().all(u8::is_ascii_digit)
        && bytes[15] == b'-'
        && bytes[16..19].iter().all(u8::is_ascii_digit)
}

/// Called at process startup *before* initializing single-instance lock.
/// Default-deny cleanup: ONLY removes the transaction-specific backup when BOTH a valid
/// `--wait-pid` and strictly matching `--cleanup-old-name` are passed AND `OpenProcess` +
/// `WaitForSingleObject` return `WAIT_OBJECT_0`. In all other cases the backup is safely kept.
pub fn handle_post_update_startup() {
    let args: Vec<String> = std::env::args().collect();
    let Some(pid) = args
        .windows(2)
        .find(|w| w[0] == "--wait-pid")
        .and_then(|w| w[1].parse::<u32>().ok())
        .filter(|&p| p != 0 && p != std::process::id())
    else {
        return;
    };
    let Some(cleanup_name) = args
        .windows(2)
        .find(|w| w[0] == "--cleanup-old-name")
        .map(|w| w[1].clone())
    else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if !validate_cleanup_backup_name(&exe, pid, &cleanup_name) {
        return;
    }

    let old_exited = unsafe {
        match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            Ok(handle) => {
                let wait = WaitForSingleObject(handle, 12_000);
                let _ = CloseHandle(handle);
                wait == WAIT_OBJECT_0
            }
            Err(_) => false,
        }
    };

    if old_exited {
        if let Some(dir) = exe.parent() {
            let backup = dir.join(&cleanup_name);
            if backup.is_file() && fs::remove_file(&backup).is_err() {
                std::thread::spawn(move || {
                    for _ in 0..20 {
                        std::thread::sleep(Duration::from_millis(250));
                        if !backup.exists() || fs::remove_file(&backup).is_ok() {
                            break;
                        }
                    }
                });
            }
        }
    }
}

#[derive(Clone)]
struct ProgressEmitter {
    app: AppHandle,
    state: Arc<AppState>,
    task_id: u64,
    latest_version: String,
}

impl ProgressEmitter {
    fn emit(
        &self,
        active: bool,
        stage: &str,
        downloaded: u64,
        total: u64,
        error_code: Option<&str>,
        message: Option<String>,
    ) {
        let percent = downloaded
            .saturating_mul(100)
            .checked_div(total)
            .unwrap_or(0)
            .min(100) as u8;
        let progress = UpdateProgressEvent {
            task_id: self.task_id,
            latest_version: self.latest_version.clone(),
            stage: stage.to_string(),
            downloaded,
            total,
            percent,
            error_code: error_code.map(str::to_string),
            message,
        };
        let mut should_emit = false;
        if let Some(task) = self.state.update_task.lock().unwrap().as_mut() {
            if task.task_id == self.task_id {
                task.status.active = active;
                if !active || stage == "installing" {
                    task.cancellable = false;
                }
                task.status.progress = progress.clone();
                should_emit = true;
            }
        }
        if should_emit {
            let _ = self.app.emit("latch://update-progress", progress);
        }
    }
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn should_throttle_auto_check(last_check_iso: Option<&str>, now_secs: u64) -> bool {
    let Some(last_iso) = last_check_iso else {
        return false;
    };
    let Some(last_secs) = parse_utc_iso_epoch(last_iso) else {
        return false;
    };
    now_secs.saturating_sub(last_secs) < AUTO_CHECK_INTERVAL_SECS
}

#[tauri::command]
pub(super) async fn check_for_updates(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    auto_check: Option<bool>,
) -> Result<Option<UpdateCheckInfo>, String> {
    let is_auto = auto_check.unwrap_or(false);
    let state = state.inner().clone();

    if state
        .update_check_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        if is_auto {
            return Ok(None);
        }
        return Err("正在检查更新，请稍候".into());
    }

    struct CheckGuard(Arc<AppState>);
    impl Drop for CheckGuard {
        fn drop(&mut self) {
            self.0
                .update_check_in_progress
                .store(false, Ordering::SeqCst);
        }
    }
    let _check_guard = CheckGuard(state.clone());

    {
        let now_secs = now_epoch_secs();
        let mut guard = state.settings.lock().unwrap();
        let mem_last = state.last_auto_check_epoch.load(Ordering::SeqCst);
        let throttled_in_mem =
            mem_last > 0 && now_secs.saturating_sub(mem_last) < AUTO_CHECK_INTERVAL_SECS;
        if is_auto
            && (!guard.auto_check_updates
                || throttled_in_mem
                || should_throttle_auto_check(guard.last_update_check_at.as_deref(), now_secs))
        {
            return Ok(None);
        }
        // Record check attempt timestamp atomically before network I/O so weak networks or
        // restarts cannot bypass the 24h cadence. If persisting fails during an automatic check,
        // still enforce the in-process 24h throttle and abort without hitting the network.
        let next = super::AppSettings {
            last_update_check_at: Some(utc_now_iso()),
            ..guard.clone()
        };
        match state.persist_settings(&next) {
            Ok(()) => {
                *guard = next;
                state
                    .last_auto_check_epoch
                    .store(now_secs, Ordering::SeqCst);
            }
            Err(e) => {
                state
                    .last_auto_check_epoch
                    .store(now_secs, Ordering::SeqCst);
                if is_auto {
                    return Err(format!("无法写入自动检查时间，已跳过本次自动检查：{e}"));
                }
            }
        }
    }

    let storage_mode = state.storage_mode.read().unwrap().clone();
    let info = tauri::async_runtime::spawn_blocking(move || fetch_update_info(&storage_mode))
        .await
        .map_err(|e| format!("检查更新任务异常：{e}"))??;

    // Store the trusted backend-verified update plan so `download_and_install_update` never
    // trusts URLs or SHA-256 hashes supplied by the frontend.
    {
        let mut trusted = state.trusted_update.lock().unwrap();
        if info.has_update && info.can_auto_install {
            if let Some(asset) = info.asset.clone() {
                *trusted = Some(TrustedUpdatePlan {
                    latest_version: info.latest_version.clone(),
                    install_kind: info.install_kind,
                    asset,
                });
            } else {
                *trusted = None;
            }
        } else {
            *trusted = None;
        }
    }
    let _ = app.emit("latch://state-changed", ());
    Ok(Some(info))
}

#[tauri::command]
pub(super) fn get_update_status(
    state: tauri::State<'_, Arc<AppState>>,
) -> Option<UpdateTaskStatus> {
    state
        .update_task
        .lock()
        .unwrap()
        .as_ref()
        .map(|t| t.status.clone())
}

#[tauri::command]
pub(super) fn cancel_update_download(state: tauri::State<'_, Arc<AppState>>) {
    let task_slot = state.update_task.lock().unwrap();
    if let Some(task) = task_slot.as_ref() {
        if task.status.active && task.cancellable {
            task.cancel.store(true, Ordering::SeqCst);
        }
    }
}

#[tauri::command]
pub(super) async fn download_and_install_update(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    expected_version: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    let plan = {
        let guard = state.trusted_update.lock().unwrap();
        let Some(plan) = guard.clone() else {
            return Err("请先点击「检查更新」获取官方版本信息".into());
        };
        if plan.latest_version != expected_version.trim() {
            return Err("目标版本与最近一次检查结果不一致，请重新检查更新".into());
        }
        plan
    };

    let current_version = env!("CARGO_PKG_VERSION");
    if compare_semver(&plan.latest_version, current_version) != std::cmp::Ordering::Greater {
        return Err("当前已是最新版本，无需更新".into());
    }
    if plan.install_kind == InstallKind::Msi {
        return Err("MSI 安装版请前往发布页手动下载安装包升级".into());
    }
    validate_official_initial_url(&plan.asset.url)?;
    if !is_valid_sha256(&plan.asset.sha256) {
        return Err("更新包缺少有效的 SHA-256 校验值，已取消安装".into());
    }

    let task_id = TASK_SEQ.fetch_add(1, Ordering::Relaxed);
    let cancel_token = Arc::new(AtomicBool::new(false));
    {
        let mut task_slot = state.update_task.lock().unwrap();
        if task_slot.as_ref().is_some_and(|t| t.status.active) {
            return Err("已有更新正在下载，请稍候".into());
        }
        *task_slot = Some(ActiveUpdateTask {
            task_id,
            cancel: cancel_token.clone(),
            cancellable: true,
            status: UpdateTaskStatus {
                task_id,
                active: true,
                latest_version: Some(plan.latest_version.clone()),
                progress: UpdateProgressEvent {
                    task_id,
                    latest_version: plan.latest_version.clone(),
                    stage: "downloading".into(),
                    downloaded: 0,
                    total: plan.asset.size,
                    percent: 0,
                    error_code: None,
                    message: None,
                },
            },
        });
    }

    struct ActiveTaskGuard {
        state: Arc<AppState>,
        task_id: u64,
    }
    impl Drop for ActiveTaskGuard {
        fn drop(&mut self) {
            if let Some(task) = self.state.update_task.lock().unwrap().as_mut() {
                if task.task_id == self.task_id {
                    task.status.active = false;
                    task.cancellable = false;
                }
            }
        }
    }
    let _active_guard = ActiveTaskGuard {
        state: state.clone(),
        task_id,
    };
    let emitter = ProgressEmitter {
        app: app.clone(),
        state: state.clone(),
        task_id,
        latest_version: plan.latest_version.clone(),
    };

    let current_exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?;
    let safe_ver: String = plan
        .latest_version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect();
    let tx_id = format!("{}-{}-{}", std::process::id(), utc_now_compact(), task_id);

    let (dest_path, owned_dir) = match plan.install_kind {
        InstallKind::Portable => {
            let dir = current_exe
                .parent()
                .ok_or_else(|| "无法定位免安装版所在目录".to_string())?;
            if !check_dir_writable(dir) {
                let msg = "当前程序目录没有写入权限，请手动下载替换".to_string();
                emitter.emit(
                    false,
                    "error",
                    0,
                    plan.asset.size,
                    Some("dir_not_writable"),
                    Some(msg.clone()),
                );
                return Err(msg);
            }
            (
                dir.join(format!(".latch-update-{safe_ver}-{tx_id}.tmp")),
                None,
            )
        }
        InstallKind::Nsis => {
            let root = std::env::temp_dir().join("LatchUpdate");
            if let Err(e) = fs::create_dir_all(&root) {
                let msg = format!("无法准备临时下载目录：{e}");
                emitter.emit(
                    false,
                    "error",
                    0,
                    plan.asset.size,
                    Some("download_failed"),
                    Some(msg.clone()),
                );
                return Err(msg);
            }
            let tx_dir = root.join(&tx_id);
            // Exclusively create our transaction dir so cleanup ONLY ever touches a dir this task created.
            if let Err(e) = fs::create_dir(&tx_dir) {
                let msg = format!("无法创建独立更新目录：{e}");
                emitter.emit(
                    false,
                    "error",
                    0,
                    plan.asset.size,
                    Some("download_failed"),
                    Some(msg.clone()),
                );
                return Err(msg);
            }
            (
                tx_dir.join(format!("Latch_{safe_ver}_x64-setup.exe")),
                Some(tx_dir),
            )
        }
        InstallKind::Msi => unreachable!("MSI rejected above"),
    };

    // Only remove empty exclusively-created transaction dir (NEVER `remove_dir_all` which could
    // delete externally added files inside the directory).
    let cleanup_owned_dir = |tx_dir: Option<&PathBuf>| {
        if let Some(d) = tx_dir {
            let _ = fs::remove_dir(d);
        }
    };
    let cleanup_owned_artifacts =
        |dest: &Path, dest_id: FileIdentity, tx_dir: Option<&PathBuf>| -> bool {
            let deleted = delete_file_if_identity_matches(dest, dest_id).unwrap_or(false);
            cleanup_owned_dir(tx_dir);
            deleted
        };

    emitter.emit(true, "downloading", 0, plan.asset.size, None, None);

    let emitter_dl = emitter.clone();
    let cancel_dl = cancel_token.clone();
    let url = plan.asset.url.clone();
    let expected_size = plan.asset.size;
    let dl_dest = dest_path.clone();

    let download_res = match tauri::async_runtime::spawn_blocking(move || {
        winhttp_download_to_exclusive_file(
            &url,
            &dl_dest,
            expected_size,
            &cancel_dl,
            |done, total| {
                emitter_dl.emit(true, "downloading", done, total, None, None);
            },
        )
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            cleanup_owned_dir(owned_dir.as_ref());
            let msg = format!("下载线程异常：{e}");
            emitter.emit(
                false,
                "error",
                0,
                plan.asset.size,
                Some("download_failed"),
                Some(msg.clone()),
            );
            return Err(msg);
        }
    };

    // If download failed, `winhttp_download_to_exclusive_file` already removed `dest_path` ONLY
    // if `create_new(true)` succeeded and its NTFS identity matched. Outer cleanup only removes
    // our exclusively created empty dir.
    let (downloaded_bytes, actual_sha256, guard_file, dest_file_id) = match download_res {
        Ok(res) => res,
        Err(e) if e == "__CANCELLED__" => {
            cleanup_owned_dir(owned_dir.as_ref());
            emitter.emit(
                false,
                "cancelled",
                0,
                plan.asset.size,
                Some("cancelled"),
                Some("已取消下载".into()),
            );
            return Err("已取消下载".into());
        }
        Err(e) => {
            cleanup_owned_dir(owned_dir.as_ref());
            emitter.emit(
                false,
                "error",
                0,
                plan.asset.size,
                Some("download_failed"),
                Some(e.clone()),
            );
            return Err(e);
        }
    };
    let mut guard_file = Some(guard_file);

    emitter.emit(
        true,
        "verifying",
        downloaded_bytes,
        downloaded_bytes,
        None,
        Some("正在校验 SHA-256…".into()),
    );

    if cancel_token.load(Ordering::SeqCst) {
        drop(guard_file.take());
        cleanup_owned_artifacts(&dest_path, dest_file_id, owned_dir.as_ref());
        emitter.emit(
            false,
            "cancelled",
            0,
            plan.asset.size,
            Some("cancelled"),
            Some("已取消下载".into()),
        );
        return Err("已取消下载".into());
    }

    if !actual_sha256.eq_ignore_ascii_case(plan.asset.sha256.trim()) {
        drop(guard_file.take());
        let deleted = cleanup_owned_artifacts(&dest_path, dest_file_id, owned_dir.as_ref());
        let (code, msg) = if deleted {
            (
                "checksum_mismatch",
                "下载文件的 SHA-256 校验不匹配，已删除该文件，请重试或前往 GitHub 手动下载"
                    .to_string(),
            )
        } else {
            (
                "checksum_mismatch_cleanup_failed",
                format!(
                    "下载文件的 SHA-256 校验不匹配，已中止安装，但自动清理临时文件失败（{}），请手动删除后重试",
                    dest_path.display()
                ),
            )
        };
        emitter.emit(
            false,
            "error",
            downloaded_bytes,
            downloaded_bytes,
            Some(code),
            Some(msg.clone()),
        );
        return Err(msg);
    }

    // Atomically check cancellation AND lock out further cancel requests before entering `installing`.
    let entered_installing = {
        let mut slot = state.update_task.lock().unwrap();
        if let Some(task) = slot.as_mut() {
            if task.task_id == task_id && !task.cancel.load(Ordering::SeqCst) {
                task.cancellable = false;
                let progress = UpdateProgressEvent {
                    task_id,
                    latest_version: plan.latest_version.clone(),
                    stage: "installing".into(),
                    downloaded: downloaded_bytes,
                    total: downloaded_bytes,
                    percent: 100,
                    error_code: None,
                    message: Some("校验通过，正在启动更新…".into()),
                };
                task.status.progress = progress.clone();
                let _ = app.emit("latch://update-progress", progress);
                true
            } else {
                false
            }
        } else {
            false
        }
    };

    if !entered_installing {
        drop(guard_file.take());
        cleanup_owned_artifacts(&dest_path, dest_file_id, owned_dir.as_ref());
        emitter.emit(
            false,
            "cancelled",
            0,
            plan.asset.size,
            Some("cancelled"),
            Some("已取消下载".into()),
        );
        return Err("已取消下载".into());
    }

    // IMPORTANT: Do NOT clear registry watchers until the replacement / installer has actually
    // spawned! That way any failure leaves background tamper protection 100% active.
    let spawn_res: Result<(), String> = match plan.install_kind {
        InstallKind::Portable => {
            // Release read-only guard right before handle-bound swap using the download-verified
            // `dest_file_id`, then re-lock and re-verify `current_exe` under `FILE_SHARE_READ`.
            drop(guard_file.take());
            match swap_portable_executable(&current_exe, &dest_path, dest_file_id) {
                Err(e) => Err(e),
                Ok((backup_path, backup_name)) => {
                    // Handle-bound TOCTOU-free rollback using the exact same download-verified
                    // `dest_file_id` (never re-acquired by path).
                    let rollback_err = |reason: String| -> String {
                        let failed_path =
                            current_exe.with_file_name(format!(".latch-failed-{tx_id}.tmp"));
                        match rename_if_identity_matches(&current_exe, dest_file_id, &failed_path) {
                            Ok(false) => {
                                return format!(
                                    "{reason}；检测到程序路径已由外部变动，已保留当前文件未删除。原程序备份位于：{}",
                                    backup_path.display()
                                );
                            }
                            Err(mv) => {
                                return format!(
                                    "{reason}，且无法移走新程序进行还原（{mv}）。原程序备份位于：{}",
                                    backup_path.display()
                                );
                            }
                            Ok(true) => {}
                        }
                        match rename_no_replace(&backup_path, &current_exe) {
                            Ok(()) => {
                                let _ = delete_file_if_identity_matches(&failed_path, dest_file_id);
                                format!("{reason}，已还原原程序")
                            }
                            Err(rb) => format!(
                                "{reason}，还原原程序时目标发生冲突（{rb}），已保留冲突文件。原程序备份位于：{}",
                                backup_path.display()
                            ),
                        }
                    };
                    match hash_file_sha256_readonly(&current_exe) {
                        Err(e) => Err(rollback_err(format!("替换后复核程序失败：{e}"))),
                        Ok((swapped_sha, swapped_guard)) => {
                            if !swapped_sha.eq_ignore_ascii_case(plan.asset.sha256.trim()) {
                                drop(swapped_guard);
                                Err(rollback_err("替换后的程序 SHA-256 校验不一致".into()))
                            } else {
                                let pid_str = std::process::id().to_string();
                                let res = Command::new(&current_exe)
                                    .args([
                                        "--wait-pid",
                                        &pid_str,
                                        "--cleanup-old-name",
                                        &backup_name,
                                    ])
                                    .spawn();
                                drop(swapped_guard);
                                match res {
                                    Ok(_) => Ok(()),
                                    Err(e) => Err(rollback_err(format!("无法启动新版程序：{e}"))),
                                }
                            }
                        }
                    }
                }
            }
        }
        InstallKind::Nsis => {
            // Keep `guard_file` (FILE_SHARE_READ only) open across `spawn()` so CreateProcessW
            // maps the exact verified installer image with zero replacement gap.
            let res = Command::new(&dest_path)
                .args(["/P", "/UPDATE", "/R"])
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("无法启动安装程序：{e}"));
            drop(guard_file.take());
            res
        }
        InstallKind::Msi => unreachable!("MSI rejected above"),
    };

    if let Err(err) = spawn_res {
        cleanup_owned_artifacts(&dest_path, dest_file_id, owned_dir.as_ref());
        emitter.emit(
            false,
            "error",
            downloaded_bytes,
            downloaded_bytes,
            Some("install_launch_failed"),
            Some(err.clone()),
        );
        return Err(err);
    }

    // Spawn succeeded — now cleanly stop watchers and exit this instance.
    state._watchers.lock().unwrap().clear();
    state.explicit_quit.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_prefixes_and_prereleases() {
        assert!(parse_strict_semver("0.8.0").is_some());
        assert!(parse_strict_semver("v1.2.3-rc.1").is_some());
        assert!(parse_strict_semver("1.2.3+build.42").is_some());
        assert!(parse_strict_semver("01.2.3").is_none());
        assert!(parse_strict_semver("1.2.3-rc..1").is_none());
        assert!(parse_strict_semver("vv1.2.3").is_none());
        assert!(parse_strict_semver("not-a-version").is_none());
        assert!(parse_strict_semver("1.2").is_none());
        assert!(parse_strict_semver("1.2.3.4").is_none());
        assert_eq!(
            compare_semver("v0.8.0", "0.7.0"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(compare_semver("0.7.0", "v0.7.0"), std::cmp::Ordering::Equal);
        assert_eq!(compare_semver("0.7.0", "0.8.0"), std::cmp::Ordering::Less);
        assert_eq!(
            compare_semver("1.0.0-rc.1", "0.9.9"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            compare_semver("1.0.0-rc.1", "1.0.0"),
            std::cmp::Ordering::Less
        );
        assert_eq!(
            compare_semver("1.0.0+build.1", "1.0.0+build.2"),
            std::cmp::Ordering::Equal
        );
    }

    #[test]
    fn handle_bound_identity_rename_and_delete_refuse_foreign_files() {
        let dir = std::env::temp_dir().join(format!(
            "latch-id-ops-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("target.bin");
        let moved = dir.join("moved.bin");
        let foreign = dir.join("foreign.bin");
        fs::write(&target, b"ours").unwrap();
        fs::write(&foreign, b"other").unwrap();
        let our_id = file_identity(&target).unwrap();
        let foreign_id = file_identity(&foreign).unwrap();
        assert_ne!(our_id, foreign_id);

        // Wrong expected identity MUST NOT rename or delete `foreign`
        assert!(!rename_if_identity_matches(&foreign, our_id, &moved).unwrap());
        assert!(foreign.exists() && !moved.exists());
        assert!(!delete_file_if_identity_matches(&foreign, our_id).unwrap());
        assert!(foreign.exists());

        // Exact expected identity renames and deletes `target` cleanly
        assert!(rename_if_identity_matches(&target, our_id, &moved).unwrap());
        assert!(!target.exists() && moved.exists());
        assert!(delete_file_if_identity_matches(&moved, our_id).unwrap());
        assert!(!moved.exists());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn initial_urls_reject_shared_cdn_hosts_while_redirects_allow_them() {
        assert!(validate_official_initial_url(LATEST_MANIFEST_URL).is_ok());
        assert!(validate_official_initial_url(GITHUB_RELEASE_API_URL).is_ok());
        assert!(validate_official_initial_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc"
        )
        .is_err());
        assert!(validate_redirect_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc"
        )
        .is_ok());
        assert!(validate_redirect_url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/foo"
        )
        .is_ok());
        assert!(validate_official_initial_url(
            "http://github.com/DrFanghaiz/latch/releases/latest"
        )
        .is_err());
        assert!(
            validate_official_initial_url("https://github.com/other/repo/releases/latest").is_err()
        );
        assert!(validate_redirect_url("https://evil.example/latch.exe").is_err());
        assert!(validate_official_initial_url(
            "https://user:pass@github.com/DrFanghaiz/latch/releases"
        )
        .is_err());
        assert!(
            validate_official_initial_url("https://github.com:8443/DrFanghaiz/latch/releases")
                .is_err()
        );
    }

    #[test]
    fn sha256sums_parser_extracts_valid_entries() {
        let sample = "\
a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90  Latch_0.8.0_x64-setup.exe
0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef *Latch-v0.8.0-x64-portable.exe
notahash  ignored.exe
";
        let map = parse_sha256sums(sample);
        assert_eq!(map.len(), 2);
        assert_eq!(
            map.get("latch_0.8.0_x64-setup.exe").map(String::as_str),
            Some("a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90")
        );
        assert_eq!(
            map.get("latch-v0.8.0-x64-portable.exe").map(String::as_str),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
    }

    #[test]
    fn portable_swap_uses_unique_backup_and_preserves_unrelated_old_files() {
        let dir = std::env::temp_dir().join(format!(
            "latch-swap-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        fs::create_dir_all(&dir).unwrap();
        let current = dir.join("latch.exe");
        let unrelated_old = dir.join("latch.exe.old");
        let incoming = dir.join(".latch-update.tmp");
        fs::write(&current, b"old-binary-v0.7.0").unwrap();
        fs::write(&unrelated_old, b"user-manual-backup").unwrap();
        fs::write(&incoming, b"new-binary-v0.8.0").unwrap();

        let incoming_id = file_identity(&incoming).unwrap();
        let wrong_id = file_identity(&unrelated_old).unwrap();
        assert_ne!(incoming_id, wrong_id);

        // Mismatched expected identity MUST refuse swap and restore `current` untouched.
        assert!(swap_portable_executable(&current, &incoming, wrong_id).is_err());
        assert_eq!(fs::read(&current).unwrap(), b"old-binary-v0.7.0");
        assert!(incoming.exists());

        // Exact download-verified identity succeeds cleanly.
        let (backup_path, backup_name) =
            swap_portable_executable(&current, &incoming, incoming_id).unwrap();
        assert_eq!(file_identity(&current), Some(incoming_id));
        let pid = std::process::id();
        assert!(validate_cleanup_backup_name(&current, pid, &backup_name));
        assert!(!validate_cleanup_backup_name(
            &current,
            pid + 1,
            &backup_name
        ));
        assert!(!validate_cleanup_backup_name(
            &dir.join("other.exe"),
            pid,
            &backup_name
        ));
        assert_eq!(fs::read(&current).unwrap(), b"new-binary-v0.8.0");
        assert_eq!(fs::read(&backup_path).unwrap(), b"old-binary-v0.7.0");
        assert_eq!(fs::read(&unrelated_old).unwrap(), b"user-manual-backup");
        assert!(!incoming.exists());

        assert!(!validate_cleanup_backup_name(
            &current,
            pid,
            "..\\latch.exe.latch-old-1"
        ));
        assert!(!validate_cleanup_backup_name(
            &current,
            pid,
            "latch.exe.old"
        ));
        assert!(!validate_cleanup_backup_name(
            &current,
            pid,
            "latch.exe.latch-old-123-bad"
        ));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn auto_check_throttle_enforces_24_hour_window() {
        let now = parse_utc_iso_epoch("2026-12-30T12:00:00Z").unwrap();
        assert!(!should_throttle_auto_check(None, now));
        assert!(should_throttle_auto_check(
            Some("2026-12-30T00:00:00Z"),
            now
        ));
        assert!(!should_throttle_auto_check(
            Some("2026-12-29T11:59:59Z"),
            now
        ));
        assert!(!should_throttle_auto_check(Some("corrupted-ts"), now));
    }

    #[test]
    fn finalize_update_rejects_missing_sha256_and_non_official_asset_urls() {
        let info = finalize_update_info(
            "0.7.0".into(),
            RawReleaseMeta {
                latest_version: "0.8.0".into(),
                tag_name: "v0.8.0".into(),
                published_at: None,
                html_url: "https://github.com/DrFanghaiz/latch/releases/tag/v0.8.0".into(),
                notes: "New features".into(),
            },
            InstallKind::Nsis,
            Some(UpdateAssetInfo {
                name: "Latch_0.8.0_x64-setup.exe".into(),
                url: "https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch_0.8.0_x64-setup.exe".into(),
                sha256: "".into(),
                size: 2_000_000,
            }),
            None,
        );
        assert!(info.has_update);
        assert!(!info.can_auto_install);
        assert_eq!(info.manual_only_code.as_deref(), Some("missing_sha256"));

        let msi_info = finalize_update_info(
            "0.7.0".into(),
            RawReleaseMeta {
                latest_version: "0.8.0".into(),
                tag_name: "v0.8.0".into(),
                published_at: None,
                html_url: "https://github.com/DrFanghaiz/latch/releases/tag/v0.8.0".into(),
                notes: "New features".into(),
            },
            InstallKind::Msi,
            Some(UpdateAssetInfo {
                name: "Latch_0.8.0_x64_en-US.msi".into(),
                url: "https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch_0.8.0_x64_en-US.msi".into(),
                sha256: "a".repeat(64),
                size: 3_000_000,
            }),
            None,
        );
        assert!(msi_info.has_update);
        assert!(!msi_info.can_auto_install);
        assert_eq!(
            msi_info.manual_only_code.as_deref(),
            Some("msi_manual_install")
        );
    }

    #[test]
    fn readonly_guard_blocks_concurrent_writes_while_allowing_process_spawn() {
        let dir = std::env::temp_dir().join(format!(
            "latch-ro-guard-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("payload.bin");
        fs::write(&file_path, b"verified-installer-bytes").unwrap();

        let (sha, guard) = hash_file_sha256_readonly(&file_path).unwrap();
        assert_eq!(sha.len(), 64);
        assert!(OpenOptions::new().write(true).open(&file_path).is_err());
        assert!(fs::remove_file(&file_path).is_err());
        drop(guard);
        fs::remove_file(&file_path).unwrap();
        fs::remove_dir_all(&dir).unwrap();

        // Also confirm holding FILE_SHARE_READ on a real Windows executable still permits CreateProcess.
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let cmd_exe = PathBuf::from(sys_root).join("System32").join("cmd.exe");
        let (cmd_sha, cmd_guard) = hash_file_sha256_readonly(&cmd_exe).unwrap();
        assert_eq!(cmd_sha.len(), 64);
        let status = Command::new(&cmd_exe)
            .args(["/C", "exit", "0"])
            .status()
            .unwrap();
        assert!(status.success());
        drop(cmd_guard);
    }
}
