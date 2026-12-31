//! Latch CLI (`das-cli`)
//! Exposes Phase 1 core capabilities: scan, candidates, profile capture/diff/apply,
//! snapshot list/rollback, DISM XML export, portable custom app registration, and self-test.

use das_core::applier::{apply_association, notify_shell_assoc_changed, ApplyOutcome};
use das_core::assoc::{list_prog_id_candidates, query_current_default, RegisteredAppIndex};
use das_core::catalog::{
    build_summary, discover_user_configured_targets, scan_curated, scan_targets, AssocCategory,
};
use das_core::custom_app::{
    list_custom_apps, register_custom_app, unregister_custom_app, CustomAppRequest,
    CUSTOM_PROG_ID_PREFIX,
};
use das_core::env::probe_system_env;
use das_core::icon::extract_icon_data_url;
use das_core::profile::{
    apply_profile, default_data_dir, diff_profile, export_dism_xml, list_snapshots,
    rollback_snapshot, ApplyOptions, AssocProfile, DiffStatus, GuardMode,
};
use das_core::reg::{delete_tree, HKEY_CURRENT_USER};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

fn print_usage() {
    println!(
        r#"das-cli — Latch Core CLI

Usage:
  das-cli scan [--category <name>] [--all-user] [--json]
  das-cli candidates <ext|protocol> [--json]
  das-cli profile capture <out.json> [--name <name>] [--category <cat> | --all-user | <targets...>]
  das-cli profile diff <profile.json> [--json]
  das-cli profile apply <profile.json> [--dry-run] [--all] [--snapshot-dir <dir>] [--json]
  das-cli snapshot list [--dir <dir>]
  das-cli snapshot rollback <snapshot.json>
  das-cli export-xml <profile.json> <out.xml>
  das-cli custom list
  das-cli custom register <exe_path> <display_name> <ext...>
  das-cli custom unregister <Latch.Custom.*> [ext...]
  das-cli self-test

Categories: documents, images, video, audio, archives, code, web"#
    );
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

// Validate the complete command before reading a profile or changing anything. In particular,
// an unrecognized spelling of --dry-run must never silently turn a preview into a real apply.
struct WriteArgs<'a> {
    positional: Vec<&'a str>,
    options: HashMap<&'a str, &'a str>,
}

fn parse_write_args<'a>(command: &str, args: &'a [String]) -> Result<WriteArgs<'a>, String> {
    let mut positional = Vec::new();
    let mut options = HashMap::new();
    let mut iter = args.iter().map(String::as_str);
    while let Some(arg) = iter.next() {
        if !arg.starts_with('-') {
            positional.push(arg);
            continue;
        }
        let value = match (command, arg) {
            ("profile capture", "--all-user")
            | ("profile apply", "--all" | "--dry-run" | "--json") => "",
            ("profile capture", "--name" | "--category") | ("profile apply", "--snapshot-dir") => {
                iter.next()
                    .filter(|v| !v.starts_with('-') && !v.trim().is_empty())
                    .ok_or_else(|| format!("Missing value for {arg}"))?
            }
            _ => return Err(format!("Unknown option for {command}: {arg}")),
        };
        if options.insert(arg, value).is_some() {
            return Err(format!("Duplicate option: {arg}"));
        }
    }
    let count = positional.len();
    let valid = match command {
        "profile capture" => {
            let selectors = usize::from(options.contains_key("--all-user"))
                + usize::from(options.contains_key("--category"))
                + usize::from(count > 1);
            if selectors > 1 {
                return Err("Choose only one of --all-user, --category or explicit targets".into());
            }
            count >= 1
        }
        "profile apply" | "snapshot rollback" => count == 1,
        "export-xml" => count == 2,
        "custom register" => count >= 3,
        "custom unregister" => count >= 1,
        "self-test" => count == 0,
        _ => return Err(format!("Unknown command: {command}")),
    };
    if !valid {
        return Err(format!(
            "Invalid arguments for {command}. See das-cli --help"
        ));
    }
    Ok(WriteArgs {
        positional,
        options,
    })
}

fn cmd_scan(args: &[String]) -> Result<(), String> {
    let as_json = has_flag(args, "--json");
    let all_user = has_flag(args, "--all-user");
    let cat_filter = match flag_value(args, "--category") {
        Some(c) => Some(
            AssocCategory::from_str_loose(&c).ok_or_else(|| format!("Unknown category: {c}"))?,
        ),
        None => None,
    };

    let items = if all_user {
        let user_targets: Vec<String> = discover_user_configured_targets()
            .into_iter()
            .filter(|t| {
                cat_filter
                    .map(|c| das_core::catalog::categorize_target(t) == c)
                    .unwrap_or(true)
            })
            .collect();
        scan_targets(&user_targets)
    } else {
        scan_curated(cat_filter)
    }?;

    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&items).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    println!(
        "{:<10} {:<12} {:<5} {:<36} {}",
        "TARGET", "CATEGORY", "UCPD", "PROGID", "DISPLAY NAME"
    );
    println!("{}", "-".repeat(92));
    for it in &items {
        println!(
            "{:<10} {:<12} {:<5} {:<36} {}",
            it.target,
            it.category.label_zh(),
            if it.likely_ucpd_protected { "YES" } else { "-" },
            it.effective_prog_id.as_deref().unwrap_or("(none)"),
            it.display_name.as_deref().unwrap_or("-")
        );
    }
    println!("\nTotal: {} entries.", items.len());
    Ok(())
}

fn cmd_candidates(args: &[String]) -> Result<(), String> {
    let target = args
        .first()
        .ok_or_else(|| "Missing target extension or protocol".to_string())?;
    let as_json = has_flag(args, "--json");
    let cands = list_prog_id_candidates(target, None)?;

    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&cands).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    println!("Candidates for '{target}' ({} found):", cands.len());
    for c in &cands {
        let icon_ok = c
            .resolved_icon
            .as_deref()
            .and_then(extract_icon_data_url)
            .is_some();
        println!(
            "  {} {:<38} | {:<24} | icon_png={} | src={}",
            if c.is_current { "*" } else { " " },
            c.prog_id,
            c.display_name,
            if icon_ok { "ok" } else { "none" },
            c.source
        );
        if let Some(exe) = &c.executable {
            println!("      exe     : {exe}");
        }
        println!("      deeplink: {}", c.deeplink.uri);
    }
    Ok(())
}

fn cmd_profile(args: &[String]) -> Result<(), String> {
    let sub = args
        .first()
        .map(|s| s.as_str())
        .ok_or_else(|| "Missing profile subcommand (capture|diff|apply)".to_string())?;
    let rest = &args[1..];

    match sub {
        "capture" => {
            let args = parse_write_args("profile capture", rest)?;
            let out_path = args.positional[0];
            let name = args
                .options
                .get("--name")
                .copied()
                .unwrap_or("My Default Profile");
            let targets = if args.options.contains_key("--all-user") {
                discover_user_configured_targets()
            } else if let Some(cat_str) = args.options.get("--category") {
                let cat = AssocCategory::from_str_loose(cat_str)
                    .ok_or_else(|| format!("Unknown category: {cat_str}"))?;
                cat.preset_targets()
                    .iter()
                    .map(|s| (*s).to_string())
                    .collect()
            } else if args.positional.len() > 1 {
                args.positional[1..].iter().map(|s| s.to_string()).collect()
            } else {
                AssocCategory::all_curated()
                    .iter()
                    .flat_map(|c| c.preset_targets().iter().copied())
                    .map(|s| s.to_string())
                    .collect()
            };

            let mut profile = AssocProfile::capture_from_system(name, &targets, GuardMode::Notify)?;
            profile.save_to_file(Path::new(out_path))?;
            println!(
                "Captured profile '{}' with {} rule(s) -> {}",
                profile.name,
                profile.rules.len(),
                out_path
            );
            Ok(())
        }
        "diff" => {
            let path = rest
                .first()
                .ok_or_else(|| "Missing profile JSON path".to_string())?;
            let as_json = has_flag(rest, "--json");
            let profile = AssocProfile::load_from_file(Path::new(path))?;
            let report = diff_profile(&profile)?;
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
                );
                return Ok(());
            }
            println!(
                "Diff for '{}' (checked {}): matched={}, drifted={}, missing_target={}, unset={}",
                report.profile_name,
                report.checked_at,
                report.matched_count,
                report.drifted_count,
                report.missing_target_count,
                report.unset_count
            );
            for item in &report.items {
                if item.status == DiffStatus::Matched {
                    continue;
                }
                println!(
                    "  [{:?}] {:<8} expected={} ({}) | actual={} ({}){}",
                    item.status,
                    item.target,
                    item.expected_prog_id,
                    item.expected_display_name,
                    item.actual_prog_id.as_deref().unwrap_or("(none)"),
                    item.actual_display_name.as_deref().unwrap_or("-"),
                    if item.likely_ucpd_protected {
                        format!(" | UCPD-hint deeplink={}", item.deeplink.uri)
                    } else {
                        String::new()
                    }
                );
            }
            Ok(())
        }
        "apply" => {
            let args = parse_write_args("profile apply", rest)?;
            let path = args.positional[0];
            let dry_run = args.options.contains_key("--dry-run");
            let only_drifted = !args.options.contains_key("--all");
            let as_json = args.options.contains_key("--json");
            let snapshot_dir = args
                .options
                .get("--snapshot-dir")
                .map(PathBuf::from)
                .or_else(|| Some(default_data_dir().join("snapshots")));

            let env = probe_system_env()?;
            let profile = AssocProfile::load_from_file(Path::new(path))?;
            let opts = ApplyOptions {
                only_drifted,
                dry_run,
                target_filter: None,
                snapshot_dir,
            };
            let report = apply_profile(&env, &profile, &opts)?;

            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
                );
                return Ok(());
            }
            let count_label = if dry_run { "planned" } else { "applied" };
            println!(
                "Apply '{}' (dry_run={}): {count_label}={}, skipped_matched={}, ucpd_protected={}, missing_target={}, failed={}",
                report.profile_name,
                report.dry_run,
                report.applied_count,
                report.skipped_matched_count,
                report.ucpd_protected_count,
                report.missing_target_count,
                report.failed_count
            );
            if let Some(sp) = &report.snapshot_path {
                println!("  Rollback snapshot saved: {sp}");
            }
            for item in &report.items {
                match &item.outcome {
                    Ok(ApplyOutcome::AlreadyMatched { .. }) => {}
                    Ok(ApplyOutcome::Applied {
                        verified_match,
                        mechanism,
                        ..
                    }) => {
                        let status = if dry_run {
                            "PLANNED"
                        } else if *verified_match {
                            "APPLIED"
                        } else {
                            "UNVERIFIED"
                        };
                        println!(
                            "  [{status}] {:<8} -> {} via {} (verified={})",
                            item.target, item.expected_prog_id, mechanism, verified_match
                        );
                    }
                    Ok(ApplyOutcome::UcpdProtected { deeplink, .. }) => {
                        println!(
                            "  [UCPD   ] {:<8} -> {} blocked; open {}",
                            item.target, item.expected_prog_id, deeplink.uri
                        );
                    }
                    Ok(ApplyOutcome::TargetProgIdMissing { .. }) => {
                        println!(
                            "  [MISSING] {:<8} -> {} not installed on this machine",
                            item.target, item.expected_prog_id
                        );
                    }
                    Ok(ApplyOutcome::UnsupportedHashVersion {
                        hash_version,
                        deeplink,
                        ..
                    }) => {
                        println!(
                            "  [UNSUPP ] {:<8} HashVersion={hash_version}; open {}",
                            item.target, deeplink.uri
                        );
                    }
                    Err(e) => println!("  [ERROR  ] {:<8}: {e}", item.target),
                }
            }
            Ok(())
        }
        other => Err(format!("Unknown profile subcommand: {other}")),
    }
}

fn cmd_snapshot(args: &[String]) -> Result<(), String> {
    let sub = args
        .first()
        .map(|s| s.as_str())
        .ok_or_else(|| "Missing snapshot subcommand (list|rollback)".to_string())?;
    let rest = &args[1..];
    match sub {
        "list" => {
            let dir = flag_value(rest, "--dir")
                .map(PathBuf::from)
                .unwrap_or_else(|| default_data_dir().join("snapshots"));
            let list = list_snapshots(&dir)?;
            println!("Snapshots in {} ({}):", dir.display(), list.len());
            for s in list {
                println!(
                    "  {} | {} | {} entries | {} | {}",
                    s.id, s.created_at, s.entry_count, s.source_profile_name, s.path
                );
            }
            Ok(())
        }
        "rollback" => {
            let args = parse_write_args("snapshot rollback", rest)?;
            let path = args.positional[0];
            let env = probe_system_env()?;
            let report = rollback_snapshot(&env, Path::new(path))?;
            println!(
                "Rollback finished: applied={}, skipped={}, ucpd_protected={}, missing_target={}, failed={}",
                report.applied_count,
                report.skipped_matched_count,
                report.ucpd_protected_count,
                report.missing_target_count,
                report.failed_count
            );
            Ok(())
        }
        other => Err(format!("Unknown snapshot subcommand: {other}")),
    }
}

fn cmd_export_xml(args: &[String]) -> Result<(), String> {
    parse_write_args("export-xml", args)?;
    let profile = AssocProfile::load_from_file(Path::new(&args[0]))?;
    let xml = export_dism_xml(&profile);
    std::fs::write(&args[1], &xml).map_err(|e| format!("Write XML failed: {e}"))?;
    println!(
        "Exported DISM DefaultAssociations XML ({} rules) -> {}",
        profile.rules.len(),
        args[1]
    );
    Ok(())
}

fn cmd_custom(args: &[String]) -> Result<(), String> {
    let sub = args
        .first()
        .map(|s| s.as_str())
        .ok_or_else(|| "Missing custom subcommand (list|register|unregister)".to_string())?;
    let rest = &args[1..];
    match sub {
        "list" => {
            let apps = list_custom_apps();
            println!("Managed custom apps ({}):", apps.len());
            for a in apps {
                println!("  {} | {} | {}", a.prog_id, a.display_name, a.exe_path);
            }
            Ok(())
        }
        "register" => {
            parse_write_args("custom register", rest)?;
            let info = register_custom_app(&CustomAppRequest {
                exe_path: rest[0].clone(),
                display_name: rest[1].clone(),
                extensions: rest[2..].to_vec(),
                args_template: None,
                id_suffix: None,
            })?;
            println!(
                "Registered custom ProgId: {} ({})",
                info.prog_id, info.display_name
            );
            Ok(())
        }
        "unregister" => {
            parse_write_args("custom unregister", rest)?;
            let pid = &rest[0];
            unregister_custom_app(pid, &rest[1..])?;
            println!("Unregistered custom ProgId: {pid}");
            Ok(())
        }
        other => Err(format!("Unknown custom subcommand: {other}")),
    }
}

/// Harmless end-to-end Phase 1 integration test using synthetic `.das_p1_test` and temporary files.
fn cmd_self_test() -> Result<(), String> {
    const EXT: &str = ".das_p1_test";
    const APP_A_SUFFIX: &str = "DasP1SelfTestA";
    const APP_B_SUFFIX: &str = "DasP1SelfTestB";

    struct CleanupGuard {
        temp_dir: PathBuf,
        prog_a: String,
        prog_b: String,
    }
    impl Drop for CleanupGuard {
        fn drop(&mut self) {
            let exts = vec![EXT.to_string()];
            let _ = unregister_custom_app(&self.prog_a, &exts);
            let _ = unregister_custom_app(&self.prog_b, &exts);
            let _ = delete_tree(
                HKEY_CURRENT_USER,
                &format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{EXT}"),
            );
            let _ = delete_tree(HKEY_CURRENT_USER, &format!(r"Software\Classes\{EXT}"));
            let _ = std::fs::remove_dir_all(&self.temp_dir);
            notify_shell_assoc_changed();
        }
    }

    let env = probe_system_env()?;
    let temp_dir = std::env::temp_dir().join("das_phase1_selftest");
    let _ = std::fs::remove_dir_all(&temp_dir);
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("create temp dir: {e}"))?;

    let guard = CleanupGuard {
        temp_dir: temp_dir.clone(),
        prog_a: format!("{CUSTOM_PROG_ID_PREFIX}{APP_A_SUFFIX}"),
        prog_b: format!("{CUSTOM_PROG_ID_PREFIX}{APP_B_SUFFIX}"),
    };

    println!("=== Phase 1 End-to-End Self-Test ===");

    // 1. Register two portable custom apps
    let app_a = register_custom_app(&CustomAppRequest {
        exe_path: r"C:\Windows\System32\notepad.exe".into(),
        display_name: "DAS P1 Portable A".into(),
        extensions: vec![EXT.into()],
        args_template: None,
        id_suffix: Some(APP_A_SUFFIX.into()),
    })?;
    let app_b = register_custom_app(&CustomAppRequest {
        exe_path: r"C:\Windows\System32\calc.exe".into(),
        display_name: "DAS P1 Portable B".into(),
        extensions: vec![EXT.into()],
        args_template: None,
        id_suffix: Some(APP_B_SUFFIX.into()),
    })?;
    println!(
        "  [1/8] Registered custom apps: {}, {}",
        app_a.prog_id, app_b.prog_id
    );

    // 2. Verify candidate enumeration finds both custom ProgIds
    let idx = RegisteredAppIndex::build();
    let cands = list_prog_id_candidates(EXT, Some(&idx))?;
    let has_a = cands.iter().any(|c| c.prog_id == app_a.prog_id);
    let has_b = cands.iter().any(|c| c.prog_id == app_b.prog_id);
    if !has_a || !has_b {
        return Err(format!(
            "Candidate discovery missed custom apps: has_a={has_a}, has_b={has_b}"
        ));
    }
    println!(
        "  [2/8] Candidate discovery found {} candidate(s) including both custom apps.",
        cands.len()
    );

    // 3. Apply App A and capture profile to JSON
    let apply_a = apply_association(&env, EXT, &app_a.prog_id)?;
    if !matches!(
        apply_a,
        ApplyOutcome::Applied {
            verified_match: true,
            ..
        }
    ) {
        return Err(format!("Initial apply App A failed: {apply_a:?}"));
    }
    let profile_path = temp_dir.join("work.profile.json");
    let mut profile =
        AssocProfile::capture_from_system("Phase1 Test Profile", &[EXT.into()], GuardMode::Notify)?;
    profile.save_to_file(&profile_path)?;
    let reloaded = AssocProfile::load_from_file(&profile_path)?;
    assert_eq!(reloaded.rules.len(), 1);
    println!(
        "  [3/8] Captured & reloaded profile JSON ({} rule).",
        reloaded.rules.len()
    );

    // 4. Export DISM XML
    let xml = export_dism_xml(&reloaded);
    if !xml.contains(&app_a.prog_id) || !xml.contains(EXT) {
        return Err("DISM XML missing expected association entry".into());
    }
    println!("  [4/8] Exported valid DISM XML ({} bytes).", xml.len());

    // 5. Simulate silent tampering -> switch to App B
    let tamper_b = apply_association(&env, EXT, &app_b.prog_id)?;
    if !matches!(
        tamper_b,
        ApplyOutcome::Applied {
            verified_match: true,
            ..
        }
    ) {
        return Err(format!("Simulated tamper to App B failed: {tamper_b:?}"));
    }
    let diff = diff_profile(&reloaded)?;
    if diff.drifted_count != 1 || diff.items[0].status != DiffStatus::Drifted {
        return Err(format!("Diff failed to detect drift: {diff:?}"));
    }
    println!(
        "  [5/8] Simulated tamper -> Diff detected Drifted (expected={}, actual={:?}).",
        diff.items[0].expected_prog_id, diff.items[0].actual_prog_id
    );

    // 6. One-click restore via apply_profile with automatic rollback snapshot
    let snap_dir = temp_dir.join("snapshots");
    let restore_report = apply_profile(
        &env,
        &reloaded,
        &ApplyOptions {
            only_drifted: true,
            dry_run: false,
            target_filter: None,
            snapshot_dir: Some(snap_dir.clone()),
        },
    )?;
    let cur_after_restore = query_current_default(EXT)?;
    if restore_report.applied_count != 1
        || cur_after_restore.as_deref() != Some(app_a.prog_id.as_str())
    {
        return Err(format!(
            "Restore failed: report={restore_report:?}, cur={cur_after_restore:?}"
        ));
    }
    let snap_path = restore_report
        .snapshot_path
        .clone()
        .ok_or_else(|| "Expected rollback snapshot path".to_string())?;
    println!("  [6/8] One-click restore succeeded -> {cur_after_restore:?}, snapshot created.");

    // 7. Rollback snapshot -> should revert to App B!
    let rollback_report = rollback_snapshot(&env, Path::new(&snap_path))?;
    let cur_after_rollback = query_current_default(EXT)?;
    if rollback_report.applied_count != 1
        || cur_after_rollback.as_deref() != Some(app_b.prog_id.as_str())
    {
        return Err(format!(
            "Rollback failed: report={rollback_report:?}, cur={cur_after_rollback:?}"
        ));
    }
    println!("  [7/8] Snapshot rollback succeeded -> {cur_after_rollback:?}.");

    // 8. Verify PNG icon extraction for real UWP (.txt) & Win32 (.zip / .pdf) icons
    let mut icon_checks = Vec::new();
    for sample in [".txt", ".zip", ".pdf"] {
        let sum = build_summary(sample)?;
        let ok = sum
            .resolved_icon
            .as_deref()
            .and_then(extract_icon_data_url)
            .map(|u| u.starts_with("data:image/png;base64,") && u.len() > 100)
            .unwrap_or(false);
        icon_checks.push(format!("{sample}={ok}"));
        if !ok {
            return Err(format!(
                "Icon extraction failed for {sample}: {:?}",
                sum.resolved_icon
            ));
        }
    }
    println!(
        "  [8/8] Icon PNG Data URL extraction passed ({}).",
        icon_checks.join(", ")
    );

    drop(guard);
    println!("=== Phase 1 Self-Test PASSED (all synthetic registry & temp files cleaned) ===");
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = args.first().map(|s| s.as_str()) else {
        print_usage();
        return;
    };
    let rest = &args[1..];

    let res = match cmd {
        "scan" => cmd_scan(rest),
        "candidates" => cmd_candidates(rest),
        "profile" => cmd_profile(rest),
        "snapshot" => cmd_snapshot(rest),
        "export-xml" => cmd_export_xml(rest),
        "custom" => cmd_custom(rest),
        "self-test" => parse_write_args("self-test", rest).and_then(|_| cmd_self_test()),
        "-h" | "--help" | "help" => {
            print_usage();
            Ok(())
        }
        other => Err(format!("Unknown command: {other}")),
    };

    if let Err(e) = res {
        eprintln!("Error: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accepts(command: &str, args: &[&str]) -> bool {
        let args: Vec<_> = args.iter().map(|arg| arg.to_string()).collect();
        parse_write_args(command, &args).is_ok()
    }

    #[test]
    fn apply_preserves_documented_options_and_paths() {
        let args = [
            "my profile.json",
            "--all",
            "--snapshot-dir",
            r"C:\我的备份",
            "--dry-run",
            "--json",
        ]
        .map(String::from);
        let parsed = parse_write_args("profile apply", &args).unwrap();
        assert_eq!(parsed.positional, ["my profile.json"]);
        assert_eq!(parsed.options["--snapshot-dir"], r"C:\我的备份");
        for flag in ["--all", "--dry-run", "--json"] {
            assert!(parsed.options.contains_key(flag));
        }
    }

    #[test]
    fn apply_rejects_misspelled_preview_and_incomplete_options() {
        for args in [
            &["p.json", "--dryrun"][..],
            &["p.json", "-n"],
            &["p.json", "--dry-run=false"],
            &["p.json", "--snapshot-dir"],
            &["p.json", "--snapshot-dir", "--dry-run"],
            &["p.json", "--all", "--all"],
            &["p.json", "extra"],
            &["--json"],
        ] {
            assert!(!accepts("profile apply", args), "{args:?}");
        }
    }

    #[test]
    fn capture_preserves_targets_and_rejects_conflicting_selectors() {
        let args = ["p.json", "--name", "办公", ".pdf", "https"].map(String::from);
        let parsed = parse_write_args("profile capture", &args).unwrap();
        assert_eq!(parsed.positional, ["p.json", ".pdf", "https"]);
        assert_eq!(parsed.options["--name"], "办公");
        assert!(accepts(
            "profile capture",
            &["p.json", "--category", "docs"]
        ));
        assert!(accepts("profile capture", &["p.json", "--all-user"]));
        assert!(!accepts("profile capture", &["p.json", "--category"]));
        assert!(!accepts(
            "profile capture",
            &["p.json", "--all-user", ".pdf"]
        ));
    }

    #[test]
    fn positional_commands_reject_unsupported_preview_before_running() {
        for (command, args) in [
            ("snapshot rollback", &["s.json"][..]),
            ("export-xml", &["p.json", "out.xml"]),
            ("custom register", &["app.exe", "App", ".txt"]),
            ("custom unregister", &["Latch.Custom.App"]),
            ("self-test", &[]),
        ] {
            assert!(accepts(command, args));
            let mut extra = args.to_vec();
            extra.push("--dry-run");
            assert!(!accepts(command, &extra));
        }
    }
}
