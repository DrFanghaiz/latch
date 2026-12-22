//! Zero-polling registry change watcher using `RegNotifyChangeKeyValue`.

use crate::reg::to_wide_null;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::System::Registry::{
    RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
    REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME,
};
use windows::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects,
};

unsafe fn reset_and_arm(hkey: HKEY, change_ev: HANDLE) -> Result<(), windows::core::Error> {
    let _ = ResetEvent(change_ev);
    RegNotifyChangeKeyValue(
        hkey,
        true,
        REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
        change_ev,
        true,
    )
}

pub struct RegistryWatcher {
    stop_flag: Arc<AtomicBool>,
    stop_event_raw: usize,
    join_handle: Option<std::thread::JoinHandle<()>>,
}

impl RegistryWatcher {
    /// Starts watching `subkey` under `HKCU` recursively. Calls `on_change` on each debounced event.
    ///
    /// Re-arms `RegNotifyChangeKeyValue` before debouncing and before invoking `on_change` so burst
    /// writes coalesce quickly while changes arriving during `on_change` are never missed.
    pub fn start_hkcu<F>(subkey: &str, debounce: Duration, mut on_change: F) -> Result<Self, String>
    where
        F: FnMut() + Send + 'static,
    {
        let wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(wide.as_ptr()),
                0,
                KEY_NOTIFY,
                &mut hkey,
            )
            .map_err(|e| format!("RegOpenKeyExW(KEY_NOTIFY) failed: {e}"))?;
        }

        let change_event = unsafe {
            CreateEventW(None, true, false, PCWSTR::null())
                .map_err(|e| format!("CreateEventW(change) failed: {e}"))?
        };
        let stop_event = unsafe {
            CreateEventW(None, true, false, PCWSTR::null())
                .map_err(|e| format!("CreateEventW(stop) failed: {e}"))?
        };

        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_flag_bg = stop_flag.clone();
        let hkey_raw = hkey.0 as usize;
        let change_raw = change_event.0 as usize;
        let stop_raw = stop_event.0 as usize;

        let join_handle = std::thread::spawn(move || {
            let hkey = HKEY(hkey_raw as isize);
            let change_ev = HANDLE(change_raw as isize);
            let stop_ev = HANDLE(stop_raw as isize);
            let handles = [stop_ev, change_ev];
            let max_coalesce = debounce.saturating_mul(3).max(Duration::from_millis(600));

            let mut armed = unsafe { reset_and_arm(hkey, change_ev).is_ok() };

            while armed && !stop_flag_bg.load(Ordering::Relaxed) {
                let wait = unsafe { WaitForMultipleObjects(&handles, false, u32::MAX) };
                if wait == WAIT_OBJECT_0 {
                    break;
                }
                if wait.0 != WAIT_OBJECT_0.0 + 1 {
                    break;
                }

                // Re-arm and coalesce trailing burst writes while respecting stop_ev.
                if !debounce.is_zero() {
                    let deadline = Instant::now() + max_coalesce;
                    loop {
                        if stop_flag_bg.load(Ordering::Relaxed) {
                            armed = false;
                            break;
                        }
                        if unsafe { reset_and_arm(hkey, change_ev) }.is_err() {
                            armed = false;
                            break;
                        }
                        let now = Instant::now();
                        if now >= deadline {
                            break;
                        }
                        let step = debounce.min(deadline.saturating_duration_since(now));
                        let ms = step.as_millis().clamp(1, u32::MAX as u128) as u32;
                        let w2 = unsafe { WaitForMultipleObjects(&handles, false, ms) };
                        if w2 == WAIT_OBJECT_0 {
                            armed = false;
                            break;
                        } else if w2.0 == WAIT_OBJECT_0.0 + 1 {
                            continue;
                        } else if w2.0 == WAIT_TIMEOUT.0 {
                            // Quiet window elapsed; watch remains armed for changes during on_change().
                            break;
                        } else {
                            armed = false;
                            break;
                        }
                    }
                } else if unsafe { reset_and_arm(hkey, change_ev) }.is_err() {
                    armed = false;
                }

                if !armed || stop_flag_bg.load(Ordering::Relaxed) {
                    break;
                }
                on_change();
            }

            unsafe {
                let _ = CloseHandle(change_ev);
                let _ = CloseHandle(stop_ev);
                let _ = RegCloseKey(hkey);
            }
        });

        Ok(Self {
            stop_flag,
            stop_event_raw: stop_raw,
            join_handle: Some(join_handle),
        })
    }

    pub fn stop(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        unsafe {
            let _ = SetEvent(HANDLE(self.stop_event_raw as isize));
        }
        if let Some(h) = self.join_handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for RegistryWatcher {
    fn drop(&mut self) {
        self.stop_inner();
    }
}
