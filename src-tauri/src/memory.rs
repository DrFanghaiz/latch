//! WebView2 memory suspension while minimized (`ICoreWebView2_3::TrySuspend` / `Resume`).
//!
//! Tracks controller visibility independently from suspension completion so early restore,
//! async callback failures, or stale callbacks from an older generation can never leave the
//! main window blank or permanently hidden.

use super::AppState;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
use webview2_com::TrySuspendCompletedHandler;
use windows_core::Interface;

const MINIMIZE_SUSPEND_DELAY: Duration = Duration::from_secs(20);

#[derive(Default)]
pub(super) struct SuspendController {
    generation: AtomicU64,
    hidden: AtomicBool,
    suspended: AtomicBool,
}

impl SuspendController {
    pub(super) fn bump(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub(super) fn matches(&self, expected: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == expected
    }

    pub(super) fn mark_hidden(&self, val: bool) {
        self.hidden.store(val, Ordering::SeqCst);
    }

    pub(super) fn mark_suspended(&self, val: bool) {
        self.suspended.store(val, Ordering::SeqCst);
    }

    pub(super) fn needs_restore(&self) -> bool {
        self.hidden.load(Ordering::SeqCst) || self.suspended.load(Ordering::SeqCst)
    }

    pub(super) fn reset_on_destroy(&self) {
        self.bump();
        self.hidden.store(false, Ordering::SeqCst);
        self.suspended.store(false, Ordering::SeqCst);
    }
}

/// Schedules WebView2 renderer suspension after the main window remains minimized for a brief grace
/// period, and immediately frees Rust-side cached icon PNG buffers.
pub(super) fn schedule_minimize_suspend(app: &AppHandle, state: &Arc<AppState>) {
    state.icons.clear_png_cache();
    let gen = state.suspend.bump();
    let app_handle = app.clone();
    let st = state.clone();

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(MINIMIZE_SUSPEND_DELAY).await;
        if !st.suspend.matches(gen) {
            return;
        }
        let Some(win) = app_handle.get_webview_window("main") else {
            return;
        };
        if !win.is_minimized().unwrap_or(false) {
            return;
        }
        let st_cb = st.clone();
        let _ = win.with_webview(move |wv| {
            if !st_cb.suspend.matches(gen) {
                return;
            }
            unsafe {
                let controller = wv.controller();
                if controller.SetIsVisible(false).is_err() {
                    return;
                }
                st_cb.suspend.mark_hidden(true);

                let Ok(core) = controller.CoreWebView2() else {
                    if controller.SetIsVisible(true).is_ok() {
                        st_cb.suspend.mark_hidden(false);
                    }
                    return;
                };
                let Ok(wv3) = core.cast::<ICoreWebView2_3>() else {
                    if controller.SetIsVisible(true).is_ok() {
                        st_cb.suspend.mark_hidden(false);
                    }
                    return;
                };

                let st_done = st_cb.clone();
                let ctrl_done = controller.clone();
                let wv3_done = wv3.clone();
                let handler = TrySuspendCompletedHandler::create(Box::new(move |hr, is_ok| {
                    // If the window was restored or destroyed before TrySuspend finished,
                    // undo any suspension/hiding immediately and never pollute current state.
                    if !st_done.suspend.matches(gen) {
                        if hr.is_ok() && is_ok && wv3_done.Resume().is_err() {
                            st_done.suspend.mark_suspended(true);
                        }
                        if ctrl_done.SetIsVisible(true).is_err() {
                            st_done.suspend.mark_hidden(true);
                        }
                        return Ok(());
                    }
                    if hr.is_ok() && is_ok {
                        st_done.suspend.mark_suspended(true);
                    } else {
                        // Suspension declined/failed: restore visibility and only clear `hidden`
                        // after SetIsVisible(true) succeeds. Do NOT clear `suspended` here so any
                        // previously un-resumed suspended state remains pending for retry.
                        if ctrl_done.SetIsVisible(true).is_ok() {
                            st_done.suspend.mark_hidden(false);
                        }
                    }
                    Ok(())
                }));

                if wv3.TrySuspend(&handler).is_err() && controller.SetIsVisible(true).is_ok() {
                    st_cb.suspend.mark_hidden(false);
                }
            }
        });
    });
}

/// Cancels any pending suspension timer and restores visibility & WebView2 execution if hidden
/// or suspended. Only clears each flag after the corresponding COM call succeeds so any transient
/// failure can retry on the next focus/show event.
pub(super) fn resume_main_webview(app: &AppHandle, state: &Arc<AppState>) {
    state.suspend.bump();
    if !state.suspend.needs_restore() {
        return;
    }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let st = state.clone();
    let _ = win.with_webview(move |wv| unsafe {
        let controller = wv.controller();
        if controller.SetIsVisible(true).is_ok() {
            st.suspend.mark_hidden(false);
        }
        if let Ok(core) = controller.CoreWebView2() {
            if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                if wv3.Resume().is_ok() {
                    st.suspend.mark_suspended(false);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generation_bump_invalidates_stale_timers_and_restores_hidden_before_suspended() {
        let ctrl = SuspendController::default();
        let g1 = ctrl.bump();
        assert!(ctrl.matches(g1));

        // Simulate SetIsVisible(false) completed while TrySuspend callback is still in flight.
        ctrl.mark_hidden(true);
        let g2 = ctrl.bump();
        assert!(!ctrl.matches(g1));
        assert!(ctrl.matches(g2));
        // Even though suspended is still false, restore MUST remain pending until SetIsVisible succeeds.
        assert!(ctrl.needs_restore());
        ctrl.mark_hidden(false);
        assert!(!ctrl.needs_restore());

        // Simulate full suspension then partial failure (only visibility restored): still needs retry.
        ctrl.mark_hidden(true);
        ctrl.mark_suspended(true);
        ctrl.mark_hidden(false);
        assert!(ctrl.needs_restore());
        ctrl.reset_on_destroy();
        assert!(!ctrl.matches(g2));
        assert!(!ctrl.needs_restore());
    }
}
