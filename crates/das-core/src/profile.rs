//! Profile management (JSON), tamper diffing, pre-apply snapshots, rollback, and DISM XML export.

use crate::applier::{
    apply_association_with_options, notify_shell_assoc_changed, ApplyOutcome,
};
use crate::assoc::{
    assoc_query_string, is_prog_id_valid, list_prog_id_candidates, normalize_target,
    query_current_default, resolve_prog_id_display_name, RegisteredAppIndex,
};
use crate::catalog::{categorize_target, is_likely_ucpd_protected, AssocCategory};
use crate::deeplink::{resolve_settings_deeplink, DeepLinkResult};
use crate::env::SystemEnv;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use windows::Win32::System::SystemInformation::GetSystemTime;
use windows::Win32::UI::Shell::ASSOCSTR_EXECUTABLE;

pub const PROFILE_SCHEMA_VERSION: u32 = 1;
pub const SNAPSHOT_SCHEMA_VERSION: u32 = 1;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    ) -> Self {
        let name_str = name.into();
        let id = format!("profile-{}", utc_now_compact());
        let mut profile = Self::new(id, name_str);

        for raw in targets {
            let target = normalize_target(raw);
            if target.is_empty() {
                continue;
            }
            if let Ok(Some(prog_id)) = query_current_default(&target) {
                let display_name = resolve_prog_id_display_name(&prog_id);
                let executable_hint = assoc_query_string(&prog_id, ASSOCSTR_EXECUTABLE).map(|p| {
                    Path::new(&p)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(&p)
                        .to_string()
                });
                profile.rules.insert(
                    target,
                    AssociationRule {
                        prog_id,
                        display_name,
                        executable_hint,
                        guard_mode: default_guard,
                        notes: None,
                    },
                );
            }
        }
        profile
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
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating dir {}: {e}", parent.display()))?;
            }
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed serializing profile: {e}"))?;
        std::fs::write(path, json)
            .map_err(|e| format!("Failed writing profile {}: {e}", path.display()))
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

pub fn diff_profile(profile: &AssocProfile) -> DiffReport {
    let mut items = Vec::with_capacity(profile.rules.len());
    let mut matched_count = 0usize;
    let mut drifted_count = 0usize;
    let mut missing_target_count = 0usize;
    let mut unset_count = 0usize;

    let mut reg_index: Option<RegisteredAppIndex> = None;

    for (target, rule) in &profile.rules {
        let actual_prog_id = query_current_default(target).ok().flatten();
        let actual_display_name = actual_prog_id
            .as_deref()
            .map(resolve_prog_id_display_name);

        let target_valid = is_prog_id_valid(&rule.prog_id);
        let is_match = actual_prog_id
            .as_deref()
            .map(|a| a.eq_ignore_ascii_case(&rule.prog_id))
            .unwrap_or(false);

        let mut fallback_suggestions = Vec::new();
        let status = if is_match {
            matched_count += 1;
            DiffStatus::Matched
        } else if !target_valid {
            missing_target_count += 1;
            // Cross-machine hint: search local candidates matching executable_hint filename
            if let Some(hint) = &rule.executable_hint {
                let idx = reg_index.get_or_insert_with(RegisteredAppIndex::build);
                if let Ok(cands) = list_prog_id_candidates(target, Some(idx)) {
                    for c in cands {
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

        let deeplink = resolve_settings_deeplink(&rule.prog_id, Some(target));

        items.push(DiffItem {
            target: target.clone(),
            category: categorize_target(target),
            likely_ucpd_protected: is_likely_ucpd_protected(target),
            status,
            expected_prog_id: rule.prog_id.clone(),
            expected_display_name: rule.display_name.clone(),
            actual_prog_id,
            actual_display_name,
            guard_mode: rule.guard_mode,
            deeplink,
            fallback_suggestions,
        });
    }

    DiffReport {
        profile_name: profile.name.clone(),
        checked_at: utc_now_iso(),
        matched_count,
        drifted_count,
        missing_target_count,
        unset_count,
        items,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotEntry {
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
    pub previous_states: BTreeMap<String, SnapshotEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotMeta {
    pub id: String,
    pub path: String,
    pub created_at: String,
    pub reason: String,
    pub source_profile_name: String,
    pub entry_count: usize,
}

impl RestoreSnapshot {
    pub fn load_from_file(path: &Path) -> Result<Self, String> {
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed reading snapshot {}: {e}", path.display()))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed parsing snapshot {}: {e}", path.display()))
    }

    pub fn save_to_dir(&self, dir: &Path) -> Result<PathBuf, String> {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("Failed creating snapshot dir {}: {e}", dir.display()))?;
        let path = dir.join(format!("{}.json", self.id));
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed serializing snapshot: {e}"))?;
        std::fs::write(&path, json)
            .map_err(|e| format!("Failed writing snapshot {}: {e}", path.display()))?;
        Ok(path)
    }
}

pub fn list_snapshots(snapshot_dir: &Path) -> Result<Vec<SnapshotMeta>, String> {
    if !snapshot_dir.exists() {
        return Ok(Vec::new());
    }
    let mut metas = Vec::new();
    let entries = std::fs::read_dir(snapshot_dir)
        .map_err(|e| format!("Failed reading snapshot dir {}: {e}", snapshot_dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(snap) = RestoreSnapshot::load_from_file(&path) {
            metas.push(SnapshotMeta {
                id: snap.id,
                path: path.to_string_lossy().to_string(),
                created_at: snap.created_at,
                reason: snap.reason,
                source_profile_name: snap.source_profile_name,
                entry_count: snap.previous_states.len(),
            });
        }
    }
    // Newest first
    metas.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(metas)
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
    pub applied_count: usize,
    pub skipped_matched_count: usize,
    pub ucpd_protected_count: usize,
    pub missing_target_count: usize,
    pub failed_count: usize,
    pub items: Vec<BatchApplyItem>,
}

pub fn apply_profile(
    env: &SystemEnv,
    profile: &AssocProfile,
    opts: &ApplyOptions,
) -> Result<BatchApplyReport, String> {
    let filter_set: Option<Vec<String>> = opts
        .target_filter
        .as_ref()
        .map(|list| list.iter().map(|s| normalize_target(s)).collect());

    let mut work_list: Vec<(&String, &AssociationRule, Option<String>)> = Vec::new();
    let mut skipped_matched_count = 0usize;
    let mut items = Vec::new();

    for (target, rule) in &profile.rules {
        if let Some(filter) = &filter_set {
            if !filter.iter().any(|f| f == target) {
                continue;
            }
        }
        let prev = query_current_default(target).ok().flatten();
        let already = prev
            .as_deref()
            .map(|p| p.eq_ignore_ascii_case(&rule.prog_id))
            .unwrap_or(false);
        if already && opts.only_drifted {
            skipped_matched_count += 1;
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
    let mut snapshot_path: Option<String> = None;
    if !opts.dry_run && !work_list.is_empty() {
        if let Some(snap_dir) = &opts.snapshot_dir {
            let mut prev_states = BTreeMap::new();
            for (target, _, prev) in &work_list {
                let disp = prev.as_deref().map(resolve_prog_id_display_name);
                prev_states.insert(
                    (*target).clone(),
                    SnapshotEntry {
                        prog_id: prev.clone(),
                        display_name: disp,
                    },
                );
            }
            let snapshot = RestoreSnapshot {
                schema_version: SNAPSHOT_SCHEMA_VERSION,
                id: format!("snapshot-{}", utc_now_compact()),
                created_at: utc_now_iso(),
                reason: format!("Pre-apply backup for profile '{}'", profile.name),
                source_profile_name: profile.name.clone(),
                previous_states: prev_states,
            };
            let saved = snapshot.save_to_dir(snap_dir)?;
            snapshot_path = Some(saved.to_string_lossy().to_string());
        }
    }

    let mut applied_count = 0usize;
    let mut ucpd_protected_count = 0usize;
    let mut missing_target_count = 0usize;
    let mut failed_count = 0usize;
    let mut any_written = false;

    for (target, rule, prev) in work_list {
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

        match &outcome {
            Ok(ApplyOutcome::Applied { .. }) => {
                applied_count += 1;
                if !opts.dry_run {
                    any_written = true;
                }
            }
            Ok(ApplyOutcome::AlreadyMatched { .. }) => skipped_matched_count += 1,
            Ok(ApplyOutcome::UcpdProtected { .. })
            | Ok(ApplyOutcome::UnsupportedHashVersion { .. }) => ucpd_protected_count += 1,
            Ok(ApplyOutcome::TargetProgIdMissing { .. }) => missing_target_count += 1,
            Err(_) => failed_count += 1,
        }

        items.push(BatchApplyItem {
            target: target.clone(),
            expected_prog_id: rule.prog_id.clone(),
            previous_prog_id: prev,
            outcome,
        });
    }

    if any_written {
        notify_shell_assoc_changed();
    }

    Ok(BatchApplyReport {
        profile_name: profile.name.clone(),
        dry_run: opts.dry_run,
        snapshot_path,
        applied_count,
        skipped_matched_count,
        ucpd_protected_count,
        missing_target_count,
        failed_count,
        items,
    })
}

pub fn rollback_snapshot(
    env: &SystemEnv,
    snapshot_path: &Path,
) -> Result<BatchApplyReport, String> {
    let snap = RestoreSnapshot::load_from_file(snapshot_path)?;
    let mut synthetic = AssocProfile::new(
        format!("rollback-{}", snap.id),
        format!("Rollback({})", snap.id),
    );
    for (target, entry) in snap.previous_states {
        if let Some(pid) = entry.prog_id {
            synthetic.rules.insert(
                target,
                AssociationRule {
                    display_name: entry.display_name.unwrap_or_else(|| pid.clone()),
                    prog_id: pid,
                    executable_hint: None,
                    guard_mode: GuardMode::RecordOnly,
                    notes: None,
                },
            );
        }
    }

    let opts = ApplyOptions {
        only_drifted: true,
        dry_run: false,
        target_filter: None,
        snapshot_dir: None,
    };
    apply_profile(env, &synthetic, &opts)
}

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
