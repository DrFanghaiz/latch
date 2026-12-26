//! Zero-polling registry change watcher using `RegNotifyChangeKeyValue`.

use crate::reg::RegKey;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::System::Registry::{
    RegNotifyChangeKeyValue, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET,
    REG_NOTIFY_CHANGE_NAME,
};
use windows::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects,
};

fn create_event(name: &str) -> Result<OwnedHandle, String> {
    let event = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
        .map_err(|e| format!("CreateEventW({name}) failed: {e}"))?;
    // CreateEventW returned a new handle which must be closed exactly once.
    Ok(unsafe { OwnedHandle::from_raw_handle(event.0 as _) })
}

fn event_handle(event: &OwnedHandle) -> HANDLE {
    HANDLE(event.as_raw_handle() as isize)
}

unsafe fn reset_and_arm(hkey: HKEY, change_ev: HANDLE) -> Result<(), windows::core::Error> {
    ResetEvent(change_ev)?;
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
    stop_event: OwnedHandle,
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
        let key = RegKey::open_with_access(HKEY_CURRENT_USER, subkey, KEY_NOTIFY)
            .map_err(|e| format!("RegOpenKeyExW(KEY_NOTIFY) failed: {e}"))?;
        let change_event = create_event("change")?;
        let stop_event = create_event("stop")?;

        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_flag_bg = stop_flag.clone();
        // The watcher owns this event until after join, even if the worker exits early.
        let stop_ev = event_handle(&stop_event);
        let worker = move || {
            let change_ev = event_handle(&change_event);
            let handles = [stop_ev, change_ev];
            let max_coalesce = debounce.saturating_mul(3).max(Duration::from_millis(600));
            let arm = || {
                unsafe { reset_and_arm(key.raw(), change_ev) }
                    .inspect_err(|e| eprintln!("Registry notification failed: {e}"))
                    .is_ok()
            };
            let mut armed = arm();

            while armed && !stop_flag_bg.load(Ordering::Relaxed) {
                let wait = unsafe { WaitForMultipleObjects(&handles, false, u32::MAX) };
                if wait == WAIT_OBJECT_0 {
                    break;
                }
                if wait.0 != WAIT_OBJECT_0.0 + 1 {
                    eprintln!(
                        "Registry watcher wait failed: {:?}",
                        windows::core::Error::from_win32()
                    );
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
                        if !arm() {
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
                            eprintln!(
                                "Registry debounce wait failed: {:?}",
                                windows::core::Error::from_win32()
                            );
                            armed = false;
                            break;
                        }
                    }
                } else if !arm() {
                    armed = false;
                }

                if !armed || stop_flag_bg.load(Ordering::Relaxed) {
                    break;
                }
                on_change();
            }

            // Cancel pending notifications before releasing the event they signal.
            drop(key);
        };
        let join_handle = std::thread::Builder::new()
            .spawn(worker)
            .map_err(|e| format!("Could not start registry watcher: {e}"))?;

        Ok(Self {
            stop_flag,
            stop_event,
            join_handle: Some(join_handle),
        })
    }

    pub fn stop(self) {
        drop(self);
    }
}

impl Drop for RegistryWatcher {
    fn drop(&mut self) {
        let Some(worker) = self.join_handle.take() else {
            return;
        };
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Err(e) = unsafe { SetEvent(event_handle(&self.stop_event)) } {
            eprintln!("Could not signal registry watcher to stop: {e}");
        }
        if worker.join().is_err() {
            eprintln!("Registry watcher thread panicked");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Threading::WaitForSingleObject;

    #[test]
    fn explicit_stop_signals_once_and_joins_worker() {
        let stop_event = create_event("test").unwrap();
        let witness = stop_event.try_clone().unwrap();
        let worker_event = event_handle(&stop_event);
        let (done, finished) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            assert_eq!(
                unsafe { WaitForSingleObject(worker_event, 5000) },
                WAIT_OBJECT_0
            );
            unsafe { ResetEvent(worker_event) }.unwrap();
            done.send(()).unwrap();
        });
        RegistryWatcher {
            stop_flag: Arc::new(AtomicBool::new(false)),
            stop_event,
            join_handle: Some(worker),
        }
        .stop();
        finished.try_recv().unwrap();
        assert_eq!(
            unsafe { WaitForSingleObject(event_handle(&witness), 0) },
            WAIT_TIMEOUT
        );
    }

    #[test]
    fn implicit_drop_can_signal_after_worker_returns() {
        let stop_event = create_event("test").unwrap();
        let witness = stop_event.try_clone().unwrap();
        let (done, finished) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || done.send(()).unwrap());
        let watcher = RegistryWatcher {
            stop_flag: Arc::new(AtomicBool::new(false)),
            stop_event,
            join_handle: Some(worker),
        };
        finished.recv().unwrap();
        drop(watcher);
        assert_eq!(
            unsafe { WaitForSingleObject(event_handle(&witness), 0) },
            WAIT_OBJECT_0
        );
    }
}
