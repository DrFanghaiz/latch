use das_core::applier::ApplyOutcome;
use das_core::profile::{AssocProfile, BatchApplyItem, DiffReport, DiffStatus};
use serde::Serialize;
use std::collections::BTreeMap;

/// Session-only. A tray or popup restore can finish before the main window exists.
#[derive(Default)]
pub(super) struct PendingRestore {
    profile_id: String,
    issues: BTreeMap<String, RestoreIssue>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Retry,
    Settings,
    Missing,
}

#[derive(Clone, Serialize)]
struct RestoreIssue {
    expected_prog_id: String,
    action: Action,
    error: Option<String>,
}

#[derive(Serialize)]
pub(super) struct ProfileView {
    #[serde(flatten)]
    report: DiffReport,
    pub(super) paused_targets: BTreeMap<String, u64>,
    pub(super) guard_actions: Vec<super::guard_actions::Notice>,
    pending: BTreeMap<String, RestoreIssue>,
}

impl PendingRestore {
    pub fn dismiss(&mut self, id: &str, expected: &BTreeMap<String, String>) {
        if self.profile_id == id {
            self.issues.retain(|target, issue| {
                !expected
                    .get(target)
                    .is_some_and(|pid| pid.eq_ignore_ascii_case(&issue.expected_prog_id))
            });
        }
    }

    pub fn record(&mut self, profile_id: &str, items: &[BatchApplyItem]) {
        if self.profile_id != profile_id {
            self.profile_id = profile_id.into();
            self.issues.clear();
        }
        for item in items {
            let (action, error) = match &item.outcome {
                Ok(
                    ApplyOutcome::AlreadyMatched { .. }
                    | ApplyOutcome::Applied {
                        verified_match: true,
                        ..
                    },
                ) => {
                    self.issues.remove(&item.target);
                    continue;
                }
                Ok(
                    ApplyOutcome::UcpdProtected { .. }
                    | ApplyOutcome::UnsupportedHashVersion { .. },
                ) => (Action::Settings, None),
                Ok(ApplyOutcome::TargetProgIdMissing { .. }) => (Action::Missing, None),
                Ok(ApplyOutcome::Applied { .. }) => (Action::Retry, None),
                Err(message) => (Action::Retry, Some(message.clone())),
            };
            self.issues.insert(
                item.target.clone(),
                RestoreIssue {
                    expected_prog_id: item.expected_prog_id.clone(),
                    action,
                    error,
                },
            );
        }
    }

    pub fn reconcile(&mut self, id: &str, diff: &DiffReport) {
        if id != self.profile_id || self.issues.is_empty() {
            return;
        }
        let mut previous = std::mem::take(&mut self.issues);
        for item in &diff.items {
            if item.status == DiffStatus::Matched {
                continue;
            }
            if let Some(mut issue) = previous.remove(&item.target) {
                if issue
                    .expected_prog_id
                    .eq_ignore_ascii_case(&item.expected_prog_id)
                {
                    if item.status == DiffStatus::TargetMissing {
                        issue.action = Action::Missing;
                        issue.error = None;
                    } else if matches!(issue.action, Action::Missing) {
                        issue.action = Action::Retry;
                    }
                    self.issues.insert(item.target.clone(), issue);
                }
            }
        }
    }

    pub fn view(&mut self, id: &str, report: DiffReport) -> ProfileView {
        self.reconcile(id, &report);
        ProfileView {
            report,
            paused_targets: BTreeMap::new(),
            guard_actions: Vec::new(),
            pending: if self.profile_id == id {
                self.issues.clone()
            } else {
                BTreeMap::new()
            },
        }
    }
}

pub(super) fn check_rules(
    profile: &AssocProfile,
    targets: Option<&[String]>,
    expected: &BTreeMap<String, String>,
) -> Result<(), String> {
    let selected = targets.ok_or("请先选择恢复范围")?;
    if selected.is_empty()
        || selected.len() != expected.len()
        || selected.iter().any(|target| {
            !matches!((expected.get(target), profile.rules.get(target)),
            (Some(pid), Some(rule)) if rule.prog_id.eq_ignore_ascii_case(pid))
        })
    {
        return Err("所选格式的配置已变化，请重新核对".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use das_core::profile::AssociationRule;

    #[test]
    fn retry_is_bound_to_the_visible_profile_rules() {
        let mut profile = AssocProfile::new("test", "test");
        let selected = vec![".test".to_owned()];
        let expected = BTreeMap::from([(".test".to_owned(), "Old.App".to_owned())]);
        assert!(check_rules(&profile, Some(&selected), &expected).is_err());
        profile.rules.insert(
            ".test".into(),
            AssociationRule {
                prog_id: "Old.App".into(),
                display_name: "Old".into(),
                executable_hint: None,
                guard_mode: Default::default(),
                notes: None,
            },
        );
        assert!(check_rules(&profile, Some(&selected), &expected).is_ok());
        profile.rules.get_mut(".test").unwrap().prog_id = "New.App".into();
        assert!(check_rules(&profile, Some(&selected), &expected).is_err());
    }

    #[test]
    fn dismissal_only_removes_matching_tasks_and_allows_new_attempts() {
        let issue = |target: &str| BatchApplyItem {
            target: target.into(),
            previous_prog_id: None,
            expected_prog_id: "App".into(),
            outcome: Err("failed".into()),
        };
        let mut pending = PendingRestore::default();
        pending.record("one", &[issue(".a"), issue(".b"), issue(".c")]);
        let expected = BTreeMap::from([(".a".into(), "app".into()), (".b".into(), "Other".into())]);
        pending.dismiss("two", &expected);
        assert_eq!(pending.issues.len(), 3);
        pending.dismiss("one", &expected);
        assert_eq!(pending.issues.keys().collect::<Vec<_>>(), [".b", ".c"]);
        pending.record("one", &[issue(".a")]);
        assert_eq!(pending.issues.len(), 3);
    }

    #[test]
    fn retries_preserve_other_issues_but_not_previous_profiles() {
        let issue = |target: &str| BatchApplyItem {
            target: target.into(),
            previous_prog_id: None,
            expected_prog_id: "app".into(),
            outcome: Err("read back failed".into()),
        };
        let mut pending = PendingRestore::default();
        pending.record("one", &[issue(".a"), issue(".b")]);
        let mut done = issue(".a");
        done.outcome = Ok(ApplyOutcome::AlreadyMatched {
            assoc: ".a".into(),
            target_prog_id: "app".into(),
        });
        pending.record("one", &[done]);
        assert_eq!(pending.issues.keys().collect::<Vec<_>>(), [".b"]);
        pending.record("two", &[issue(".c")]);
        assert_eq!(pending.issues.keys().collect::<Vec<_>>(), [".c"]);
        let report = das_core::profile::diff_profile(&AssocProfile::new("two", "empty")).unwrap();
        assert!(pending.view("two", report).pending.is_empty());
    }
}
