//! Curated association categories, UCPD risk hints, and system-wide user association scanning.

use crate::assoc::{
    assoc_query_string, is_protocol, normalize_target, query_current_default,
    resolve_prog_id_display_name, resolve_prog_id_icon,
};
use crate::deeplink::{resolve_settings_deeplink, DeepLinkResult};
use crate::reg::{key_exists, RegKey, HKEY_CURRENT_USER};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use windows::Win32::UI::Shell::ASSOCSTR_EXECUTABLE;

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
                ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v",
            ],
            Self::Audio => &[
                ".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".wma", ".opus",
            ],
            Self::Archives => &[
                ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".iso",
            ],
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
        "http"
            | "https"
            | ".pdf"
            | ".htm"
            | ".html"
            | ".doc"
            | ".docx"
            | ".xls"
            | ".xlsx"
            | ".ppt"
            | ".pptx"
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
    pub resolved_icon: Option<String>,
    pub deeplink: Option<DeepLinkResult>,
}

pub fn build_summary(target: &str) -> AssocSummary {
    let norm = normalize_target(target);
    let effective_prog_id = query_current_default(&norm).ok().flatten();
    let display_name = effective_prog_id
        .as_deref()
        .map(resolve_prog_id_display_name);
    let executable = effective_prog_id
        .as_deref()
        .and_then(|pid| assoc_query_string(pid, ASSOCSTR_EXECUTABLE));
    let resolved_icon = effective_prog_id
        .as_deref()
        .and_then(|pid| resolve_prog_id_icon(pid).1);
    let deeplink = effective_prog_id
        .as_deref()
        .map(|pid| resolve_settings_deeplink(pid, Some(&norm)));

    AssocSummary {
        category: categorize_target(&norm),
        is_protocol: is_protocol(&norm),
        likely_ucpd_protected: is_likely_ucpd_protected(&norm),
        target: norm,
        effective_prog_id,
        display_name,
        executable,
        resolved_icon,
        deeplink,
    }
}

pub fn scan_curated(category_filter: Option<AssocCategory>) -> Vec<AssocSummary> {
    let mut targets: Vec<&str> = Vec::new();
    match category_filter {
        Some(cat) => targets.extend_from_slice(cat.preset_targets()),
        None => {
            for cat in AssocCategory::all_curated() {
                targets.extend_from_slice(cat.preset_targets());
            }
        }
    }
    let mut seen = BTreeSet::new();
    targets
        .into_iter()
        .filter(|t| seen.insert(*t))
        .map(build_summary)
        .collect()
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
            let base = format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}");
            if key_exists(HKEY_CURRENT_USER, &format!(r"{base}\UserChoiceLatest"))
                || key_exists(HKEY_CURRENT_USER, &format!(r"{base}\UserChoice"))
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
            let base = format!(r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\{proto}");
            if key_exists(HKEY_CURRENT_USER, &format!(r"{base}\UserChoiceLatest"))
                || key_exists(HKEY_CURRENT_USER, &format!(r"{base}\UserChoice"))
            {
                found.insert(proto.to_lowercase());
            }
        }
    }

    found.into_iter().collect()
}
