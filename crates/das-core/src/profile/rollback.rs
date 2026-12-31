use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComparisonStatus {
    Same,
    Ready,
    Changed,
    Unknown,
    Missing,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotRulePreview {
    #[serde(flatten)]
    pub change: SnapshotRuleChange,
    pub can_restore: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotComparison {
    pub target: String,
    pub prog_id: Option<String>,
    pub display_name: Option<String>,
    pub current_prog_id: Option<String>,
    pub current_name: Option<String>,
    pub status: ComparisonStatus,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_change: Option<SnapshotRulePreview>,
}

fn same(a: Option<&str>, b: Option<&str>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        (None, None) => true,
        _ => false,
    }
}

fn comparison_status(entry: &SnapshotEntry, current: Option<&str>) -> ComparisonStatus {
    if same(entry.prog_id.as_deref(), current) {
        ComparisonStatus::Same
    } else if entry
        .prog_id
        .as_deref()
        .is_some_and(|pid| !is_prog_id_valid(pid))
    {
        ComparisonStatus::Missing
    } else if entry.intended_prog_id.is_none() {
        ComparisonStatus::Unknown
    } else if same(entry.intended_prog_id.as_deref(), current) {
        ComparisonStatus::Ready
    } else {
        ComparisonStatus::Changed
    }
}

pub fn preview_snapshot(path: &Path) -> Result<Vec<SnapshotComparison>, String> {
    let snap = RestoreSnapshot::load_from_file(path)?;
    let session = AssocQuerySession::new()?;
    let mut rows = Vec::with_capacity(snap.previous_states.len());
    for (target, entry) in snap.previous_states {
        let (current, status, error) = match session.query_current_default(&target) {
            Ok(current) => {
                let status = comparison_status(&entry, current.as_deref());
                (current, status, None)
            }
            Err(e) => (None, ComparisonStatus::Error, Some(e)),
        };
        rows.push(SnapshotComparison {
            target,
            prog_id: entry.prog_id,
            display_name: entry.display_name,
            current_name: current.as_deref().map(resolve_prog_id_display_name),
            current_prog_id: current,
            status,
            error,
            profile_change: entry.profile_change.map(|change| SnapshotRulePreview {
                change,
                can_restore: false,
            }),
        });
    }
    Ok(rows)
}

fn selected_entries(
    snap: &mut RestoreSnapshot,
    selected: &[SnapshotComparison],
    mut query: impl FnMut(&str) -> Result<Option<String>, String>,
) -> Result<BTreeMap<String, SnapshotEntry>, String> {
    if selected.is_empty() {
        return Err("请先选择要还原的格式".into());
    }
    let mut entries = BTreeMap::new();
    let mut reverse = BTreeMap::new();
    for row in selected {
        let target = &row.target;
        if target.is_empty()
            || target != &normalize_target(target)
            || target.contains(['\\', '/', '\0'])
        {
            return Err("还原点中的格式无效".into());
        }
        // Only IDs from this backup can be used. Never take a new application from the UI.
        let entry = snap
            .previous_states
            .remove(target)
            .ok_or_else(|| format!("{target} 不在本次备份中或重复选择"))?;
        let current = query(target)?;
        let status = comparison_status(&entry, current.as_deref());
        if !same(row.prog_id.as_deref(), entry.prog_id.as_deref())
            || !same(row.current_prog_id.as_deref(), current.as_deref())
            || row.profile_change.as_ref().map(|p| &p.change) != entry.profile_change.as_ref()
            || status != row.status
            || !matches!(
                status,
                ComparisonStatus::Ready | ComparisonStatus::Changed | ComparisonStatus::Unknown
            )
        {
            return Err(format!("{target} 的打开方式或备份已变化，请重新核对"));
        }
        reverse.insert(
            target.clone(),
            SnapshotEntry {
                profile_change: None,
                display_name: current.as_deref().map(resolve_prog_id_display_name),
                prog_id: current,
                intended_prog_id: entry.prog_id.clone(),
            },
        );
        entries.insert(target.clone(), entry);
    }
    snap.previous_states = entries;
    Ok(reverse)
}

/// Desktop restore is limited to the visible, confirmed subset. A new backup also
/// lets the user undo that choice without touching any of the other formats.
pub fn rollback_selected(
    env: &SystemEnv,
    path: &Path,
    selected: &[SnapshotComparison],
    dir: &Path,
) -> Result<BatchApplyReport, String> {
    let mut snap = RestoreSnapshot::load_from_file(path)?;
    let session = AssocQuerySession::new()?;
    let previous_states =
        selected_entries(&mut snap, selected, |t| session.query_current_default(t))?;
    let reverse = RestoreSnapshot {
        schema_version: SNAPSHOT_SCHEMA_VERSION,
        id: format!("snapshot-{}", utc_now_compact()),
        created_at: utc_now_iso(),
        reason: format!("还原「{}」前的自动备份", snap.source_profile_name),
        source_profile_name: "历史还原".into(),
        pinned: false,
        previous_states,
    };
    let saved = reverse.save_to_dir(dir)?;
    rollback(env, snap, &session, Some((reverse, saved)))
}

/// Preserve the CLI's whole-file rollback.
pub fn rollback_snapshot(
    env: &SystemEnv,
    snapshot_path: &Path,
) -> Result<BatchApplyReport, String> {
    let snap = RestoreSnapshot::load_from_file(snapshot_path)?;
    rollback(env, snap, &AssocQuerySession::new()?, None)
}

fn rollback(
    env: &SystemEnv,
    snap: RestoreSnapshot,
    session: &AssocQuerySession,
    backup: Option<(RestoreSnapshot, PathBuf)>,
) -> Result<BatchApplyReport, String> {
    let mut items = Vec::with_capacity(snap.previous_states.len());
    for (raw_target, entry) in snap.previous_states {
        let target = normalize_target(&raw_target);
        let wanted = entry.prog_id.as_deref();
        let mut previous_prog_id = None;
        let outcome = session.query_current_default(&target).and_then(|current| {
            previous_prog_id = current;
            let before = previous_prog_id.as_deref();
            if same(before, wanted) {
                return Ok(ApplyOutcome::AlreadyMatched {
                    assoc: target.clone(),
                    target_prog_id: wanted.unwrap_or_default().to_owned(),
                });
            }
            if let Some((saved, _)) = &backup {
                if !same(
                    before,
                    saved.previous_states[&raw_target].prog_id.as_deref(),
                ) {
                    return Err("确认后默认应用再次变化，已跳过".into());
                }
            }
            match wanted {
                None => clear_association(env, &target, false),
                Some(pid) => apply_association_with_options(env, &target, pid, false, true),
            }
        });
        items.push(BatchApplyItem {
            target,
            expected_prog_id: entry.prog_id.unwrap_or_default(),
            previous_prog_id,
            outcome,
        });
    }
    BatchApplyReport::finish(format!("Rollback({})", snap.id), false, backup, items)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn backup() -> RestoreSnapshot {
        serde_json::from_str(
            r#"{
            "schema_version":1,"id":"demo","created_at":"2026","source_profile_name":"test",
            "reason":"test","previous_states":{".one":{"prog_id":null,"display_name":null},
            ".two":{"prog_id":null,"display_name":null,"intended_prog_id":"Test.New"}}
        }"#,
        )
        .unwrap()
    }

    fn choice() -> SnapshotComparison {
        SnapshotComparison {
            target: ".two".into(),
            prog_id: None,
            display_name: None,
            current_name: None,
            current_prog_id: Some("Test.New".into()),
            status: ComparisonStatus::Ready,
            error: None,
            profile_change: None,
        }
    }

    #[test]
    fn distinguishes_legacy_matching_and_later_changes() {
        let snap = backup();
        let old = &snap.previous_states[".one"];
        let new = &snap.previous_states[".two"];
        assert_eq!(comparison_status(old, None), ComparisonStatus::Same);
        assert_eq!(
            comparison_status(old, Some("other")),
            ComparisonStatus::Unknown
        );
        assert_eq!(
            comparison_status(new, Some("test.new")),
            ComparisonStatus::Ready
        );
        assert_eq!(
            comparison_status(new, Some("other")),
            ComparisonStatus::Changed
        );
    }

    #[test]
    fn only_selected_entries_reach_rollback_and_its_reverse_backup() {
        let mut snap = backup();
        let reverse =
            selected_entries(&mut snap, &[choice()], |_| Ok(Some("Test.New".into()))).unwrap();
        assert_eq!(snap.previous_states.keys().collect::<Vec<_>>(), [".two"]);
        assert_eq!(reverse.len(), 1);
        assert_eq!(reverse[".two"].prog_id.as_deref(), Some("Test.New"));
    }

    #[test]
    fn rollback_rejects_rule_changes_that_differ_from_the_backup() {
        let mut snap = backup();
        let change = SnapshotRuleChange {
            profile_id: "work".into(),
            profile_name: "Work".into(),
            before: None,
            after: Some(AssociationRule {
                prog_id: "Test.New".into(),
                display_name: "Test".into(),
                executable_hint: None,
                guard_mode: GuardMode::Notify,
                notes: None,
            }),
        };
        snap.previous_states.get_mut(".two").unwrap().profile_change = Some(change.clone());
        let query = |_: &str| Ok(Some("Test.New".to_string()));
        assert!(selected_entries(&mut snap.clone(), &[choice()], query).is_err());
        let mut row = choice();
        row.profile_change = Some(SnapshotRulePreview {
            change,
            can_restore: true,
        });
        selected_entries(&mut snap.clone(), &[row.clone()], query).unwrap();
        row.profile_change.as_mut().unwrap().change.profile_id = "other".into();
        assert!(selected_entries(&mut snap, &[row], query).is_err());
    }

    #[test]
    fn refuses_empty_unknown_duplicate_and_stale_selections() {
        let query = |_: &str| Ok(Some("Test.New".to_string()));
        assert!(selected_entries(&mut backup(), &[], query).is_err());
        assert!(selected_entries(&mut backup(), &[choice(), choice()], query).is_err());
        let mut row = choice();
        row.target = ".unknown".into();
        assert!(selected_entries(&mut backup(), &[row], query).is_err());
        assert!(
            selected_entries(&mut backup(), &[choice()], |_| Ok(Some("other".into()))).is_err()
        );
        let mut row = choice();
        row.prog_id = Some("Test.Different".into());
        assert!(selected_entries(&mut backup(), &[row], query).is_err());
    }
}
