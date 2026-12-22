//! Category-level application discovery and consolidated batch default-app switching.

use crate::applier::{apply_association_with_options, notify_shell_assoc_changed, ApplyOutcome};
use crate::assoc::{
    is_prog_id_valid, list_prog_id_candidates_with_ctx, normalize_target, query_current_default,
    resolve_prog_id_display_name, AssocQuerySession, ProgIdCandidate, ProgIdMetaCache,
    RegisteredAppIndex,
};
use crate::catalog::is_likely_ucpd_protected;
use crate::deeplink::{DeepLinkIndex, DeepLinkKind};
use crate::env::SystemEnv;
use crate::profile::{
    utc_now_compact, utc_now_iso, BatchApplyItem, BatchApplyReport, RestoreSnapshot, SnapshotEntry,
    SNAPSHOT_SCHEMA_VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryAppOption {
    pub app_key: String,
    pub display_name: String,
    pub executable: Option<String>,
    pub resolved_icon: Option<String>,
    pub is_uwp: bool,
    pub is_custom: bool,
    /// Exact registered ProgId per normalized target (e.g. ".docx" -> "Word.Document.12.ksobak")
    pub target_prog_ids: BTreeMap<String, String>,
    /// Targets among `target_prog_ids` that are already bound to this app
    pub already_current_targets: Vec<String>,
    /// Targets among `target_prog_ids` commonly guarded by UCPD.sys
    pub ucpd_targets: Vec<String>,
}

fn grouping_key_for_candidate(cand: &ProgIdCandidate) -> String {
    if let Some(exe) = &cand.executable {
        let clean = exe.trim().to_ascii_lowercase();
        if !clean.is_empty() {
            return format!("exe:{clean}");
        }
    }
    if cand.is_uwp {
        if let DeepLinkKind::RegisteredAumid(aumid) = &cand.deeplink.kind {
            let pkg_family = aumid.split('!').next().unwrap_or(aumid).to_ascii_lowercase();
            if !pkg_family.is_empty() {
                return format!("uwp:{pkg_family}");
            }
        }
        return format!("uwp-name:{}", cand.display_name.trim().to_ascii_lowercase());
    }
    format!("pid:{}", cand.prog_id.to_ascii_lowercase())
}

/// Aggregates all actionable candidate apps across a set of file extensions/protocols,
/// grouping multi-extension handlers (e.g., PotPlayer across `.mp4`/`.mkv`, Word across `.doc`/`.docx`,
/// Photos across `.png`/`.jpg`/`.webp`) into a single selectable application with exact per-extension ProgIds.
pub fn list_category_app_options(targets: &[String]) -> Vec<CategoryAppOption> {
    let idx = RegisteredAppIndex::build();
    let session = AssocQuerySession::new().ok();
    let mut deeplink_index = DeepLinkIndex::build();
    let mut meta_cache = ProgIdMetaCache::default();
    let mut map: HashMap<String, CategoryAppOption> = HashMap::new();

    for raw_target in targets {
        let norm_target = normalize_target(raw_target);
        if norm_target.is_empty() {
            continue;
        }
        let Ok(cands) = list_prog_id_candidates_with_ctx(
            &norm_target,
            Some(&idx),
            session.as_ref(),
            &mut deeplink_index,
            &mut meta_cache,
        ) else {
            continue;
        };

        for cand in cands {
            let key = grouping_key_for_candidate(&cand);
            let entry = map.entry(key.clone()).or_insert_with(|| CategoryAppOption {
                app_key: key,
                display_name: cand.display_name.clone(),
                executable: cand.executable.clone(),
                resolved_icon: cand.resolved_icon.clone(),
                is_uwp: cand.is_uwp,
                is_custom: cand.is_custom,
                target_prog_ids: BTreeMap::new(),
                already_current_targets: Vec::new(),
                ucpd_targets: Vec::new(),
            });

            if entry.resolved_icon.is_none() && cand.resolved_icon.is_some() {
                entry.resolved_icon = cand.resolved_icon.clone();
            }
            if entry.executable.is_none() && cand.executable.is_some() {
                entry.executable = cand.executable.clone();
            }

            // Record exact per-extension ProgId (if already present, prefer current)
            if cand.is_current || !entry.target_prog_ids.contains_key(&norm_target) {
                entry
                    .target_prog_ids
                    .insert(norm_target.clone(), cand.prog_id.clone());
            }

            if cand.is_current && !entry.already_current_targets.contains(&norm_target) {
                entry.already_current_targets.push(norm_target.clone());
            }

            if is_likely_ucpd_protected(&norm_target) && !entry.ucpd_targets.contains(&norm_target)
            {
                entry.ucpd_targets.push(norm_target.clone());
            }
        }
    }

    let mut out: Vec<CategoryAppOption> = map.into_values().collect();
    for item in &mut out {
        item.already_current_targets.sort();
        item.ucpd_targets.sort();
    }

    // Sort by most supported extensions in this category first, then custom apps, then name
    out.sort_by(|a, b| {
        b.target_prog_ids
            .len()
            .cmp(&a.target_prog_ids.len())
            .then_with(|| b.is_custom.cmp(&a.is_custom))
            .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
    });

    out
}

/// Applies an explicit `target -> ProgId` mapping as a single atomic batch with one consolidated
/// rollback snapshot and a single trailing `SHChangeNotify`.
pub fn apply_target_prog_id_batch(
    env: &SystemEnv,
    batch_label: &str,
    mappings: &BTreeMap<String, String>,
    snapshot_dir: Option<&Path>,
) -> Result<BatchApplyReport, String> {
    let mut plan: Vec<(String, String, Option<String>)> = Vec::new();
    let mut items: Vec<BatchApplyItem> = Vec::new();
    let mut skipped_matched_count = 0usize;
    let mut missing_target_count = 0usize;

    for (raw_target, prog_id) in mappings {
        let target = normalize_target(raw_target);
        if target.is_empty() || prog_id.trim().is_empty() {
            continue;
        }
        let current = query_current_default(&target).ok().flatten();
        if current
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case(prog_id))
            .unwrap_or(false)
        {
            skipped_matched_count += 1;
            items.push(BatchApplyItem {
                target: target.clone(),
                expected_prog_id: prog_id.clone(),
                previous_prog_id: current,
                outcome: Ok(ApplyOutcome::AlreadyMatched {
                    assoc: target,
                    target_prog_id: prog_id.clone(),
                }),
            });
            continue;
        }

        if !is_prog_id_valid(prog_id) {
            missing_target_count += 1;
            items.push(BatchApplyItem {
                target: target.clone(),
                expected_prog_id: prog_id.clone(),
                previous_prog_id: current,
                outcome: Ok(ApplyOutcome::TargetProgIdMissing {
                    assoc: target,
                    target_prog_id: prog_id.clone(),
                }),
            });
            continue;
        }

        plan.push((target, prog_id.clone(), current));
    }

    let mut snapshot_path: Option<String> = None;
    if !plan.is_empty() {
        if let Some(dir) = snapshot_dir {
            let mut prev_states = BTreeMap::new();
            for (target, _, prev) in &plan {
                prev_states.insert(
                    target.clone(),
                    SnapshotEntry {
                        display_name: prev.as_deref().map(resolve_prog_id_display_name),
                        prog_id: prev.clone(),
                    },
                );
            }
            let snap = RestoreSnapshot {
                schema_version: SNAPSHOT_SCHEMA_VERSION,
                id: format!("snapshot-{}", utc_now_compact()),
                created_at: utc_now_iso(),
                reason: format!("批量设置「{batch_label}」前的自动备份"),
                source_profile_name: format!("批量设置 · {batch_label}"),
                previous_states: prev_states,
            };
            let saved = snap.save_to_dir(dir)?;
            snapshot_path = Some(saved.to_string_lossy().to_string());
        }
    }

    let mut applied_count = 0usize;
    let mut ucpd_protected_count = 0usize;
    let mut failed_count = 0usize;

    for (target, prog_id, prev) in plan {
        match apply_association_with_options(env, &target, &prog_id, false, true) {
            Ok(outcome) => {
                match &outcome {
                    ApplyOutcome::Applied { verified_match, .. } => {
                        if *verified_match {
                            applied_count += 1;
                        } else {
                            failed_count += 1;
                        }
                    }
                    ApplyOutcome::AlreadyMatched { .. } => skipped_matched_count += 1,
                    ApplyOutcome::UcpdProtected { .. }
                    | ApplyOutcome::UnsupportedHashVersion { .. } => ucpd_protected_count += 1,
                    ApplyOutcome::TargetProgIdMissing { .. } => missing_target_count += 1,
                }
                items.push(BatchApplyItem {
                    target,
                    expected_prog_id: prog_id,
                    previous_prog_id: prev,
                    outcome: Ok(outcome),
                });
            }
            Err(e) => {
                failed_count += 1;
                items.push(BatchApplyItem {
                    target,
                    expected_prog_id: prog_id,
                    previous_prog_id: prev,
                    outcome: Err(e),
                });
            }
        }
    }

    if applied_count > 0 {
        notify_shell_assoc_changed();
    } else if let Some(ref sp) = snapshot_path {
        let _ = std::fs::remove_file(sp);
        snapshot_path = None;
    }

    items.sort_by(|a, b| a.target.cmp(&b.target));

    Ok(BatchApplyReport {
        profile_name: batch_label.to_string(),
        dry_run: false,
        snapshot_path,
        applied_count,
        skipped_matched_count,
        ucpd_protected_count,
        missing_target_count,
        failed_count,
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deeplink::DeepLinkResult;

    #[test]
    fn test_uwp_grouping_merges_same_package_family() {
        let c1 = ProgIdCandidate {
            prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre".into(),
            display_name: "照片查看器".into(),
            executable: None,
            default_icon: None,
            resolved_icon: None,
            is_current: true,
            is_uwp: true,
            is_custom: false,
            source: "CurrentDefault".into(),
            deeplink: DeepLinkResult {
                kind: DeepLinkKind::RegisteredAumid(
                    "Microsoft.Windows.Photos_8wekyb3d8bbwe!App".into(),
                ),
                uri: "ms-settings:defaultapps".into(),
            },
        };
        let c2 = ProgIdCandidate {
            prog_id: "AppX43hnxtbyyps62jhe9sqpdzxn1790zetc".into(),
            display_name: "照片查看器".into(),
            executable: None,
            default_icon: None,
            resolved_icon: None,
            is_current: false,
            is_uwp: true,
            is_custom: false,
            source: "HKCU OpenWithProgids".into(),
            deeplink: DeepLinkResult {
                kind: DeepLinkKind::RegisteredAumid(
                    "Microsoft.Windows.Photos_8wekyb3d8bbwe!App".into(),
                ),
                uri: "ms-settings:defaultapps".into(),
            },
        };
        assert_eq!(
            grouping_key_for_candidate(&c1),
            grouping_key_for_candidate(&c2)
        );
    }
}
