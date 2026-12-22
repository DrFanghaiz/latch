//! Zero-polling registry change watcher using `RegNotifyChangeKeyValue`.

use crate::reg::to_wide_null;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Registry::{
    RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
    REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME,
};
use windows::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects,
};

pub struct RegistryWatcher {
    stop_flag: Arc<AtomicBool>,
    stop_event_raw: usize,
    join_handle: Option<std::thread::JoinHandle<()>>,
}

impl RegistryWatcher {
    /// Starts watching `subkey` under `HKCU` recursively. Calls `on_change` on each debounced event.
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

            while !stop_flag_bg.load(Ordering::Relaxed) {
                unsafe {
                    let _ = ResetEvent(change_ev);
                    if RegNotifyChangeKeyValue(
                        hkey,
                        true,
                        REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
                        change_ev,
                        true,
                    )
                    .is_err()
                    {
                        break;
                    }
                    let wait = WaitForMultipleObjects(&handles, false, u32::MAX);
                    if wait == WAIT_OBJECT_0 {
                        break;
                    }
                    if wait.0 == WAIT_OBJECT_0.0 + 1 {
                        if !debounce.is_zero() {
                            std::thread::sleep(debounce);
                        }
                        if !stop_flag_bg.load(Ordering::Relaxed) {
                            on_change();
                        }
                    } else {
                        break;
                    }
                }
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
