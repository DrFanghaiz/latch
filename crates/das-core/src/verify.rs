//! Read-only live verification of existing V0 (`UserChoice`) and V1 (`UserChoiceLatest`) hashes.

use crate::assoc::is_protocol;
use crate::env::SystemEnv;
use crate::hash_v0::{build_canonical_v0, compute_hash_v0, format_timestamp_v0};
use crate::hash_v1::{
    build_canonical_v1, compute_hash_v1, format_timestamp_v1, mod_class_from_machine_id,
    WorkingSeeds,
};
use crate::reg::{query_last_write_time, query_string};
use windows::Win32::System::Registry::HKEY_CURRENT_USER;

#[derive(Debug, Clone)]
pub struct HashVerifyReport {
    pub assoc: String,
    pub kind: &'static str,
    pub prog_id: String,
    pub timestamp_hex: String,
    pub mod_class: Option<u8>,
    pub registry_hash: String,
    pub computed_hash: String,
    pub matched: bool,
    pub matched_alt_mod_class: Option<u8>,
}

pub fn assoc_base_key(assoc: &str) -> String {
    if is_protocol(assoc) {
        format!(r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\{assoc}")
    } else {
        format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{assoc}")
    }
}

pub fn verify_v0_live(env: &SystemEnv, assoc: &str) -> Result<Option<HashVerifyReport>, String> {
    let base = assoc_base_key(assoc);
    let key = format!(r"{base}\UserChoice");
    let Ok(registry_hash) = query_string(HKEY_CURRENT_USER, &key, "Hash") else {
        return Ok(None);
    };
    let Ok(prog_id) = query_string(HKEY_CURRENT_USER, &key, "ProgId") else {
        return Ok(None);
    };
    let ft = query_last_write_time(HKEY_CURRENT_USER, &key)
        .map_err(|e| format!("Query LastWriteTime failed for {key}: {e}"))?;
    let timestamp_hex = format_timestamp_v0(ft)?;
    let canonical = build_canonical_v0(assoc, &env.user_sid, &prog_id, &timestamp_hex);
    let computed_hash = compute_hash_v0(&canonical)?;
    let matched = registry_hash.eq_ignore_ascii_case(&computed_hash);

    Ok(Some(HashVerifyReport {
        assoc: assoc.to_string(),
        kind: "UserChoice (V0)",
        prog_id,
        timestamp_hex,
        mod_class: None,
        registry_hash,
        computed_hash,
        matched,
        matched_alt_mod_class: None,
    }))
}

pub fn verify_v1_live(env: &SystemEnv, assoc: &str) -> Result<Option<HashVerifyReport>, String> {
    let base = assoc_base_key(assoc);
    let choice_key = format!(r"{base}\UserChoiceLatest");
    let Ok(registry_hash) = query_string(HKEY_CURRENT_USER, &choice_key, "Hash") else {
        return Ok(None);
    };
    let progid_key = format!(r"{choice_key}\ProgId");
    let prog_id = query_string(HKEY_CURRENT_USER, &progid_key, "ProgId")
        .or_else(|_| query_string(HKEY_CURRENT_USER, &choice_key, "ProgId"))
        .map_err(|e| format!("Failed reading ProgId for {choice_key}: {e}"))?;

    let ft = query_last_write_time(HKEY_CURRENT_USER, &progid_key)
        .or_else(|_| query_last_write_time(HKEY_CURRENT_USER, &choice_key))
        .map_err(|e| format!("Failed reading LastWriteTime for {progid_key}: {e}"))?;

    let machine_id_trimmed = env
        .machine_id_trimmed
        .as_deref()
        .ok_or_else(|| "MachineId missing in HKLM\\SOFTWARE\\Microsoft\\SQMClient".to_string())?;
    let timestamp_hex = format_timestamp_v1(ft)?;
    let mod_class = mod_class_from_machine_id(machine_id_trimmed)?;
    let seeds = WorkingSeeds::default();

    let canonical = build_canonical_v1(
        assoc,
        &env.user_sid,
        &prog_id,
        machine_id_trimmed,
        &timestamp_hex,
        mod_class,
    );
    let computed_hash = compute_hash_v1(&canonical, &seeds)?;
    let matched = registry_hash.eq_ignore_ascii_case(&computed_hash);

    // Diagnostic fallback: if primary mod_class didn't match, check the other two classes.
    let mut matched_alt_mod_class = None;
    if !matched {
        for alt in 0u8..3u8 {
            if alt == mod_class {
                continue;
            }
            let alt_canon = build_canonical_v1(
                assoc,
                &env.user_sid,
                &prog_id,
                machine_id_trimmed,
                &timestamp_hex,
                alt,
            );
            if let Ok(h) = compute_hash_v1(&alt_canon, &seeds) {
                if registry_hash.eq_ignore_ascii_case(&h) {
                    matched_alt_mod_class = Some(alt);
                    break;
                }
            }
        }
    }

    Ok(Some(HashVerifyReport {
        assoc: assoc.to_string(),
        kind: "UserChoiceLatest (V1)",
        prog_id,
        timestamp_hex,
        mod_class: Some(mod_class),
        registry_hash,
        computed_hash,
        matched,
        matched_alt_mod_class,
    }))
}
