use super::{AppSettings, AuditEvent, AuditEventMeta, MAX_AUDIT_ENTRIES};
use das_core::profile::{utc_now_compact, utc_now_iso, write_json_atomic, AssocProfile};
use serde::de::DeserializeOwned;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub(super) fn read_optional<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let data = match fs::read(path) {
        Ok(data) => data,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法读取 {}：{e}", path.display())),
    };
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(|e| format!("{} 格式有误：{e}", path.display()))
}

// Appending, clearing, and quarantining audit.json must serialize the entire read-modify-write.
static AUDIT_WRITES: Mutex<()> = Mutex::new(());

pub(super) fn lock_audit_writes() -> std::sync::MutexGuard<'static, ()> {
    AUDIT_WRITES.lock().unwrap_or_else(|e| e.into_inner())
}

impl AuditEvent {
    pub(super) fn new(
        kind: &str,
        target: &str,
        detail: impl Into<String>,
        meta: AuditEventMeta,
    ) -> Self {
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        Self {
            id: format!(
                "ev-{}-{}",
                utc_now_compact(),
                SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ),
            timestamp: utc_now_iso(),
            kind: kind.to_string(),
            target: target.to_string(),
            detail: detail.into(),
            profile_id: meta.profile_id,
            expected_prog_id: meta.expected_prog_id,
            expected_app: meta.expected_app,
            actual_app: meta.actual_app,
            actual_prog_id: meta.actual_prog_id,
            actual_executable: meta.actual_executable,
            source_clue: meta.source_clue,
            observation: meta.observation,
        }
    }
}

pub(super) fn read_audit(path: &Path) -> Result<Vec<AuditEvent>, String> {
    Ok(read_optional(path)?.unwrap_or_default())
}

pub(super) fn append_audit(path: &Path, mut events: Vec<AuditEvent>) -> Result<(), String> {
    let _write = AUDIT_WRITES.lock().unwrap();
    events.reverse();
    events.extend(read_audit(path)?);
    events.truncate(MAX_AUDIT_ENTRIES);
    write_json_atomic(path, &events)
}

pub(super) fn clear_audit(path: &Path) -> Result<(), String> {
    let _write = AUDIT_WRITES.lock().unwrap();
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("无法清空历史记录：{e}")),
    }
}

/// Prepare the destination completely before publishing it as the active data directory.
pub(super) fn prepare_data_dir(
    from: &Path,
    to: &Path,
    current: &AppSettings,
    migrate: bool,
) -> Result<AppSettings, String> {
    let settings_path = to.join("settings.json");
    let existing = read_optional::<AppSettings>(&settings_path)?;
    let dest = to.join("profiles");
    fs::create_dir_all(&dest).map_err(|e| format!("无法创建配置目录：{e}"))?;
    let source = from.join("profiles");
    if migrate && from != to && source.try_exists().map_err(|e| e.to_string())? {
        for entry in fs::read_dir(&source).map_err(|e| format!("无法读取原配置目录：{e}"))?
        {
            let entry = entry.map_err(|e| format!("读取配置文件失败：{e}"))?;
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let target = dest.join(entry.file_name());
            if target.try_exists().map_err(|e| e.to_string())? {
                continue;
            }
            let mut input =
                fs::File::open(&path).map_err(|e| format!("无法读取 {}：{e}", path.display()))?;
            let mut output = fs::File::create_new(&target)
                .map_err(|e| format!("无法创建 {}：{e}", target.display()))?;
            if let Err(e) = std::io::copy(&mut input, &mut output).and_then(|_| output.sync_all()) {
                drop(output);
                fs::remove_file(&target)
                    .map_err(|cleanup| format!("复制失败：{e}，清理未完成的文件失败：{cleanup}"))?;
                return Err(format!("复制 {} 失败：{e}", path.display()));
            }
        }
    }
    let inherit = migrate && existing.is_none();
    let mut next = existing.unwrap_or_else(|| {
        if migrate {
            current.clone()
        } else {
            AppSettings::default()
        }
    });
    if let Some(id) = &next.active_profile_id {
        let name = format!("{}.json", super::sanitize_id(id));
        let path = dest.join(&name);
        let profile = AssocProfile::load_from_file(&path)?;
        if &profile.id != id {
            return Err("目标目录里的配置编号与已启用的配置不符".into());
        }
        if inherit
            && fs::read(source.join(name)).map_err(|e| e.to_string())?
                != fs::read(&path).map_err(|e| e.to_string())?
        {
            return Err("新目录里已有同编号但内容不同的配置，未切换目录".into());
        }
    }
    next.autostart_enabled = current.autostart_enabled;
    if inherit {
        write_json_atomic(&settings_path, &next)?;
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{load_all_profiles, profile_for_sync, AppState};
    use std::collections::HashSet;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "latch-test-{name}-{}-{}",
            std::process::id(),
            utc_now_compact()
        ));
        fs::create_dir(&dir).unwrap();
        dir
    }

    fn event(target: &str) -> AuditEvent {
        AuditEvent::new("drifted", target, "test", AuditEventMeta::default())
    }

    #[test]
    fn unreadable_profiles_do_not_mask_an_empty_or_partially_valid_folder() {
        let dir = temp_dir("list");
        let path = dir.join("broken.json");
        assert!(load_all_profiles(&dir).unwrap().is_empty());
        fs::write(&path, b"{").unwrap();
        assert!(load_all_profiles(&dir).is_err());
        AssocProfile::new("work", "Work")
            .save_to_file(&dir.join("work.json"))
            .unwrap();
        let valid = load_all_profiles(&dir).unwrap();
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].id, "work");
        assert_eq!(fs::read(&path).unwrap(), b"{");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn active_profile_checks_identity_and_keeps_unsaved_settings_out_of_memory() {
        let dir = temp_dir("switch");
        let state = AppState {
            data_dir: dir.clone().into(),
            ..Default::default()
        };
        let path = state.profile_path("work").unwrap();
        AssocProfile::new("work", "Work")
            .save_to_file(&path)
            .unwrap();
        state.activate_profile(Some("work".into())).unwrap();
        assert!(profile_for_sync(&state, true, Some("work"))
            .unwrap()
            .is_some());
        assert!(profile_for_sync(&state, true, Some("other")).is_err());
        assert!(profile_for_sync(&state, false, None).unwrap().is_none());
        assert!(state.activate_profile(Some("absent".into())).is_err());
        AssocProfile::new("other", "Other")
            .save_to_file(&path)
            .unwrap();
        assert!(profile_for_sync(&state, true, Some("work")).is_err());
        assert!(state.delete_profile_file("work").is_err());
        assert!(path.exists());
        let settings = dir.join("settings.json");
        fs::write(&settings, b"{").unwrap();
        assert!(state.activate_profile(None).is_err());
        assert_eq!(fs::read(settings).unwrap(), b"{");
        assert_eq!(
            state.settings.lock().unwrap().active_profile_id.as_deref(),
            Some("work")
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn locked_profile_stays_active_when_deletion_fails() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("delete");
        let state = AppState {
            data_dir: dir.clone().into(),
            ..Default::default()
        };
        let path = state.profile_path("work").unwrap();
        AssocProfile::new("work", "Work")
            .save_to_file(&path)
            .unwrap();
        state.activate_profile(Some("work".into())).unwrap();
        let settings = dir.join("settings.json");
        let saved = fs::read(&settings).unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        assert!(state.delete_profile_file("work").is_err());
        assert_eq!(
            state.settings.lock().unwrap().active_profile_id.as_deref(),
            Some("work")
        );
        assert_eq!(fs::read(&settings).unwrap(), saved);
        drop(lock);
        state.delete_profile_file("work").unwrap();
        assert!(!path.exists());
        assert!(read_optional::<AppSettings>(&settings)
            .unwrap()
            .unwrap()
            .active_profile_id
            .is_none());
        assert!(state.settings.lock().unwrap().active_profile_id.is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn simultaneous_audit_writes_preserve_entries_and_limit() {
        let dir = temp_dir("log");
        let path = dir.join("audit.json");
        std::thread::scope(|scope| {
            for n in 0..8 {
                let path = &path;
                scope.spawn(move || append_audit(path, vec![event(&format!(".test{n}"))]).unwrap());
            }
        });
        let entries = read_audit(&path).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|e| &e.target)
                .collect::<HashSet<_>>()
                .len(),
            8
        );
        assert_eq!(
            entries.iter().map(|e| &e.id).collect::<HashSet<_>>().len(),
            8
        );
        append_audit(
            &path,
            (0..MAX_AUDIT_ENTRIES)
                .map(|n| event(&n.to_string()))
                .collect(),
        )
        .unwrap();
        let entries = read_audit(&path).unwrap();
        assert_eq!(entries.len(), MAX_AUDIT_ENTRIES);
        assert_eq!(
            entries.first().unwrap().target,
            (MAX_AUDIT_ENTRIES - 1).to_string()
        );
        assert_eq!(entries.last().unwrap().target, "0");
        clear_audit(&path).unwrap();
        assert!(read_audit(&path).unwrap().is_empty());
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn malformed_audit_is_never_overwritten() {
        let dir = temp_dir("brokenlog");
        let path = dir.join("audit.json");
        fs::write(&path, b"[{").unwrap();
        assert!(append_audit(&path, vec![event(".test")]).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"[{");
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn migration_preserves_selection_and_refuses_bad_destinations() {
        let dir = temp_dir("migration");
        let from = dir.join("source");
        let to = dir.join("dest");
        let settings = AppSettings {
            active_profile_id: Some("work".into()),
            watchdog_enabled: false,
            ..Default::default()
        };
        let source_profile = from.join("profiles/work.json");
        AssocProfile::new("work", "Work")
            .save_to_file(&source_profile)
            .unwrap();
        let copied = prepare_data_dir(&from, &to, &settings, true).unwrap();
        assert_eq!(copied.active_profile_id, settings.active_profile_id);
        assert!(!copied.watchdog_enabled);
        assert_eq!(
            fs::read(to.join("profiles/work.json")).unwrap(),
            fs::read(&source_profile).unwrap()
        );
        let target_settings = to.join("settings.json");
        write_json_atomic(&target_settings, &AppSettings::default()).unwrap();
        assert!(prepare_data_dir(&from, &to, &settings, true)
            .unwrap()
            .active_profile_id
            .is_none());
        fs::write(&target_settings, b"bad").unwrap();
        assert!(prepare_data_dir(&from, &to, &settings, true).is_err());
        assert_eq!(fs::read(&target_settings).unwrap(), b"bad");
        fs::remove_file(&target_settings).unwrap();
        AssocProfile::new("work", "Other")
            .save_to_file(&to.join("profiles/work.json"))
            .unwrap();
        assert!(prepare_data_dir(&from, &to, &settings, true).is_err());
        assert!(!target_settings.exists());
        let blocked = dir.join("blocked");
        fs::write(&blocked, b"blocked").unwrap();
        assert!(prepare_data_dir(&from, &blocked, &settings, true).is_err());
        assert_eq!(
            AssocProfile::load_from_file(&source_profile).unwrap().name,
            "Work"
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
