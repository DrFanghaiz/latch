//! Curated association categories, UCPD risk hints, and system-wide user association scanning.

use crate::assoc::{
    is_protocol, normalize_target, query_current_default, AssocQuerySession, ProgIdMetaCache,
};
use crate::deeplink::{resolve_settings_deeplink, DeepLinkIndex, DeepLinkResult};
use crate::reg::{query_last_write_time, RegError, RegKey, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssocCategory {
    Documents,
    Images,
    Video,
    Audio,
    Archives,
    Code,
    WebProtocols,
    Other,
}

impl AssocCategory {
    pub fn all_curated() -> &'static [AssocCategory] {
        &[
            Self::Documents,
            Self::Images,
            Self::Video,
            Self::Audio,
            Self::Archives,
            Self::Code,
            Self::WebProtocols,
        ]
    }

    pub fn from_str_loose(s: &str) -> Option<Self> {
        match s.trim().to_lowercase().as_str() {
            "documents" | "doc" | "docs" => Some(Self::Documents),
            "images" | "image" | "img" | "photo" => Some(Self::Images),
            "video" | "videos" => Some(Self::Video),
            "audio" | "music" => Some(Self::Audio),
            "archives" | "archive" | "zip" => Some(Self::Archives),
            "code" | "dev" | "text" => Some(Self::Code),
            "web" | "web_protocols" | "protocols" | "browser" => Some(Self::WebProtocols),
            "other" => Some(Self::Other),
            _ => None,
        }
    }

    pub fn label_zh(&self) -> &'static str {
        match self {
            Self::Documents => "文档",
            Self::Images => "图片",
            Self::Video => "视频",
            Self::Audio => "音频",
            Self::Archives => "压缩包",
            Self::Code => "代码与文本",
            Self::WebProtocols => "网页与协议",
            Self::Other => "其他",
        }
    }

    pub fn preset_targets(&self) -> &'static [&'static str] {
        match self {
            Self::Documents => &[
                ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".rtf",
                ".csv", ".epub",
            ],
            Self::Images => &[
                ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".ico", ".heic", ".tif",
                ".tiff", ".psd",
            ],
            Self::Video => &[
                ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".m2ts", ".m4v",
            ],
            Self::Audio => &[
                ".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".wma", ".opus",
            ],
            Self::Archives => &[".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".iso"],
            Self::Code => &[
                ".json", ".yaml", ".yml", ".toml", ".xml", ".ini", ".log", ".js", ".ts", ".py",
                ".rs", ".c", ".cpp", ".h", ".java", ".go", ".sh", ".ps1", ".bat", ".sql", ".css",
            ],
            Self::WebProtocols => &[".html", ".htm", "http", "https", "mailto"],
            Self::Other => &[],
        }
    }
}

pub fn categorize_target(target: &str) -> AssocCategory {
    let norm = normalize_target(target);
    for cat in AssocCategory::all_curated() {
        if cat.preset_targets().iter().any(|&t| t == norm) {
            return *cat;
        }
    }
    if is_protocol(&norm) {
        AssocCategory::WebProtocols
    } else {
        AssocCategory::Other
    }
}

/// Hint only: extensions/protocols commonly protected by `UCPD.sys` on Windows 10/11.
/// Actual write operations always rely on live Win32 return codes rather than this hint.
pub fn is_likely_ucpd_protected(target: &str) -> bool {
    matches!(
        normalize_target(target).as_str(),
        "http" | "https" | ".pdf" | ".doc" | ".docx" | ".xls" | ".xlsx" | ".ppt" | ".pptx"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssocSummary {
    pub target: String,
    pub category: AssocCategory,
    pub is_protocol: bool,
    pub likely_ucpd_protected: bool,
    pub effective_prog_id: Option<String>,
    pub display_name: Option<String>,
    pub executable: Option<String>,
    #[serde(default)]
    pub executable_missing: bool,
    pub resolved_icon: Option<String>,
    pub deeplink: Option<DeepLinkResult>,
}

pub fn build_summary(target: &str) -> Result<AssocSummary, String> {
    let norm = normalize_target(target);
    let effective_prog_id = query_current_default(&norm)?;
    let mut meta_cache = ProgIdMetaCache::default();
    let pid = effective_prog_id.as_deref();
    let executable = pid.and_then(|id| meta_cache.executable(id));
    let display_name = pid.map(|id| meta_cache.display_name(id));
    let resolved_icon = pid.and_then(|id| meta_cache.icon(id).1);
    let deeplink = effective_prog_id
        .as_deref()
        .map(|pid| resolve_settings_deeplink(pid, Some(&norm)));

    Ok(AssocSummary {
        category: categorize_target(&norm),
        is_protocol: is_protocol(&norm),
        likely_ucpd_protected: is_likely_ucpd_protected(&norm),
        target: norm,
        executable_missing: effective_prog_id
            .as_deref()
            .is_some_and(|id| meta_cache.executable_missing(id)),
        effective_prog_id,
        display_name,
        executable,
        resolved_icon,
        deeplink,
    })
}

fn build_summary_with_ctx(
    norm: String,
    effective_prog_id: Option<String>,
    deeplink_index: Option<&mut DeepLinkIndex>,
    meta_cache: &mut ProgIdMetaCache,
    previous: Option<&AssocSummary>,
) -> AssocSummary {
    let (display_name, executable, resolved_icon, deeplink) = match effective_prog_id.as_deref() {
        Some(pid) => {
            let exe = meta_cache.executable(pid);
            // Always ask Windows for the effective default, command and missing-file
            // status. Only the expensive presentation data may cross a refresh.
            if let Some(old) = previous {
                if old.effective_prog_id == effective_prog_id
                    && old.executable == exe
                    && old.executable_missing == meta_cache.executable_missing(pid)
                {
                    return old.clone();
                }
            }
            let disp = meta_cache.display_name(pid);
            let (_, icon) = meta_cache.icon(pid);
            let dl = deeplink_index
                .map(|index| index.resolve_with_exe(pid, Some(&norm), Some(exe.as_deref())));
            (Some(disp), exe, icon, dl)
        }
        None => (None, None, None, None),
    };

    AssocSummary {
        category: categorize_target(&norm),
        is_protocol: is_protocol(&norm),
        likely_ucpd_protected: is_likely_ucpd_protected(&norm),
        target: norm,
        executable_missing: effective_prog_id
            .as_deref()
            .is_some_and(|id| meta_cache.executable_missing(id)),
        effective_prog_id,
        display_name,
        executable,
        resolved_icon,
        deeplink,
    }
}

pub fn scan_targets(targets: &[String]) -> Result<Vec<AssocSummary>, String> {
    let session = AssocQuerySession::new()?;
    let mut deeplink_index = DeepLinkIndex::build();
    let mut meta_cache = ProgIdMetaCache::default();
    targets
        .iter()
        .map(|t| {
            let norm = normalize_target(t);
            let id = session.query_current_default(&norm)?;
            Ok(build_summary_with_ctx(
                norm,
                id,
                Some(&mut deeplink_index),
                &mut meta_cache,
                None,
            ))
        })
        .collect()
}

pub fn scan_curated(category_filter: Option<AssocCategory>) -> Result<Vec<AssocSummary>, String> {
    scan_associations(category_filter, false)
}

pub fn scan_associations(
    category_filter: Option<AssocCategory>,
    include_all_user: bool,
) -> Result<Vec<AssocSummary>, String> {
    scan_targets(&association_targets(category_filter, include_all_user))
}

fn association_targets(
    category_filter: Option<AssocCategory>,
    include_all_user: bool,
) -> Vec<String> {
    let mut targets: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    match category_filter {
        Some(cat) => {
            for &t in cat.preset_targets() {
                if seen.insert(t.to_string()) {
                    targets.push(t.to_string());
                }
            }
        }
        None => {
            for cat in AssocCategory::all_curated() {
                for &t in cat.preset_targets() {
                    if seen.insert(t.to_string()) {
                        targets.push(t.to_string());
                    }
                }
            }
        }
    }

    if include_all_user {
        for target in discover_user_configured_targets() {
            if seen.contains(&target) {
                continue;
            }
            if category_filter
                .map(|c| categorize_target(&target) == c)
                .unwrap_or(true)
            {
                seen.insert(target.clone());
                targets.push(target);
            }
        }
    }

    targets
}

/// The grid never uses Settings links. Resolve them on inspection or for a
/// difference. Keep a separate COM session per worker and preserve preset order.
pub fn scan_dashboard(include_all_user: bool) -> Result<Vec<AssocSummary>, String> {
    Ok(read_dashboard(include_all_user, false, None)?.rows)
}

// An installer can replace the friendly name or icon without changing the
// ProgID. If a timestamp cannot be read, resolve the metadata again.
fn presentation_stamp(id: &str) -> Option<[u64; 3]> {
    let mut times = [0; 3];
    for (slot, suffix) in times.iter_mut().zip(["", r"\Application", r"\DefaultIcon"]) {
        match query_last_write_time(HKEY_CLASSES_ROOT, &format!("{id}{suffix}")) {
            Ok(t) => *slot = (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime),
            Err(RegError::NotFound) => {}
            Err(_) => return None,
        }
    }
    Some(times)
}

#[derive(Default)]
pub struct DashboardCache {
    rows: Vec<AssocSummary>,
    stamps: HashMap<String, Option<[u64; 3]>>,
}

impl DashboardCache {
    pub fn rows(&self) -> &[AssocSummary] {
        &self.rows
    }

    pub fn read(include_all_user: bool, previous: Option<&Self>) -> Result<Self, String> {
        read_dashboard(include_all_user, true, previous)
    }
}

fn read_dashboard(
    include_all_user: bool,
    track_changes: bool,
    previous: Option<&DashboardCache>,
) -> Result<DashboardCache, String> {
    let targets = association_targets(None, include_all_user);
    let previous_rows = previous
        .into_iter()
        .flat_map(|cache| &cache.rows)
        .map(|row| (row.target.as_str(), row))
        .collect::<HashMap<_, _>>();
    std::thread::scope(|scope| {
        let workers: Vec<_> = targets
            .chunks(targets.len().div_ceil(4))
            .map(|chunk| {
                let previous_rows = &previous_rows;
                scope.spawn(move || {
                    let session = AssocQuerySession::new()?;
                    let mut cache = ProgIdMetaCache::default();
                    let mut result = DashboardCache::default();
                    for target in chunk {
                        let target = normalize_target(target);
                        let pid = session.query_current_default(&target)?;
                        let reusable = pid.as_ref().filter(|_| track_changes).and_then(|id| {
                            let stamp = result
                                .stamps
                                .entry(id.clone())
                                .or_insert_with(|| presentation_stamp(id));
                            if stamp.is_some() && previous?.stamps.get(id) == Some(stamp) {
                                previous_rows.get(target.as_str()).copied()
                            } else {
                                None
                            }
                        });
                        result.rows.push(build_summary_with_ctx(
                            target, pid, None, &mut cache, reusable,
                        ));
                    }
                    Ok::<_, String>(result)
                })
            })
            .collect();
        let mut result = DashboardCache::default();
        result.rows.reserve(targets.len());
        for worker in workers {
            let chunk = worker.join().map_err(|_| "读取默认应用的线程意外退出")??;
            result.rows.extend(chunk.rows);
            result.stamps.extend(chunk.stamps);
        }
        Ok(result)
    })
}

/// Discovers every extension and URL protocol under HKCU that has an explicit
/// `UserChoice` or `UserChoiceLatest` subkey.
pub fn discover_user_configured_targets() -> Vec<String> {
    let mut found = BTreeSet::new();

    if let Ok(root) = RegKey::open_read(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
    ) {
        for ext in root.enum_subkeys() {
            if !ext.starts_with('.') {
                continue;
            }
            let base =
                format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}");
            if RegKey::open_read(HKEY_CURRENT_USER, &format!(r"{base}\UserChoiceLatest")).is_ok()
                || RegKey::open_read(HKEY_CURRENT_USER, &format!(r"{base}\UserChoice")).is_ok()
            {
                found.insert(ext.to_lowercase());
            }
        }
    }

    if let Ok(root) = RegKey::open_read(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations",
    ) {
        for proto in root.enum_subkeys() {
            let base =
                format!(r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\{proto}");
            if RegKey::open_read(HKEY_CURRENT_USER, &format!(r"{base}\UserChoiceLatest")).is_ok()
                || RegKey::open_read(HKEY_CURRENT_USER, &format!(r"{base}\UserChoice")).is_ok()
            {
                found.insert(proto.to_lowercase());
            }
        }
    }

    found.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_indexed_deeplink_matches_standalone() {
        let mut idx = DeepLinkIndex::build();
        for target in [
            ".pdf", ".docx", ".txt", ".png", ".mp4", ".zip", "https", ".md",
        ] {
            if let Ok(Some(pid)) = query_current_default(target) {
                let standalone = resolve_settings_deeplink(&pid, Some(target));
                let exe = crate::assoc::resolve_prog_id_executable(&pid);
                let indexed = idx.resolve_with_exe(&pid, Some(target), Some(exe.as_deref()));
                assert_eq!(
                    indexed.uri, standalone.uri,
                    "DeepLink mismatch for {target} ({pid})"
                );
            }
        }
    }

    #[test]
    fn repeated_scans_preserve_target_order() {
        let targets = || {
            scan_curated(None)
                .unwrap()
                .into_iter()
                .map(|row| row.target)
                .collect::<Vec<_>>()
        };
        let first = targets();
        assert!(!first.is_empty());
        assert_eq!(first, targets());
    }
}
