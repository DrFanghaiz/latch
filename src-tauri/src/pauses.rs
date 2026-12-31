//! Pauses last only for this running session and the selected profile/rule.
use super::*;

const LENGTH: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
pub(super) struct Pause {
    profile_id: String,
    expected: String,
    until: Instant,
}

impl Pause {
    fn matches(&self, profile: &AssocProfile, target: &str) -> bool {
        self.profile_id == profile.id
            && profile
                .rules
                .get(target)
                .is_some_and(|r| r.prog_id == self.expected)
    }
}

impl AppState {
    pub(super) fn paused_targets(&self, profile: &AssocProfile) -> BTreeMap<String, u64> {
        let now = Instant::now();
        let mut pauses = self.pauses.lock().unwrap();
        pauses.retain(|target, pause| {
            pause.profile_id != profile.id || pause.matches(profile, target)
        });
        pauses
            .iter()
            .filter(|(_, pause)| pause.profile_id == profile.id && pause.until > now)
            .map(|(t, p)| (t.clone(), (p.until - now).as_secs_f64().ceil() as u64))
            .collect()
    }

    // Called under profile_writes. An old timer cannot resume a replacement rule or pause.
    pub(super) fn finish_pause(
        &self,
        profile: &AssocProfile,
        target: &str,
        until: Instant,
    ) -> bool {
        let mut pauses = self.pauses.lock().unwrap();
        if !pauses
            .get(target)
            .is_some_and(|p| p.until == until && p.matches(profile, target))
        {
            return false;
        }
        pauses.remove(target);
        true
    }
}

fn resume(app: AppHandle, state: Arc<AppState>, target: String, until: Instant) {
    if let Err(e) = run_watchdog_check(
        &app,
        &state,
        WatchdogTrigger::Resume,
        Some((&target, until)),
    ) {
        send_system_toast(&app, "无法检查暂停的格式", &e);
    }
    emit_ui_state_changed_if_open(&app);
}

// The caller holds profile_writes until the pause and any associated write are
// both visible. A registry notification can never race the undo and reverse it.
pub(super) fn update_pause(
    app: &AppHandle,
    state: &Arc<AppState>,
    profile_id: String,
    target: String,
    rule: &AssociationRule,
    paused: bool,
) -> Instant {
    let until = if paused {
        Instant::now() + LENGTH
    } else {
        Instant::now()
    };
    state.pauses.lock().unwrap().insert(
        target.clone(),
        Pause {
            profile_id,
            expected: rule.prog_id.clone(),
            until,
        },
    );
    state
        .notified_drifts
        .lock()
        .unwrap()
        .retain(|(t, _)| t != &target);
    // Keep the auto-restore rate limiter intact when pausing and resuming.
    let alert = state.pending_alert.lock().unwrap().clone();
    if let Some(a) = alert.filter(|a| !a.is_preview && a.items.iter().any(|i| i.target == target)) {
        finish_alert(app, state, &a);
    }

    if paused {
        let app = app.clone();
        let state = state.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep_until(until.into()).await;
            tauri::async_runtime::spawn_blocking(move || resume(app, state, target, until));
        });
    }
    until
}

#[tauri::command]
pub(super) async fn set_target_paused(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    profile_id: String,
    target: String,
    paused: bool,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let write = state.profile_writes.lock().unwrap();
        if state.settings.lock().unwrap().active_profile_id.as_deref() != Some(&profile_id) {
            return Err("已切换配置，请重新核对".to_string());
        }
        let (_, profile) = state.load_profile(&profile_id)?;
        let rule = profile.rules.get(&target).ok_or("该格式已移出配置")?;
        let until = update_pause(&app, &state, profile_id, target.clone(), rule, paused);
        drop(write);
        if !paused {
            resume(app, state, target, until);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pauses_are_bound_to_profile_rule_and_latest_deadline() {
        let state = AppState::default();
        let mut profile = AssocProfile::new("test", "test");
        let target = ".latch_pause";
        update_default_rule(&mut profile, target, "Example.App", "Example");
        let now = Instant::now();
        let until = now + LENGTH;
        state.pauses.lock().unwrap().insert(
            target.into(),
            Pause {
                profile_id: profile.id.clone(),
                expected: "Example.App".into(),
                until,
            },
        );
        assert!(state.paused_targets(&profile)[target] > 0);
        assert!(!state.finish_pause(&profile, target, now));
        let mut other = profile.clone();
        other.id = "other".into();
        assert!(state.paused_targets(&other).is_empty());
        assert!(!state.finish_pause(&other, target, until));
        assert!(state.finish_pause(&profile, target, until));
        assert!(state.paused_targets(&profile).is_empty());
        state.pauses.lock().unwrap().insert(
            target.into(),
            Pause {
                profile_id: profile.id.clone(),
                expected: "Example.App".into(),
                until: now,
            },
        );
        assert!(state.paused_targets(&profile).is_empty());
        profile.rules.get_mut(target).unwrap().prog_id = "Replacement.App".into();
        assert!(!state.finish_pause(&profile, target, now));
        assert!(state.paused_targets(&profile).is_empty());
    }
}
