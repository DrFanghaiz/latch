//! The history contains durable snapshots. Only the most recent, still applicable
//! action for each format is offered in the running session, including tray mode.
use super::*;
use das_core::profile::{BatchApplyItem, DiffItem, DiffReport};

#[derive(Default)]
pub(super) struct AttemptWindow {
    attempts: Vec<Instant>,
    warned: bool,
}

impl AttemptWindow {
    // Err(true) is the first suppressed attempt. Further notifications from the
    // same burst (including the notifications caused by our own writes) stay quiet.
    fn admit(&mut self, now: Instant) -> Result<(), bool> {
        self.attempts
            .retain(|t| now.duration_since(*t).as_secs() < AUTO_RESTORE_WINDOW_SECS);
        if self.attempts.len() >= AUTO_RESTORE_MAX_HITS {
            return Err(!std::mem::replace(&mut self.warned, true));
        }
        self.warned = false;
        self.attempts.push(now);
        Ok(())
    }
}

pub(super) enum Decision {
    Limited { first: bool },
    Attempted(BatchApplyItem),
}

fn plan(
    state: &AppState,
    items: &[DiffItem],
    paused: &BTreeMap<String, u64>,
    resume: Option<(&str, Instant)>,
) -> (Vec<String>, HashMap<String, Decision>) {
    let mut decisions = HashMap::new();
    let mut targets = Vec::new();
    let mut limits = state.auto_restore_hits.lock().unwrap();
    let now = Instant::now();
    for item in items {
        if item.guard_mode != GuardMode::AutoRestore
            || !matches!(item.status, DiffStatus::Drifted | DiffStatus::Unset)
            || paused.contains_key(&item.target)
            || resume.is_some_and(|(target, _)| target != item.target)
        {
            continue;
        }
        let window = limits.entry(item.target.clone()).or_default();
        match window.admit(now) {
            Ok(()) => targets.push(item.target.clone()),
            Err(first) => {
                decisions.insert(item.target.clone(), Decision::Limited { first });
            }
        }
    }
    (targets, decisions)
}

pub(super) fn apply_automatic(
    state: &AppState,
    profile: &AssocProfile,
    report: &DiffReport,
    paused: &BTreeMap<String, u64>,
    resume: Option<(&str, Instant)>,
) -> Result<HashMap<String, Decision>, String> {
    let (targets, mut decisions) = plan(state, &report.items, paused, resume);
    // Only a fresh watchdog pass may invalidate an action. The UI scan can
    // have started before the watchdog acquired the profile lock.
    let mut notices = state.guard_actions.lock().unwrap();
    if !notices.is_empty() {
        notices.retain(|_, notice| notice.current_rule(profile));
        for item in &report.items {
            if notices
                .get(&item.target)
                .is_some_and(|n| !n.applies_to(item.status))
            {
                notices.remove(&item.target);
            }
        }
    }
    drop(notices);
    if !targets.is_empty() {
        // Share the manual restore's recheck, pre-write backup, verification,
        // pruning of untouched entries and single shell notification.
        let batch = apply_profile(
            &probe_system_env()?,
            profile,
            &ApplyOptions {
                only_drifted: true,
                dry_run: false,
                target_filter: Some(targets),
                snapshot_dir: Some(state.snapshots_dir()),
            },
        )?;
        if batch.snapshot_path.is_some() {
            history::auto_prune_if_configured(state);
        }
        for item in batch.items {
            decisions.insert(item.target.clone(), Decision::Attempted(item));
        }
    }
    Ok(decisions)
}

#[derive(Clone, Serialize)]
pub(super) struct Notice {
    id: String,
    profile_id: String,
    target: String,
    limited: bool,
    previous_app: Option<String>,
    previous_prog_id: Option<String>,
    previous_missing: bool,
    #[serde(skip)]
    rule: AssociationRule,
}

impl Notice {
    fn current_rule(&self, profile: &AssocProfile) -> bool {
        self.profile_id == profile.id && profile.rules.get(&self.target) == Some(&self.rule)
    }

    fn applies_to(&self, status: DiffStatus) -> bool {
        if self.limited {
            matches!(status, DiffStatus::Drifted | DiffStatus::Unset)
        } else {
            status == DiffStatus::Matched
        }
    }
}

pub(super) fn remember(
    state: &AppState,
    profile: &AssocProfile,
    item: &DiffItem,
    event: &AuditEvent,
) {
    let notice = Notice {
        id: event.id.clone(),
        profile_id: profile.id.clone(),
        target: item.target.clone(),
        limited: event.kind == "drifted",
        previous_app: event.actual_app.clone(),
        previous_prog_id: item.actual_prog_id.clone(),
        previous_missing: item.actual_executable_missing,
        rule: profile.rules[&item.target].clone(),
    };
    state
        .guard_actions
        .lock()
        .unwrap()
        .insert(item.target.clone(), notice);
}

pub(super) fn visible(
    state: &AppState,
    profile: &AssocProfile,
    report: &DiffReport,
) -> Vec<Notice> {
    let notices = state.guard_actions.lock().unwrap();
    if notices.is_empty() {
        return Vec::new();
    }
    report
        .items
        .iter()
        .filter_map(|item| {
            let notice = notices.get(&item.target)?;
            (notice.applies_to(item.status) && notice.current_rule(profile)).then(|| notice.clone())
        })
        .collect()
}

// Called with the profile write lock held. Treat the UI's target and destination
// as a claim about an existing action, never as the source of the previous app.
pub(super) fn validate_undo(
    state: &AppState,
    profile: &AssocProfile,
    id: &str,
    target: &str,
    prog_id: &str,
    current: Option<&str>,
) -> Result<(), String> {
    let notices = state.guard_actions.lock().unwrap();
    if !notices.get(target).is_some_and(|n| {
        n.id == id
            && n.current_rule(profile)
            && !n.limited
            && !n.previous_missing
            && n.previous_prog_id.as_deref() == Some(prog_id)
            && current.is_some_and(|p| p.eq_ignore_ascii_case(&n.rule.prog_id))
    }) {
        return Err(format!("{target} 的打开方式或保护规则已变化，请重新核对"));
    }
    Ok(())
}

#[tauri::command]
pub(super) fn dismiss_guard_actions(state: tauri::State<'_, Arc<AppState>>, ids: HashSet<String>) {
    state
        .guard_actions
        .lock()
        .unwrap()
        .retain(|_, n| !ids.contains(&n.id));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_plan_obeys_guard_mode_pause_and_single_format_resume() {
        use das_core::deeplink::{DeepLinkKind, DeepLinkResult};
        let state = AppState::default();
        let item = |target: &str, status, guard_mode| DiffItem {
            target: target.into(),
            category: AssocCategory::Other,
            likely_ucpd_protected: false,
            status,
            expected_prog_id: "Saved.App".into(),
            expected_display_name: "Saved".into(),
            actual_prog_id: Some("Previous.App".into()),
            actual_display_name: Some("Previous".into()),
            actual_executable_missing: false,
            guard_mode,
            deeplink: DeepLinkResult {
                kind: DeepLinkKind::GenericSettings,
                uri: "ms-settings:defaultapps".into(),
            },
            fallback_suggestions: Vec::new(),
        };
        let items = [
            item(".changed", DiffStatus::Drifted, GuardMode::AutoRestore),
            item(".unset", DiffStatus::Unset, GuardMode::AutoRestore),
            item(".paused", DiffStatus::Drifted, GuardMode::AutoRestore),
            item(".same", DiffStatus::Matched, GuardMode::AutoRestore),
            item(
                ".missing",
                DiffStatus::TargetMissing,
                GuardMode::AutoRestore,
            ),
            item(".notify", DiffStatus::Drifted, GuardMode::Notify),
            item(".record", DiffStatus::Drifted, GuardMode::RecordOnly),
        ];
        let pauses = BTreeMap::from([(".paused".into(), 45)]);
        let (all, _) = plan(&state, &items, &pauses, None);
        assert_eq!(all, [".changed", ".unset"]);
        let (one, _) = plan(&state, &items, &pauses, Some((".unset", Instant::now())));
        assert_eq!(one, [".unset"]);
        assert_eq!(state.auto_restore_hits.lock().unwrap().len(), 2);
    }

    #[test]
    fn repeated_attempts_warn_only_once_per_window() {
        let now = Instant::now();
        let mut window = AttemptWindow::default();
        for _ in 0..AUTO_RESTORE_MAX_HITS {
            assert_eq!(window.admit(now), Ok(()));
        }
        assert_eq!(window.admit(now), Err(true));
        assert_eq!(window.admit(now + Duration::from_secs(10)), Err(false));
        let next = now + Duration::from_secs(AUTO_RESTORE_WINDOW_SECS);
        for _ in 0..AUTO_RESTORE_MAX_HITS {
            assert_eq!(window.admit(next), Ok(()));
        }
        assert_eq!(window.admit(next), Err(true));
    }

    #[test]
    fn guard_undo_requires_the_recorded_app_current_rule_and_unchanged_default() {
        let state = AppState::default();
        let mut profile = AssocProfile::new("test", "Test");
        let target = ".latch_guard";
        let rule = AssociationRule {
            prog_id: "Saved.App".into(),
            display_name: "Saved".into(),
            guard_mode: GuardMode::AutoRestore,
            executable_hint: None,
            notes: None,
        };
        profile.rules.insert(target.into(), rule.clone());
        let notice = Notice {
            id: "latest".into(),
            profile_id: profile.id.clone(),
            target: target.into(),
            limited: false,
            previous_app: Some("Previous".into()),
            previous_prog_id: Some("Previous.App".into()),
            previous_missing: false,
            rule,
        };
        state
            .guard_actions
            .lock()
            .unwrap()
            .insert(target.into(), notice);
        let validate = |profile: &AssocProfile, id: &str, dest: &str, current: Option<&str>| {
            validate_undo(&state, profile, id, target, dest, current)
        };
        let saved = Some("saved.app");
        assert!(validate(&profile, "latest", "Previous.App", saved).is_ok());
        assert!(validate(&profile, "stale", "Previous.App", saved).is_err());
        assert!(validate(&profile, "latest", "Other.App", saved).is_err());
        assert!(validate(&profile, "latest", "Previous.App", Some("Other.App")).is_err());
        assert!(validate(&profile, "latest", "Previous.App", None).is_err());
        let mut switched = profile.clone();
        switched.id = "other".into();
        assert!(validate(&switched, "latest", "Previous.App", saved).is_err());
        profile.rules.get_mut(target).unwrap().guard_mode = GuardMode::Notify;
        assert!(validate(&profile, "latest", "Previous.App", saved).is_err());
    }
}
