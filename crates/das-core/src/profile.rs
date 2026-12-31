//! Profile management (JSON), tamper diffing, pre-apply snapshots, rollback, and DISM XML export.

use crate::applier::{
    apply_association_with_options, clear_association, notify_shell_assoc_changed, ApplyOutcome,
};
use crate::assoc::{
    is_prog_id_valid, list_prog_id_candidates_with_ctx, normalize_target,
    resolve_prog_id_display_name, AssocQuerySession, ProgIdMetaCache, RegisteredAppIndex,
};
use crate::catalog::{categorize_target, is_likely_ucpd_protected, AssocCategory, AssocSummary};
use crate::deeplink::{DeepLinkIndex, DeepLinkKind, DeepLinkResult};
use crate::env::SystemEnv;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use windows::Win32::System::SystemInformation::GetSystemTime;

pub const PROFILE_SCHEMA_VERSION: u32 = 1;
pub const SNAPSHOT_SCHEMA_VERSION: u32 = 1;

/// Write alongside the destination so a failed write cannot truncate the last good copy.
pub fn write_json_atomic(path: &Path, value: &impl Serialize) -> Result<(), String> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建 {}：{e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!(
        "{}-{}-{}.tmp",
        std::process::id(),
        utc_now_compact(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = std::fs::File::create_new(&tmp)
        .map_err(|e| format!("无法创建临时文件 {}：{e}", tmp.display()))?;
    let result = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result.and_then(|_| std::fs::rename(&tmp, path)) {
        if let Err(cleanup) = std::fs::remove_file(&tmp) {
            return Err(format!(
                "保存 {} 失败：{e}，清理临时文件失败：{cleanup}",
                path.display()
            ));
        }
        return Err(format!("保存 {} 失败：{e}", path.display()));
    }
    Ok(())
}

pub fn utc_now_iso() -> String {
    let st = unsafe { GetSystemTime() };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}

pub fn utc_now_compact() -> String {
    let st = unsafe { GetSystemTime() };
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}-{:03}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds
    )
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local_app_data).join("Latch")
    } else {
        PathBuf::from(".latch")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GuardMode {
    /// Detect drift and prompt user via Toast / UI for one-click restore.
    Notify,
    /// Automatically restore when non-UCPD drift is detected.
    AutoRestore,
    /// Record preference only; do not raise background alerts.
    RecordOnly,
}

impl Default for GuardMode {
    fn default() -> Self {
        Self::Notify
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssociationRule {
    pub prog_id: String,
    pub display_name: String,
    pub executable_hint: Option<String>,
    #[serde(default)]
    pub guard_mode: GuardMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssocProfile {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub created_at: String,
    pub updated_at: String,
    /// Key is normalized lowercase extension (`.mp4`) or protocol (`https`).
    pub rules: BTreeMap<String, AssociationRule>,
}

impl AssocProfile {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        let now = utc_now_iso();
        Self {
            schema_version: PROFILE_SCHEMA_VERSION,
            id: id.into(),
            name: name.into(),
            description: String::new(),
            created_at: now.clone(),
            updated_at: now,
            rules: BTreeMap::new(),
        }
    }

    /// Captures live system defaults for all given targets that currently have an effective ProgId.
    pub fn capture_from_system(
        name: impl Into<String>,
        targets: &[String],
        default_guard: GuardMode,
    ) -> Result<Self, String> {
        let name_str = name.into();
        let id = format!("profile-{}", utc_now_compact());
        let mut profile = Self::new(id, name_str);
        profile.merge_from_system(targets, default_guard)?;
        Ok(profile)
    }

    /// Merges live system defaults for the given targets into this profile, preserving existing
    /// rules outside `targets` and keeping each existing rule's `guard_mode`.
    pub fn merge_from_system(
        &mut self,
        targets: &[String],
        default_guard: GuardMode,
    ) -> Result<usize, String> {
        let session = AssocQuerySession::new()?;
        let mut meta_cache = ProgIdMetaCache::default();
        let mut updated = 0usize;
        for raw in targets {
            let target = normalize_target(raw);
            if target.is_empty() {
                continue;
            }
            let current = session.query_current_default(&target)?;
            if let Some(prog_id) = current {
                if meta_cache.executable_missing(&prog_id) {
                    continue;
                }
                let executable_hint = meta_cache.executable(&prog_id).map(|p| {
                    Path::new(&p)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(&p)
                        .to_string()
                });
                let display_name = meta_cache.display_name(&prog_id);
                let guard_mode = self
                    .rules
                    .get(&target)
                    .map(|r| r.guard_mode)
                    .unwrap_or(default_guard);
                let notes = self.rules.get(&target).and_then(|r| r.notes.clone());
                self.rules.insert(
                    target,
                    AssociationRule {
                        prog_id,
                        display_name,
                        executable_hint,
                        guard_mode,
                        notes,
                    },
                );
                updated += 1;
            }
        }
        Ok(updated)
    }

    pub fn load_from_file(path: &Path) -> Result<Self, String> {
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed reading profile {}: {e}", path.display()))?;
        let mut profile: Self = serde_json::from_str(&content)
            .map_err(|e| format!("Failed parsing profile JSON {}: {e}", path.display()))?;
        // Normalize keys on load
        let normalized: BTreeMap<String, AssociationRule> = profile
            .rules
            .into_iter()
            .map(|(k, v)| (normalize_target(&k), v))
            .collect();
        profile.rules = normalized;
        Ok(profile)
    }

    pub fn save_to_file(&mut self, path: &Path) -> Result<(), String> {
        self.updated_at = utc_now_iso();
        write_json_atomic(path, self)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffStatus {
    Matched,
    Drifted,
    TargetMissing,
    Unset,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffItem {
    pub target: String,
    pub category: AssocCategory,
    pub likely_ucpd_protected: bool,
    pub status: DiffStatus,
    pub expected_prog_id: String,
    pub expected_display_name: String,
    pub actual_prog_id: Option<String>,
    pub actual_display_name: Option<String>,
    #[serde(default)]
    pub actual_executable_missing: bool,
    pub guard_mode: GuardMode,
    pub deeplink: DeepLinkResult,
    pub fallback_suggestions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffReport {
    pub profile_name: String,
    pub checked_at: String,
    pub matched_count: usize,
    pub drifted_count: usize,
    pub missing_target_count: usize,
    pub unset_count: usize,
    pub items: Vec<DiffItem>,
}

pub fn diff_profile(profile: &AssocProfile) -> Result<DiffReport, String> {
    diff_profile_from_scan(profile, &[])
}

/// Reuse only the current refresh. Never accept a client-supplied or persistent
/// cache for a restore, guard check, or a rule outside the displayed formats.
pub fn diff_profile_from_scan(
    profile: &AssocProfile,
    rows: &[AssocSummary],
) -> Result<DiffReport, String> {
    let scanned: BTreeMap<_, _> = rows.iter().map(|row| (row.target.as_str(), row)).collect();
    let mut items = Vec::with_capacity(profile.rules.len());
    let mut matched_count = 0usize;
    let mut drifted_count = 0usize;
    let mut missing_target_count = 0usize;
    let mut unset_count = 0usize;

    let session = AssocQuerySession::new()?;
    let mut deeplink_index = None;
    let mut meta_cache = ProgIdMetaCache::default();
    let mut reg_index: Option<RegisteredAppIndex> = None;

    for (target, rule) in &profile.rules {
        let row = scanned.get(target.as_str());
        let (actual_prog_id, actual_display_name, actual_executable_missing) =
            if let Some(row) = row {
                (
                    row.effective_prog_id.clone(),
                    row.display_name.clone(),
                    row.executable_missing,
                )
            } else {
                let id = session.query_current_default(target)?;
                let missing = id
                    .as_deref()
                    .is_some_and(|pid| meta_cache.executable_missing(pid));
                let name = id.as_deref().map(|pid| meta_cache.display_name(pid));
                (id, name, missing)
            };

        let is_match = actual_prog_id
            .as_deref()
            .map(|a| a.eq_ignore_ascii_case(&rule.prog_id))
            .unwrap_or(false);

        let mut fallback_suggestions = Vec::new();
        let status = if is_match {
            // The registration can outlive the app. Defer replacement enumeration to the picker.
            if actual_executable_missing {
                missing_target_count += 1;
                DiffStatus::TargetMissing
            } else {
                matched_count += 1;
                DiffStatus::Matched
            }
        } else if !meta_cache.is_valid(&rule.prog_id) {
            missing_target_count += 1;
            // Cross-machine hint: search local candidates matching executable_hint filename
            if let Some(hint) = &rule.executable_hint {
                let idx = reg_index.get_or_insert_with(RegisteredAppIndex::build);
                if let Ok(cands) = list_prog_id_candidates_with_ctx(
                    target,
                    Some(idx),
                    Some(&session),
                    deeplink_index.get_or_insert_with(DeepLinkIndex::build),
                    &mut meta_cache,
                ) {
                    for c in cands.into_iter().filter(|c| c.is_valid) {
                        if let Some(exe) = &c.executable {
                            let file_name = Path::new(exe)
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("");
                            if file_name.eq_ignore_ascii_case(hint) {
                                fallback_suggestions.push(c.prog_id);
                            }
                        }
                    }
                }
            }
            DiffStatus::TargetMissing
        } else if actual_prog_id.is_none() {
            unset_count += 1;
            DiffStatus::Unset
        } else {
            drifted_count += 1;
            DiffStatus::Drifted
        };

        // Matched dashboard rows have no recovery action. Opening the inspector
        // fetches the current app-specific URI. CLI and actionable rows keep it here.
        let deeplink = if is_match && row.is_some() {
            DeepLinkResult {
                kind: DeepLinkKind::GenericSettings,
                uri: "ms-settings:defaultapps".into(),
            }
        } else {
            let expected_exe = meta_cache.executable(&rule.prog_id);
            deeplink_index
                .get_or_insert_with(DeepLinkIndex::build)
                .resolve_with_exe(&rule.prog_id, Some(target), Some(expected_exe.as_deref()))
        };

        items.push(DiffItem {
            target: target.clone(),
            category: categorize_target(target),
            likely_ucpd_protected: is_likely_ucpd_protected(target),
            status,
            expected_prog_id: rule.prog_id.clone(),
            expected_display_name: rule.display_name.clone(),
            actual_prog_id,
            actual_display_name,
            actual_executable_missing,
            guard_mode: rule.guard_mode,
            deeplink,
            fallback_suggestions,
        });
    }

    Ok(DiffReport {
        profile_name: profile.name.clone(),
        checked_at: utc_now_iso(),
        matched_count,
        drifted_count,
        missing_target_count,
        unset_count,
        items,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotRuleChange {
    pub profile_id: String,
    pub profile_name: String,
    pub before: Option<AssociationRule>,
    pub after: Option<AssociationRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_change: Option<SnapshotRuleChange>,
    /// Intended result of the original change. Legacy backups only know the previous state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intended_prog_id: Option<String>,
    pub prog_id: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoreSnapshot {
    pub schema_version: u32,
    pub id: String,
    pub created_at: String,
    pub reason: String,
    pub source_profile_name: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    pub previous_states: BTreeMap<String, SnapshotEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotEntryPreview {
    pub target: String,
    pub prog_id: Option<String>,
    pub display_name: Option<String>,
}

impl From<(String, SnapshotEntry)> for SnapshotEntryPreview {
    fn from((target, entry): (String, SnapshotEntry)) -> Self {
        Self {
            target,
            prog_id: entry.prog_id,
            display_name: entry.display_name,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotMeta {
    pub id: String,
    pub path: String,
    pub created_at: String,
    pub reason: String,
    pub source_profile_name: String,
    pub entry_count: usize,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub entries: Vec<SnapshotEntryPreview>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SnapshotStorageStats {
    pub snapshot_count: usize,
    pub cleanup_count: usize,
    pub pinned_count: usize,
    pub snapshot_bytes: u64,
    pub cleanup_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SnapshotPruneReport {
    pub deleted_count: usize,
    pub freed_bytes: u64,
    pub kept_pinned_count: usize,
    #[serde(default)]
    pub target_paths: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SnapshotPage {
    pub items: Vec<SnapshotMeta>,
    pub page: usize,
    pub page_count: usize,
    pub total: usize,
    pub unreadable: usize,
}

impl RestoreSnapshot {
    pub fn load_from_file(path: &Path) -> Result<Self, String> {
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed reading snapshot {}: {e}", path.display()))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed parsing snapshot {}: {e}", path.display()))
    }

    pub fn save_to_dir(&self, dir: &Path) -> Result<PathBuf, String> {
        let path = dir.join(format!("{}.json", self.id));
        if path.try_exists().map_err(|e| e.to_string())? {
            return Err("同名还原点已存在，请稍后重试".into());
        }
        write_json_atomic(&path, self)?;
        Ok(path)
    }

    pub fn entries_from_file(path: &Path) -> Result<Vec<SnapshotEntryPreview>, String> {
        Ok(Self::load_from_file(path)?
            .previous_states
            .into_iter()
            .map(SnapshotEntryPreview::from)
            .collect())
    }
}

pub fn list_snapshots(snapshot_dir: &Path) -> Result<Vec<SnapshotMeta>, String> {
    // The CLI and library still receive complete records.
    read_snapshot_list(snapshot_dir, "", usize::MAX).map(|(items, _)| items)
}

pub fn snapshot_page(
    snapshot_dir: &Path,
    format: &str,
    page: usize,
) -> Result<SnapshotPage, String> {
    const SIZE: usize = 20;
    let (items, unreadable) = read_snapshot_list(snapshot_dir, format.trim(), 3)?;
    let total = items.len();
    let page_count = total.div_ceil(SIZE);
    let page = page.min(page_count.saturating_sub(1));
    Ok(SnapshotPage {
        items: items.into_iter().skip(page * SIZE).take(SIZE).collect(),
        page,
        page_count,
        total,
        unreadable,
    })
}

fn read_snapshot_list(
    snapshot_dir: &Path,
    format: &str,
    preview_limit: usize,
) -> Result<(Vec<SnapshotMeta>, usize), String> {
    let entries = match std::fs::read_dir(snapshot_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((Vec::new(), 0)),
        Err(e) => {
            return Err(format!(
                "无法读取还原点目录 {}：{e}",
                snapshot_dir.display()
            ))
        }
    };
    let mut metas = Vec::new();
    let mut read_error = None;
    let mut unreadable = 0;
    let mut readable = 0;
    for entry in entries {
        let path = entry
            .map_err(|e| format!("无法读取还原点条目：{e}"))?
            .path();
        if path.extension().and_then(|s| s.to_str()) != Some("json")
            || path
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("cleanup-backup-"))
        {
            continue;
        }
        let snap = match RestoreSnapshot::load_from_file(&path) {
            Ok(snap) => snap,
            Err(e) => {
                eprintln!("{e}");
                unreadable += 1;
                read_error = Some(e);
                continue;
            }
        };
        let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        readable += 1;
        let entry_count = snap.previous_states.len();
        let entries: Vec<_> = snap
            .previous_states
            .into_iter()
            .filter(|(target, _)| {
                format.is_empty()
                    || target.eq_ignore_ascii_case(format)
                    || target
                        .strip_prefix('.')
                        .is_some_and(|ext| ext.eq_ignore_ascii_case(format))
            })
            .take(preview_limit)
            .map(SnapshotEntryPreview::from)
            .collect();
        if !format.is_empty() && entries.is_empty() {
            continue;
        }
        metas.push(SnapshotMeta {
            id: snap.id,
            path: path.to_string_lossy().to_string(),
            created_at: snap.created_at,
            reason: snap.reason,
            source_profile_name: snap.source_profile_name,
            entry_count,
            pinned: snap.pinned,
            size_bytes,
            entries,
        });
    }
    if readable == 0 {
        if let Some(e) = read_error {
            return Err(e);
        }
    }
    // Timestamps in older backups have second precision. IDs also contain milliseconds.
    metas.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok((metas, unreadable))
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

/// Checks that a path (if it exists) is not a Windows reparse point (junction / symlink).
pub fn ensure_not_reparse_point(path: &Path) -> Result<(), String> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                return Err(format!("拒绝操作符号链接或目录联接：{}", path.display()));
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("无法检查路径 {}：{e}", path.display())),
    }
}

/// Parses an ISO-8601 UTC timestamp like `2026-12-29T06:30:00Z` into Unix seconds.
pub fn parse_utc_iso_epoch(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.len() < 19 || !s.is_ascii() {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: u64 = s.get(11..13)?.parse().ok()?;
    let min: u64 = s.get(14..16)?.parse().ok()?;
    let sec: u64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || min > 59 || sec > 59 {
        return None;
    }
    let days = days_from_civil(year, month, day);
    if days < 0 {
        return None;
    }
    Some((days as u64) * 86_400 + hour * 3600 + min * 60 + sec)
}

pub fn snapshot_storage_stats(snapshot_dir: &Path) -> Result<SnapshotStorageStats, String> {
    ensure_not_reparse_point(snapshot_dir)?;
    let entries = match std::fs::read_dir(snapshot_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SnapshotStorageStats::default())
        }
        Err(e) => return Err(format!("无法读取备份目录 {}：{e}", snapshot_dir.display())),
    };
    let mut stats = SnapshotStorageStats::default();
    for entry in entries {
        let path = entry.map_err(|e| format!("无法读取备份条目：{e}"))?.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if ensure_not_reparse_point(&path).is_err() {
            continue;
        }
        let len = std::fs::symlink_metadata(&path)
            .map(|m| m.len())
            .unwrap_or(0);
        let is_cleanup = path
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("cleanup-backup-"));
        if is_cleanup {
            stats.cleanup_count += 1;
            stats.cleanup_bytes += len;
        } else {
            stats.snapshot_count += 1;
            stats.snapshot_bytes += len;
            if let Ok(snap) = RestoreSnapshot::load_from_file(&path) {
                if snap.pinned {
                    stats.pinned_count += 1;
                }
            }
        }
        stats.total_bytes += len;
    }
    Ok(stats)
}

pub fn set_snapshot_pinned(path: &Path, pinned: bool) -> Result<bool, String> {
    ensure_not_reparse_point(path)?;
    let mut snap = RestoreSnapshot::load_from_file(path)?;
    if snap.pinned != pinned {
        snap.pinned = pinned;
        write_json_atomic(path, &snap)?;
    }
    Ok(snap.pinned)
}

pub fn delete_snapshot_file(path: &Path) -> Result<u64, String> {
    ensure_not_reparse_point(path)?;
    let snap = RestoreSnapshot::load_from_file(path)?;
    if snap.pinned {
        return Err("该备份已锁定，请先取消锁定后再删除".into());
    }
    let size = std::fs::symlink_metadata(path)
        .map(|m| m.len())
        .unwrap_or(0);
    std::fs::remove_file(path).map_err(|e| format!("无法删除备份文件：{e}"))?;
    Ok(size)
}

pub fn prune_snapshots(
    snapshot_dir: &Path,
    max_unpinned_count: Option<usize>,
    max_age_days: Option<u32>,
    dry_run: bool,
) -> Result<SnapshotPruneReport, String> {
    prune_snapshots_confirmed(
        snapshot_dir,
        max_unpinned_count,
        max_age_days,
        dry_run,
        None,
    )
}

pub fn prune_snapshots_confirmed(
    snapshot_dir: &Path,
    max_unpinned_count: Option<usize>,
    max_age_days: Option<u32>,
    dry_run: bool,
    confirmed_paths: Option<&[String]>,
) -> Result<SnapshotPruneReport, String> {
    prune_snapshots_at(
        snapshot_dir,
        max_unpinned_count,
        max_age_days,
        dry_run,
        confirmed_paths,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    )
}

pub fn prune_snapshots_at(
    snapshot_dir: &Path,
    max_unpinned_count: Option<usize>,
    max_age_days: Option<u32>,
    dry_run: bool,
    confirmed_paths: Option<&[String]>,
    now_epoch_secs: u64,
) -> Result<SnapshotPruneReport, String> {
    ensure_not_reparse_point(snapshot_dir)?;
    let (metas, _) = match read_snapshot_list(snapshot_dir, "", 0) {
        Ok(res) => res,
        // When all files are unreadable, do not silently delete anything.
        Err(_) if max_unpinned_count.is_none() && max_age_days.is_none() => {
            return Ok(SnapshotPruneReport::default());
        }
        Err(e) => return Err(e),
    };
    let cutoff = max_age_days.map(|d| now_epoch_secs.saturating_sub((d as u64) * 86_400));
    let mut kept_pinned_count = 0usize;
    let mut seen_unpinned = 0usize;
    let mut candidates: Vec<(PathBuf, u64)> = Vec::new();

    for meta in metas {
        let p = PathBuf::from(&meta.path);
        // Never touch symlinks/reparse points or files outside snapshot_dir.
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if p != snapshot_dir.join(name)
            || name.starts_with("cleanup-backup-")
            || ensure_not_reparse_point(&p).is_err()
        {
            continue;
        }
        if meta.pinned {
            kept_pinned_count += 1;
            continue;
        }
        seen_unpinned += 1;
        let over_count = max_unpinned_count.is_some_and(|limit| seen_unpinned > limit);
        let over_age = cutoff.is_some_and(|limit_epoch| {
            let ts = parse_utc_iso_epoch(&meta.created_at).or_else(|| {
                std::fs::symlink_metadata(&p)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
            });
            ts.is_some_and(|epoch| epoch < limit_epoch)
        });

        if over_count || over_age {
            candidates.push((p, meta.size_bytes));
        }
    }

    let candidate_strings: Vec<String> = candidates
        .iter()
        .map(|(p, _)| p.to_string_lossy().to_string())
        .collect();

    if !dry_run {
        if let Some(expected) = confirmed_paths {
            let mut a: Vec<String> = candidate_strings
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .collect();
            let mut b: Vec<String> = expected.iter().map(|s| s.to_ascii_lowercase()).collect();
            a.sort();
            b.sort();
            if a != b {
                return Err("待清理备份列表已变化，请刷新后再确认".into());
            }
        }
    }

    let mut report = SnapshotPruneReport {
        deleted_count: 0,
        freed_bytes: 0,
        kept_pinned_count,
        target_paths: candidate_strings,
    };

    for (p, size_bytes) in candidates {
        if !dry_run {
            ensure_not_reparse_point(&p)?;
            // Re-verify still unpinned immediately before deleting.
            let latest = RestoreSnapshot::load_from_file(&p)?;
            if latest.pinned {
                report.kept_pinned_count += 1;
                continue;
            }
            std::fs::remove_file(&p).map_err(|e| format!("无法删除旧备份 {}：{e}", p.display()))?;
        }
        report.deleted_count += 1;
        report.freed_bytes += size_bytes;
    }
    Ok(report)
}

#[derive(Debug, Clone)]
pub struct ApplyOptions {
    /// If true, skips associations that already match the desired ProgId.
    pub only_drifted: bool,
    /// If true, computes plan without writing registry or creating snapshot files.
    pub dry_run: bool,
    /// Optional target subset; when `None`, applies all rules in the profile.
    pub target_filter: Option<Vec<String>>,
    /// Where to persist the pre-apply rollback snapshot; `None` skips disk persistence.
    pub snapshot_dir: Option<PathBuf>,
}

impl Default for ApplyOptions {
    fn default() -> Self {
        Self {
            only_drifted: true,
            dry_run: false,
            target_filter: None,
            snapshot_dir: Some(default_data_dir().join("snapshots")),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchApplyItem {
    pub target: String,
    pub expected_prog_id: String,
    pub previous_prog_id: Option<String>,
    pub outcome: Result<ApplyOutcome, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchApplyReport {
    pub profile_name: String,
    pub dry_run: bool,
    pub snapshot_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_sync_error: Option<String>,
    pub applied_count: usize,
    pub skipped_matched_count: usize,
    pub ucpd_protected_count: usize,
    pub missing_target_count: usize,
    pub failed_count: usize,
    pub items: Vec<BatchApplyItem>,
}

impl BatchApplyReport {
    /// Only these writes can also change the user's saved rules.
    pub fn verified_changes(&self) -> impl Iterator<Item = &BatchApplyItem> {
        self.items.iter().filter(|item| {
            !self.dry_run
                && matches!(
                    item.outcome,
                    Ok(ApplyOutcome::Applied {
                        verified_match: true,
                        ..
                    })
                )
        })
    }

    /// Use the same success criteria for a restore, a rollback and an app/category change.
    pub(crate) fn finish(
        profile_name: String,
        dry_run: bool,
        snapshot: Option<(RestoreSnapshot, PathBuf)>,
        items: Vec<BatchApplyItem>,
    ) -> Result<Self, String> {
        if !dry_run
            && items
                .iter()
                .any(|i| matches!(i.outcome, Ok(ApplyOutcome::Applied { .. })))
        {
            notify_shell_assoc_changed();
        }
        Self::summarize(profile_name, dry_run, snapshot, items)
    }

    fn summarize(
        profile_name: String,
        dry_run: bool,
        mut snapshot: Option<(RestoreSnapshot, PathBuf)>,
        items: Vec<BatchApplyItem>,
    ) -> Result<Self, String> {
        let mut report = Self {
            profile_name,
            dry_run,
            snapshot_path: None,
            profile_sync_error: None,
            applied_count: 0,
            skipped_matched_count: 0,
            ucpd_protected_count: 0,
            missing_target_count: 0,
            failed_count: 0,
            items,
        };
        let mut trimmed = false;
        for item in &report.items {
            match &item.outcome {
                Ok(ApplyOutcome::Applied { verified_match, .. }) => {
                    if dry_run || *verified_match {
                        report.applied_count += 1;
                    } else {
                        report.failed_count += 1;
                    }
                }
                Ok(ApplyOutcome::AlreadyMatched { .. }) => report.skipped_matched_count += 1,
                Ok(
                    ApplyOutcome::UcpdProtected { .. }
                    | ApplyOutcome::UnsupportedHashVersion { .. },
                ) => {
                    report.ucpd_protected_count += 1;
                }
                Ok(ApplyOutcome::TargetProgIdMissing { .. }) => report.missing_target_count += 1,
                Err(_) => report.failed_count += 1,
            }
            // A failed read-back may follow a write. Only drop entries known to be untouched.
            if matches!(
                item.outcome,
                Ok(ApplyOutcome::AlreadyMatched { .. }
                    | ApplyOutcome::UcpdProtected { .. }
                    | ApplyOutcome::UnsupportedHashVersion { .. }
                    | ApplyOutcome::TargetProgIdMissing { .. })
            ) {
                if let Some((snap, _)) = &mut snapshot {
                    trimmed |= snap.previous_states.remove(&item.target).is_some();
                }
            }
        }
        if let Some((snap, path)) = snapshot {
            if snap.previous_states.is_empty() {
                std::fs::remove_file(&path).map_err(|e| format!("无法移除未用的还原点：{e}"))?;
            } else {
                if trimmed {
                    write_json_atomic(&path, &snap)
                        .map_err(|e| format!("操作已执行，还原点未能缩减：{e}"))?;
                }
                report.snapshot_path = Some(path.to_string_lossy().into_owned());
            }
        }
        Ok(report)
    }
}

pub fn apply_profile(
    env: &SystemEnv,
    profile: &AssocProfile,
    opts: &ApplyOptions,
) -> Result<BatchApplyReport, String> {
    apply_profile_with_review(env, profile, opts, None)
}

fn check_reviewed_default(
    target: &str,
    observed: &BTreeMap<String, String>,
    current: Option<&str>,
) -> Result<(), String> {
    if matches!((observed.get(target), current), (Some(before), Some(now)) if before.eq_ignore_ascii_case(now))
    {
        Ok(())
    } else {
        Err(format!("{target} 的默认应用已变化，请重新核对"))
    }
}

/// When restoring from the log, the confirmed selection applies only to the defaults shown there.
pub fn apply_profile_with_review(
    env: &SystemEnv,
    profile: &AssocProfile,
    opts: &ApplyOptions,
    observed: Option<&BTreeMap<String, String>>,
) -> Result<BatchApplyReport, String> {
    let filter_set: Option<Vec<String>> = opts
        .target_filter
        .as_ref()
        .map(|list| list.iter().map(|s| normalize_target(s)).collect());

    let mut work_list: Vec<(&String, &AssociationRule, Option<String>)> = Vec::new();
    let mut items = Vec::new();
    let session = AssocQuerySession::new()?;

    for (target, rule) in &profile.rules {
        if let Some(filter) = &filter_set {
            if !filter.iter().any(|f| f == target) {
                continue;
            }
        }
        let prev = session.query_current_default(target)?;
        if let Some(review) = observed {
            check_reviewed_default(target, review, prev.as_deref())?;
        }
        let already = prev
            .as_deref()
            .map(|p| p.eq_ignore_ascii_case(&rule.prog_id))
            .unwrap_or(false);
        if already && opts.only_drifted {
            items.push(BatchApplyItem {
                target: target.clone(),
                expected_prog_id: rule.prog_id.clone(),
                previous_prog_id: prev,
                outcome: Ok(ApplyOutcome::AlreadyMatched {
                    assoc: target.clone(),
                    target_prog_id: rule.prog_id.clone(),
                }),
            });
            continue;
        }
        work_list.push((target, rule, prev));
    }

    // Create automatic rollback snapshot BEFORE modifying any registry key
    let mut backup = None;
    if !opts.dry_run && !work_list.is_empty() {
        if let Some(snap_dir) = &opts.snapshot_dir {
            let mut prev_states = BTreeMap::new();
            for (target, rule, prev) in &work_list {
                let disp = prev.as_deref().map(resolve_prog_id_display_name);
                prev_states.insert(
                    (*target).clone(),
                    SnapshotEntry {
                        profile_change: None,
                        prog_id: prev.clone(),
                        display_name: disp,
                        intended_prog_id: Some(rule.prog_id.clone()),
                    },
                );
            }
            let snapshot = RestoreSnapshot {
                schema_version: SNAPSHOT_SCHEMA_VERSION,
                id: format!("snapshot-{}", utc_now_compact()),
                created_at: utc_now_iso(),
                reason: format!("Pre-apply backup for profile '{}'", profile.name),
                source_profile_name: profile.name.clone(),
                pinned: false,
                previous_states: prev_states,
            };
            let saved = snapshot.save_to_dir(snap_dir)?;
            backup = Some((snapshot, saved));
        }
    }

    let planned = work_list.len();
    for (target, rule, prev) in work_list {
        // Windows and other installers do not share our lock. A later format
        // may have changed while the backup or an earlier write was in progress.
        if let Some(review) = observed {
            let checked = session
                .query_current_default(target)
                .and_then(|now| check_reviewed_default(target, review, now.as_deref()));
            if let Err(reason) = checked {
                if let Some((snap, _)) = &mut backup {
                    snap.previous_states.remove(target);
                }
                items.push(BatchApplyItem {
                    target: target.clone(),
                    expected_prog_id: rule.prog_id.clone(),
                    previous_prog_id: prev,
                    outcome: Err(reason),
                });
                continue;
            }
        }
        let outcome = if opts.dry_run {
            if !is_prog_id_valid(&rule.prog_id) {
                Ok(ApplyOutcome::TargetProgIdMissing {
                    assoc: target.clone(),
                    target_prog_id: rule.prog_id.clone(),
                })
            } else {
                Ok(ApplyOutcome::Applied {
                    assoc: target.clone(),
                    target_prog_id: rule.prog_id.clone(),
                    verified_prog_id: None,
                    verified_match: false,
                    mechanism: "dry-run".into(),
                    computed_hash: String::new(),
                })
            }
        } else {
            apply_association_with_options(env, target, &rule.prog_id, false, true)
        };

        items.push(BatchApplyItem {
            target: target.clone(),
            expected_prog_id: rule.prog_id.clone(),
            previous_prog_id: prev,
            outcome,
        });
    }

    if let Some((snap, path)) = &backup {
        // finish removes an empty backup and keeps uncertain writes for recovery.
        if !snap.previous_states.is_empty() && snap.previous_states.len() != planned {
            write_json_atomic(path, snap)
                .map_err(|e| format!("操作已执行，还原点未能缩减：{e}"))?;
        }
    }
    BatchApplyReport::finish(profile.name.clone(), opts.dry_run, backup, items)
}

mod rollback;
pub use rollback::{preview_snapshot, rollback_selected, rollback_snapshot, SnapshotComparison};

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Tier-3 export: generates a Microsoft-standard `DefaultAssociations.xml` compatible with
/// `DISM /Online /Import-DefaultAppAssociations` and Group Policy.
pub fn export_dism_xml(profile: &AssocProfile) -> String {
    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\r\n");
    xml.push_str("<DefaultAssociations>\r\n");
    for (target, rule) in &profile.rules {
        xml.push_str(&format!(
            "  <Association Identifier=\"{}\" ProgId=\"{}\" ApplicationName=\"{}\" />\r\n",
            xml_escape(target),
            xml_escape(&rule.prog_id),
            xml_escape(&rule.display_name),
        ));
    }
    xml.push_str("</DefaultAssociations>\r\n");
    xml
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reviewed_restore_rechecks_each_default_after_planning() {
        let observed = BTreeMap::from([(".docx".into(), "Office.Doc".into())]);
        assert!(check_reviewed_default(".docx", &observed, Some("office.doc")).is_ok());
        assert!(check_reviewed_default(".docx", &observed, Some("Later.Doc")).is_err());
        assert!(check_reviewed_default(".docx", &observed, None).is_err());
        assert!(check_reviewed_default(".txt", &observed, Some("Office.Doc")).is_err());
    }

    #[test]
    fn dashboard_reuses_scanned_rows_and_checks_unlisted_rules() {
        let mut profile = AssocProfile::new("scan", "Test");
        for target in [".latch_scan_visible", ".latch_scan_hidden"] {
            profile.rules.insert(
                target.into(),
                AssociationRule {
                    prog_id: "Latch.DisplayOnly".into(),
                    display_name: "Example".into(),
                    executable_hint: None,
                    guard_mode: GuardMode::Notify,
                    notes: None,
                },
            );
        }
        let mut row = crate::catalog::build_summary(".latch_scan_visible").unwrap();
        row.effective_prog_id = Some("Latch.DisplayOnly".into());
        row.display_name = Some("Example".into());
        let report = diff_profile_from_scan(&profile, &[row]).unwrap();
        assert_eq!(report.matched_count, 1);
        assert_eq!(report.items.len(), 2);
        assert_eq!(report.items[0].target, ".latch_scan_hidden");
        assert_eq!(report.items[0].actual_prog_id, None);
        assert_eq!(
            report.items[1].actual_display_name.as_deref(),
            Some("Example")
        );
        assert_eq!(diff_profile(&profile).unwrap().matched_count, 0);
    }

    #[test]
    fn equal_identifiers_do_not_mask_a_missing_default_program() {
        let mut profile = AssocProfile::new("scan", "Test");
        let mut row = crate::catalog::build_summary(".latch_scan_missing").unwrap();
        row.effective_prog_id = Some("Latch.Missing".into());
        row.executable_missing = true;
        profile.rules.insert(
            row.target.clone(),
            AssociationRule {
                prog_id: "Latch.Missing".into(),
                display_name: "Missing".into(),
                executable_hint: None,
                guard_mode: GuardMode::AutoRestore,
                notes: None,
            },
        );
        let report = diff_profile_from_scan(&profile, &[row]).unwrap();
        assert_eq!(report.matched_count, 0);
        assert_eq!(report.missing_target_count, 1);
        assert_eq!(report.drifted_count, 0);
        assert!(report.items[0].actual_executable_missing);
        assert_eq!(report.items[0].status, DiffStatus::TargetMissing);
    }

    fn item(target: &str, outcome: ApplyOutcome) -> BatchApplyItem {
        BatchApplyItem {
            target: target.into(),
            expected_prog_id: "Test.New".into(),
            previous_prog_id: Some("Test.Old".into()),
            outcome: Ok(outcome),
        }
    }

    fn unconfirmed() -> BatchApplyItem {
        item(
            ".test",
            ApplyOutcome::Applied {
                assoc: ".test".into(),
                target_prog_id: "Test.New".into(),
                verified_prog_id: None,
                verified_match: false,
                mechanism: "test".into(),
                computed_hash: String::new(),
            },
        )
    }

    #[test]
    fn dry_run_is_a_plan_but_unverified_changes_are_not_successes() {
        for (dry_run, expected) in [(true, (1, 0)), (false, (0, 1))] {
            let report =
                BatchApplyReport::summarize("test".into(), dry_run, None, vec![unconfirmed()])
                    .unwrap();
            assert_eq!((report.applied_count, report.failed_count), expected);
        }
    }

    #[test]
    fn snapshot_keeps_uncertain_writes_and_excludes_untouched_defaults() {
        let dir = std::env::temp_dir().join(format!(
            "latch-backup-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        let snap = RestoreSnapshot {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            id: "test".into(),
            created_at: utc_now_iso(),
            reason: "test".into(),
            source_profile_name: "test".into(),
            pinned: false,
            previous_states: [".test", ".missing"]
                .into_iter()
                .map(|target| {
                    (
                        target.to_owned(),
                        SnapshotEntry {
                            profile_change: None,
                            intended_prog_id: Some("Test.New".into()),
                            prog_id: Some("Test.Old".into()),
                            display_name: None,
                        },
                    )
                })
                .collect(),
        };
        let path = snap.save_to_dir(&dir).unwrap();
        assert!(snap.save_to_dir(&dir).is_err());
        let missing = item(
            ".missing",
            ApplyOutcome::TargetProgIdMissing {
                assoc: ".missing".into(),
                target_prog_id: "Test.Unknown".into(),
            },
        );
        let report = BatchApplyReport::summarize(
            "test".into(),
            false,
            Some((snap, path.clone())),
            vec![unconfirmed(), missing],
        )
        .unwrap();
        assert_eq!(
            (
                report.applied_count,
                report.missing_target_count,
                report.failed_count
            ),
            (0, 1, 1)
        );
        let remaining = RestoreSnapshot::load_from_file(&path).unwrap();
        assert_eq!(remaining.previous_states.len(), 1);
        assert!(remaining.previous_states.contains_key(".test"));
        let broken = dir.join("broken.json");
        std::fs::write(&broken, b"{").unwrap();
        assert_eq!(list_snapshots(&dir).unwrap().len(), 1);
        assert_eq!(snapshot_page(&dir, "", 0).unwrap().unreadable, 1);
        let unchanged = item(
            ".test",
            ApplyOutcome::AlreadyMatched {
                assoc: ".test".into(),
                target_prog_id: "Test.Old".into(),
            },
        );
        let empty = BatchApplyReport::summarize(
            "test".into(),
            false,
            Some((remaining, path.clone())),
            vec![unchanged],
        )
        .unwrap();
        assert_eq!(empty.snapshot_path, None);
        assert!(!path.exists());
        assert!(list_snapshots(&dir).is_err());
        let cleanup = dir.join("cleanup-backup-123.json");
        std::fs::rename(broken, &cleanup).unwrap();
        assert!(list_snapshots(&dir).unwrap().is_empty());
        std::fs::remove_file(cleanup).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn snapshot_pages_filter_before_paging_and_expand_only_when_requested() {
        let dir = std::env::temp_dir().join(format!(
            "latch-history-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        let mut snapshot = RestoreSnapshot {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            id: String::new(),
            created_at: "2026-12-29T06:30:00Z".into(),
            reason: "test".into(),
            source_profile_name: "test".into(),
            pinned: false,
            previous_states: [".a", ".b", ".c", ".docx", "https"]
                .into_iter()
                .map(|key| {
                    (
                        key.into(),
                        SnapshotEntry {
                            profile_change: None,
                            intended_prog_id: None,
                            prog_id: None,
                            display_name: None,
                        },
                    )
                })
                .collect(),
        };
        for idx in 0..21 {
            snapshot.id = format!("snapshot-20261229-063000-{idx:03}");
            snapshot.save_to_dir(&dir).unwrap();
            snapshot.previous_states.remove(".docx");
        }
        let initial = snapshot_page(&dir, "", 0).unwrap();
        assert_eq!(
            (initial.total, initial.page_count, initial.items.len()),
            (21, 2, 20)
        );
        assert!(initial.items[0].id.ends_with("020"));
        assert_eq!(initial.items[0].entries.len(), 3);
        let last = snapshot_page(&dir, "", 1).unwrap();
        assert_eq!(last.items.len(), 1);
        let path = Path::new(&last.items[0].path);
        assert_eq!(RestoreSnapshot::entries_from_file(path).unwrap().len(), 5);
        let matched = snapshot_page(&dir, " DOCX ", 0).unwrap();
        assert_eq!(matched.total, 1);
        assert_eq!(matched.items[0].entries[0].target, ".docx");
        assert_eq!(matched.items[0].path, last.items[0].path);
        assert_eq!(snapshot_page(&dir, ".doc", 0).unwrap().total, 0);
        assert_eq!(snapshot_page(&dir, "https", 0).unwrap().total, 21);
        assert_eq!(list_snapshots(&dir).unwrap()[20].entries.len(), 5);
        for meta in initial.items.into_iter().chain(last.items) {
            std::fs::remove_file(meta.path).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn failed_atomic_replace_removes_temp_and_preserves_original() {
        let dir = std::env::temp_dir().join(format!(
            "latch-atomic-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        let path = dir.join("settings.json");
        write_json_atomic(&path, &vec![1]).unwrap();
        let original = std::fs::read(&path).unwrap();
        // An open Windows handle without delete sharing blocks replacement.
        use std::os::windows::fs::OpenOptionsExt;
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        assert!(write_json_atomic(&path, &vec![2]).is_err());
        drop(lock);
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn pinned_snapshots_are_protected_from_delete_and_prune() {
        let dir = std::env::temp_dir().join(format!(
            "latch-prune-test-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        let make = |id: &str, created_at: &str, pinned: bool| RestoreSnapshot {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            id: id.into(),
            created_at: created_at.into(),
            reason: "test".into(),
            source_profile_name: "Work".into(),
            pinned,
            previous_states: BTreeMap::from([(
                ".mp4".into(),
                SnapshotEntry {
                    profile_change: None,
                    intended_prog_id: None,
                    prog_id: Some("PotPlayer".into()),
                    display_name: Some("PotPlayer".into()),
                },
            )]),
        };
        let p_old_pinned = make("snapshot-1", "2026-01-01T00:00:00Z", false)
            .save_to_dir(&dir)
            .unwrap();
        assert!(set_snapshot_pinned(&p_old_pinned, true).unwrap());
        assert!(delete_snapshot_file(&p_old_pinned).is_err());

        let p_old = make("snapshot-2", "2026-01-02T00:00:00Z", false)
            .save_to_dir(&dir)
            .unwrap();
        let p_mid = make("snapshot-3", "2026-12-20T00:00:00Z", false)
            .save_to_dir(&dir)
            .unwrap();
        let p_new = make("snapshot-4", "2026-12-29T00:00:00Z", false)
            .save_to_dir(&dir)
            .unwrap();

        let stats = snapshot_storage_stats(&dir).unwrap();
        assert_eq!(stats.snapshot_count, 4);
        assert_eq!(stats.pinned_count, 1);
        assert!(stats.total_bytes > 0);

        let now = parse_utc_iso_epoch("2026-12-30T00:00:00Z").unwrap();
        // Multibyte corrupted timestamp must return None instead of panicking.
        assert_eq!(parse_utc_iso_epoch("2026-12-30T00:00:秒Z"), None);

        let dry = prune_snapshots_at(&dir, Some(2), None, true, None, now).unwrap();
        assert_eq!(dry.deleted_count, 1);
        assert_eq!(dry.kept_pinned_count, 1);
        assert_eq!(dry.target_paths.len(), 1);
        assert!(p_old.exists());

        // Stale confirmation set must be rejected without deleting anything.
        assert!(prune_snapshots_at(
            &dir,
            Some(2),
            None,
            false,
            Some(&["stale.json".into()]),
            now
        )
        .is_err());
        assert!(p_old.exists());

        let applied =
            prune_snapshots_at(&dir, Some(2), None, false, Some(&dry.target_paths), now).unwrap();
        assert_eq!(applied.deleted_count, 1);
        assert_eq!(applied.kept_pinned_count, 1);
        assert!(p_old_pinned.exists());
        assert!(!p_old.exists());
        assert!(p_mid.exists());
        assert!(p_new.exists());

        // Age-based pruning (5 days) deletes p_mid (10 days old), keeps p_new (1 day old) and p_old_pinned.
        let by_age = prune_snapshots_at(&dir, None, Some(5), false, None, now).unwrap();
        assert_eq!(by_age.deleted_count, 1);
        assert!(p_old_pinned.exists());
        assert!(!p_mid.exists());
        assert!(p_new.exists());

        // Unpin then delete succeeds.
        assert!(!set_snapshot_pinned(&p_old_pinned, false).unwrap());
        assert!(delete_snapshot_file(&p_old_pinned).unwrap() > 0);
        assert!(delete_snapshot_file(&p_new).unwrap() > 0);
        std::fs::remove_dir(dir).unwrap();
    }
}
