//! Tiered default association applier:
//! - Tier 1: Direct V0 (`UserChoice`) / V1 (`UserChoiceLatest`) hash write + `SHChangeNotify` + read-back verification.
//! - Tier 2: Graceful fallback to `ms-settings:defaultapps?...` deep link when `ERROR_ACCESS_DENIED` (UCPD) occurs.

use crate::assoc::{is_prog_id_valid, query_current_default};
use crate::deeplink::{resolve_settings_deeplink, DeepLinkResult};
use crate::env::SystemEnv;
use crate::hash_v0::{build_canonical_v0, compute_hash_v0, format_timestamp_v0};
use crate::hash_v1::{
    build_canonical_v1, compute_hash_v1, format_timestamp_v1, mod_class_from_machine_id,
    WorkingSeeds,
};
use crate::reg::{delete_tree, key_exists, to_wide_null, RegError, RegKey};
use crate::verify::assoc_base_key;
use serde::{Deserialize, Serialize};
use windows::core::PCWSTR;
use windows::Win32::System::Registry::{RegSetValueExW, HKEY_CURRENT_USER, REG_DWORD};
use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ApplyOutcome {
    Applied {
        assoc: String,
        target_prog_id: String,
        verified_prog_id: Option<String>,
        verified_match: bool,
        mechanism: String,
        computed_hash: String,
    },
    AlreadyMatched {
        assoc: String,
        target_prog_id: String,
    },
    TargetProgIdMissing {
        assoc: String,
        target_prog_id: String,
    },
    UcpdProtected {
        assoc: String,
        target_prog_id: String,
        deeplink: DeepLinkResult,
        reason: String,
    },
    UnsupportedHashVersion {
        assoc: String,
        target_prog_id: String,
        hash_version: u32,
        deeplink: DeepLinkResult,
    },
}

pub fn notify_shell_assoc_changed() {
    unsafe {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
    }
}

fn write_association_toast(prog_id: &str, assoc: &str) {
    let Ok(key) = RegKey::create_write(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\ApplicationAssociationToasts",
    ) else {
        return;
    };
    let value_name = format!("{prog_id}_{assoc}");
    let wide = to_wide_null(&value_name);
    let zero = 0u32.to_le_bytes();
    unsafe {
        let _ = RegSetValueExW(
            key.raw(),
            PCWSTR(wide.as_ptr()),
            0,
            REG_DWORD,
            Some(&zero),
        );
    }
}

fn apply_v0(env: &SystemEnv, assoc: &str, prog_id: &str) -> Result<String, RegError> {
    let base = assoc_base_key(assoc);
    let choice_key = format!(r"{base}\UserChoice");

    // Delete existing UserChoice first (Windows sets a Deny SetValue ACL on UserChoice itself).
    delete_tree(HKEY_CURRENT_USER, &choice_key)?;
    let key = RegKey::create_write(HKEY_CURRENT_USER, &choice_key)?;
    key.set_string("ProgId", prog_id)?;
    let ft = key.last_write_time()?;
    let ts = format_timestamp_v0(ft).map_err(|_| RegError::Win32(13))?;
    let canon = build_canonical_v0(assoc, &env.user_sid, prog_id, &ts);
    let hash = compute_hash_v0(&canon).map_err(|_| RegError::Win32(13))?;
    key.set_string("Hash", &hash)?;
    Ok(hash)
}

fn apply_v1(env: &SystemEnv, assoc: &str, prog_id: &str) -> Result<String, RegError> {
    let machine_id_trimmed = env
        .machine_id_trimmed
        .as_deref()
        .ok_or(RegError::NotFound)?;
    let mod_class = mod_class_from_machine_id(machine_id_trimmed).map_err(|_| RegError::Win32(13))?;
    let base = assoc_base_key(assoc);
    let choice_key = format!(r"{base}\UserChoiceLatest");
    let progid_subkey = format!(r"{choice_key}\ProgId");

    // Avoid deleting an existing UserChoiceLatest key before knowing whether SetValue is permitted,
    // so UCPD.sys cannot leave a previously valid association wiped out.
    let existed_before = key_exists(HKEY_CURRENT_USER, &choice_key);

    let write_in_place = || -> Result<String, RegError> {
        let parent = RegKey::create_write(HKEY_CURRENT_USER, &choice_key)?;
        let child = RegKey::create_write(HKEY_CURRENT_USER, &progid_subkey)?;
        child.set_string("ProgId", prog_id)?;

        // Read the exact LastWriteTime of `UserChoiceLatest\ProgId` before writing `Hash` to parent.
        let ft = child.last_write_time()?;
        let ts = format_timestamp_v1(ft).map_err(|_| RegError::Win32(13))?;
        let canon = build_canonical_v1(
            assoc,
            &env.user_sid,
            prog_id,
            machine_id_trimmed,
            &ts,
            mod_class,
        );
        let hash =
            compute_hash_v1(&canon, &WorkingSeeds::default()).map_err(|_| RegError::Win32(13))?;
        parent.set_string("Hash", &hash)?;
        Ok(hash)
    };

    match write_in_place() {
        Ok(hash) => Ok(hash),
        Err(err) => {
            // If we freshly created empty UserChoiceLatest / ProgId keys and UCPD blocked SetValue,
            // clean up those empty orphan keys immediately.
            if !existed_before {
                let _ = delete_tree(HKEY_CURRENT_USER, &choice_key);
            }
            Err(err)
        }
    }
}

/// Clears explicit user association (`UserChoiceLatest` and `UserChoice`) so the target returns
/// to its unset state (used when rolling back a snapshot whose previous default was `None`).
pub fn clear_association(
    env: &SystemEnv,
    assoc: &str,
    notify_now: bool,
) -> Result<ApplyOutcome, String> {
    let base = assoc_base_key(assoc);
    let choice_latest = format!(r"{base}\UserChoiceLatest");
    let choice_legacy = format!(r"{base}\UserChoice");

    let had_latest = key_exists(HKEY_CURRENT_USER, &choice_latest);
    let had_legacy = key_exists(HKEY_CURRENT_USER, &choice_legacy);
    if !had_latest && !had_legacy {
        return Ok(ApplyOutcome::AlreadyMatched {
            assoc: assoc.to_string(),
            target_prog_id: String::new(),
        });
    }

    let primary_res = if env.uses_user_choice_latest() {
        if had_latest {
            delete_tree(HKEY_CURRENT_USER, &choice_latest)
        } else {
            Ok(())
        }
    } else if had_legacy {
        delete_tree(HKEY_CURRENT_USER, &choice_legacy)
    } else {
        Ok(())
    };

    match primary_res {
        Ok(()) => {
            if env.uses_user_choice_latest() && had_legacy {
                let _ = delete_tree(HKEY_CURRENT_USER, &choice_legacy);
            }
            if notify_now {
                notify_shell_assoc_changed();
            }
            let verified_prog_id = query_current_default(assoc)?;
            let verified_match = verified_prog_id.is_none();
            Ok(ApplyOutcome::Applied {
                assoc: assoc.to_string(),
                target_prog_id: String::new(),
                verified_prog_id,
                verified_match,
                mechanism: "Clear UserChoice".to_string(),
                computed_hash: String::new(),
            })
        }
        Err(err) if err.is_access_denied() => Ok(ApplyOutcome::UcpdProtected {
            assoc: assoc.to_string(),
            target_prog_id: String::new(),
            deeplink: resolve_settings_deeplink("", Some(assoc)),
            reason: format!("Registry clear blocked ({err}), likely protected by UCPD.sys"),
        }),
        Err(err) => Err(format!("Failed clearing user choice for {assoc}: {err}")),
    }
}

/// Applies a single association immediately and triggers `SHChangeNotify`.
pub fn apply_association(
    env: &SystemEnv,
    assoc: &str,
    prog_id: &str,
) -> Result<ApplyOutcome, String> {
    apply_association_with_options(env, assoc, prog_id, true, false)
}

/// Core apply routine supporting batch mode (`notify_now = false`) and ProgId pre-validation.
pub fn apply_association_with_options(
    env: &SystemEnv,
    assoc: &str,
    prog_id: &str,
    notify_now: bool,
    validate_prog_id: bool,
) -> Result<ApplyOutcome, String> {
    if let Some(ver) = env.hash_version {
        if ver > 1 {
            return Ok(ApplyOutcome::UnsupportedHashVersion {
                assoc: assoc.to_string(),
                target_prog_id: prog_id.to_string(),
                hash_version: ver,
                deeplink: resolve_settings_deeplink(prog_id, Some(assoc)),
            });
        }
    }

    if validate_prog_id && !is_prog_id_valid(prog_id) {
        return Ok(ApplyOutcome::TargetProgIdMissing {
            assoc: assoc.to_string(),
            target_prog_id: prog_id.to_string(),
        });
    }

    let (mechanism, write_res) = if env.uses_user_choice_latest() {
        ("UserChoiceLatest (V1)", apply_v1(env, assoc, prog_id))
    } else {
        ("UserChoice (V0)", apply_v0(env, assoc, prog_id))
    };

    match write_res {
        Ok(computed_hash) => {
            write_association_toast(prog_id, assoc);
            if notify_now {
                notify_shell_assoc_changed();
            }
            let verified_prog_id = query_current_default(assoc)?;
            let verified_match = verified_prog_id
                .as_deref()
                .map(|v| v.eq_ignore_ascii_case(prog_id))
                .unwrap_or(false);

            Ok(ApplyOutcome::Applied {
                assoc: assoc.to_string(),
                target_prog_id: prog_id.to_string(),
                verified_prog_id,
                verified_match,
                mechanism: mechanism.to_string(),
                computed_hash,
            })
        }
        Err(err) if err.is_access_denied() => Ok(ApplyOutcome::UcpdProtected {
            assoc: assoc.to_string(),
            target_prog_id: prog_id.to_string(),
            deeplink: resolve_settings_deeplink(prog_id, Some(assoc)),
            reason: format!("Registry write blocked ({err}), likely protected by UCPD.sys"),
        }),
        Err(err) => Err(format!("Failed writing {mechanism} for {assoc}: {err}")),
    }
}
