//! Phase 0 PoC CLI for verifying Windows 11 default file association mechanisms safely.
//!
//! Safety guarantee:
//! - `env`, `inspect`, `verify-hash`, `deeplink` are 100% read-only.
//! - `test-write` and `test-watch` ONLY touch synthetic extension `.das_poc_test` and
//!   per-user ProgIds `DasPocAppA` / `DasPocAppB` under HKCU, and clean everything up via Drop.

use das_core::applier::{apply_association, notify_shell_assoc_changed, ApplyOutcome};
use das_core::assoc::{enumerate_handlers, inspect_association, query_current_default};
use das_core::deeplink::resolve_settings_deeplink;
use das_core::env::{probe_system_env, SystemEnv};
use das_core::reg::{delete_tree, RegKey, HKEY_CURRENT_USER};
use das_core::verify::{verify_v0_live, verify_v1_live};
use das_core::watcher::RegistryWatcher;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

const SAMPLE_TARGETS: &[&str] = &[".txt", ".pdf", ".png", ".mp4", ".zip", ".html", "https"];
const POC_EXT: &str = ".das_poc_test";
const POC_PROG_A: &str = "DasPocAppA";
const POC_PROG_B: &str = "DasPocAppB";

struct TempPocFixture;

impl TempPocFixture {
    fn setup() -> Result<Self, String> {
        let setup_prog = |prog_id: &str, friendly: &str| -> Result<(), String> {
            let root =
                RegKey::create_write(HKEY_CURRENT_USER, &format!(r"Software\Classes\{prog_id}"))
                    .map_err(|e| format!("create {prog_id}: {e}"))?;
            root.set_string("", friendly)
                .map_err(|e| format!("set friendly {prog_id}: {e}"))?;
            let cmd = RegKey::create_write(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\{prog_id}\shell\open\command"),
            )
            .map_err(|e| format!("create command {prog_id}: {e}"))?;
            cmd.set_string("", r#""C:\Windows\System32\notepad.exe" "%1""#)
                .map_err(|e| format!("set command {prog_id}: {e}"))?;
            Ok(())
        };

        setup_prog(POC_PROG_A, "DAS PoC App A")?;
        setup_prog(POC_PROG_B, "DAS PoC App B")?;

        let ext_key =
            RegKey::create_write(HKEY_CURRENT_USER, &format!(r"Software\Classes\{POC_EXT}"))
                .map_err(|e| format!("create {POC_EXT}: {e}"))?;
        ext_key
            .set_string("", POC_PROG_A)
            .map_err(|e| format!("set default {POC_EXT}: {e}"))?;

        let owp = RegKey::create_write(
            HKEY_CURRENT_USER,
            &format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{POC_EXT}\OpenWithProgids"),
        )
        .map_err(|e| format!("create OpenWithProgids: {e}"))?;
        let _ = owp.set_string(POC_PROG_A, "");
        let _ = owp.set_string(POC_PROG_B, "");

        notify_shell_assoc_changed();
        Ok(Self)
    }
}

impl Drop for TempPocFixture {
    fn drop(&mut self) {
        let _ = delete_tree(
            HKEY_CURRENT_USER,
            &format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{POC_EXT}"),
        );
        let _ = delete_tree(HKEY_CURRENT_USER, &format!(r"Software\Classes\{POC_EXT}"));
        let _ = delete_tree(
            HKEY_CURRENT_USER,
            &format!(r"Software\Classes\{POC_PROG_A}"),
        );
        let _ = delete_tree(
            HKEY_CURRENT_USER,
            &format!(r"Software\Classes\{POC_PROG_B}"),
        );
        notify_shell_assoc_changed();
    }
}

fn cmd_env(env: &SystemEnv) {
    println!("=== [1] System Environment Probe ===");
    println!(
        "OS             : {} {} (Build {}{})",
        env.product_name,
        env.display_version,
        env.current_build,
        env.ubr.map(|u| format!(".{u}")).unwrap_or_default()
    );
    println!("User SID       : {}", env.user_sid);
    println!("MachineId (raw): {:?}", env.machine_id_raw);
    println!(
        "HashVersion    : {:?} (UserChoiceLatest active: {})",
        env.hash_version,
        env.uses_user_choice_latest()
    );
    println!(
        "UCPD Driver    : installed={}, running={}, Start={:?}, FeatureV2={:?}",
        env.ucpd.installed, env.ucpd.running, env.ucpd.start_type, env.ucpd.feature_v2
    );
}

fn cmd_inspect(targets: &[String]) {
    println!("\n=== [2] Shell API Inspect & Handler Enumeration ===");
    for t in targets {
        match inspect_association(t) {
            Ok(d) => {
                println!(
                    "\nTarget: {} ({})",
                    d.target,
                    if d.is_protocol {
                        "Protocol"
                    } else {
                        "Extension"
                    }
                );
                println!("  Effective ProgId : {:?}", d.effective_prog_id);
                println!("  Friendly App     : {:?}", d.friendly_app_name);
                println!("  Executable       : {:?}", d.executable);
                println!("  DefaultIcon      : {:?}", d.default_icon);
                if d.resolved_icon != d.default_icon {
                    println!("  Resolved Icon    : {:?}", d.resolved_icon);
                }
                if let Some(pid) = &d.effective_prog_id {
                    let dl = resolve_settings_deeplink(pid, Some(t));
                    println!("  Settings DeepLink: {} ({:?})", dl.uri, dl.kind);
                }
                if !d.is_protocol {
                    if let Ok(handlers) = enumerate_handlers(t, true) {
                        println!("  Recommended Handlers ({}):", handlers.len());
                        for h in handlers.iter().take(6) {
                            println!(
                                "    - {} | icon={} (idx={}) | resolved={:?}",
                                h.ui_name, h.icon_location, h.icon_index, h.resolved_icon
                            );
                        }
                    }
                }
            }
            Err(e) => println!("Target {t}: ERROR {e}"),
        }
    }
}

fn cmd_verify_hash(env: &SystemEnv, targets: &[String]) -> (usize, usize) {
    println!("\n=== [3] Read-Only Live Hash Verification (Zero Registry Writes) ===");
    let mut total = 0usize;
    let mut passed = 0usize;
    for t in targets {
        for report_opt in [verify_v0_live(env, t), verify_v1_live(env, t)] {
            match report_opt {
                Ok(Some(r)) => {
                    total += 1;
                    if r.matched {
                        passed += 1;
                    }
                    println!(
                        "  [{}] {:<6} | {:<21} | ProgId={:<36} | reg={} | calc={}{}",
                        if r.matched { "MATCH" } else { "DIFF " },
                        r.assoc,
                        r.kind,
                        r.prog_id,
                        r.registry_hash,
                        r.computed_hash,
                        r.matched_alt_mod_class
                            .map(|m| format!(" (NOTE: matched alt mod_class={m})"))
                            .unwrap_or_default()
                    );
                }
                Ok(None) => {}
                Err(e) => println!("  [ERR  ] {t}: {e}"),
            }
        }
    }
    println!("Summary: {passed}/{total} live registry hashes matched byte-for-byte.");
    (passed, total)
}

fn cmd_test_write_and_watch(env: &SystemEnv) -> Result<(), String> {
    println!("\n=== [4] Harmless End-to-End Write, Read-Back & Zero-Polling Watch Test ===");
    println!("Using synthetic extension '{POC_EXT}' with temporary HKCU ProgIds '{POC_PROG_A}' / '{POC_PROG_B}'.");

    let _fixture = TempPocFixture::setup()?;

    let event_count = Arc::new(AtomicUsize::new(0));
    let event_count_bg = event_count.clone();
    let watcher = RegistryWatcher::start_hkcu(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts",
        Duration::from_millis(80),
        move || {
            event_count_bg.fetch_add(1, Ordering::SeqCst);
        },
    )?;
    // Give watcher thread a brief moment to arm RegNotifyChangeKeyValue.
    std::thread::sleep(Duration::from_millis(100));

    // Step A: Apply DasPocAppA
    let res_a = apply_association(env, POC_EXT, POC_PROG_A)?;
    println!("  Apply {POC_PROG_A} => {res_a:?}");

    // Step B: Switch to DasPocAppB (simulating tamper + restore)
    std::thread::sleep(Duration::from_millis(120));
    let res_b = apply_association(env, POC_EXT, POC_PROG_B)?;
    println!("  Apply {POC_PROG_B} => {res_b:?}");

    // Step C: Restore back to DasPocAppA
    std::thread::sleep(Duration::from_millis(120));
    let res_restore = apply_association(env, POC_EXT, POC_PROG_A)?;
    println!("  Restore {POC_PROG_A} => {res_restore:?}");

    // Read-only verify the V1 hash we just wrote!
    if let Ok(Some(v)) = verify_v1_live(env, POC_EXT) {
        println!(
            "  Verify written V1 hash: matched={} (reg={}, calc={})",
            v.matched, v.registry_hash, v.computed_hash
        );
    }

    std::thread::sleep(Duration::from_millis(200));
    watcher.stop();
    let watched_events = event_count.load(Ordering::SeqCst);
    println!("  RegNotifyChangeKeyValue captured {watched_events} debounced change event(s).");

    // Verify UCPD probe safely on `.pdf` WITHOUT touching real user choice:
    // Note: We do NOT attempt destructive writes to `.pdf` here; instead we inspect DeepLink readiness.
    let pdf_cur = query_current_default(".pdf")?;
    if let Some(pid) = pdf_cur {
        let dl = resolve_settings_deeplink(&pid, Some(".pdf"));
        println!(
            "  UCPD Tier-2 DeepLink readiness (.pdf -> {pid}): {}",
            dl.uri
        );
    }

    // Check ApplyOutcome assertions
    let ok_a = matches!(
        res_a,
        ApplyOutcome::Applied {
            verified_match: true,
            ..
        }
    );
    let ok_b = matches!(
        res_b,
        ApplyOutcome::Applied {
            verified_match: true,
            ..
        }
    );
    let ok_r = matches!(
        res_restore,
        ApplyOutcome::Applied {
            verified_match: true,
            ..
        }
    );

    println!(
        "  Result: write_A={ok_a}, switch_B={ok_b}, restore_A={ok_r}, watch_events={watched_events}"
    );
    println!("  Cleaning up synthetic test keys on drop...");
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("run-all");
    let custom_targets: Vec<String> = if args.len() > 1 {
        args[1..].to_vec()
    } else {
        SAMPLE_TARGETS.iter().map(|s| (*s).to_string()).collect()
    };

    let env = match probe_system_env() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("Fatal: failed to probe system env: {e}");
            std::process::exit(1);
        }
    };

    match cmd {
        "env" => cmd_env(&env),
        "inspect" => cmd_inspect(&custom_targets),
        "verify-hash" => {
            cmd_env(&env);
            cmd_verify_hash(&env, &custom_targets);
        }
        "test-write" => {
            cmd_env(&env);
            if let Err(e) = cmd_test_write_and_watch(&env) {
                eprintln!("test-write failed: {e}");
                std::process::exit(1);
            }
        }
        "run-all" => {
            cmd_env(&env);
            cmd_inspect(&custom_targets);
            cmd_verify_hash(&env, &custom_targets);
            if let Err(e) = cmd_test_write_and_watch(&env) {
                eprintln!("test-write failed: {e}");
                std::process::exit(1);
            }
        }
        other => {
            eprintln!("Unknown subcommand: {other}");
            eprintln!("Usage: das-poc [run-all | env | inspect [ext...] | verify-hash [ext...] | test-write]");
            std::process::exit(2);
        }
    }
}
