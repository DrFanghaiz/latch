//! The WebView receives hit tests before the frame. Give just the maximize
//! button a native hit target for Windows 11 Snap Layouts. The HTML button
//! still draws the icon and handles keyboard activation.
use std::cell::RefCell;
use tauri::{Emitter, WebviewWindow};
use windows::core::{w, Error, Result};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Gdi::ValidateRect,
    UI::{
        Input::KeyboardAndMouse::*,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

const BUTTON: usize = 0x4c53;
thread_local! {
    static TARGET: RefCell<Option<(HWND, WebviewWindow)>> = const { RefCell::new(None) };
}

#[tauri::command]
pub fn position_maximize_button(
    window: WebviewWindow,
    left: i32,
    right: i32,
    bottom: i32,
) -> std::result::Result<(), String> {
    if window.label() != "main" || windows_version::OsVersion::current().build < 22000 {
        return Ok(());
    }
    let parent = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as isize);
    // A synchronous desktop command runs on the window thread, as required by
    // SetWindowSubclass. Windows destroys the child together with its parent.
    unsafe {
        let mut bounds = RECT::default();
        GetClientRect(parent, &mut bounds).map_err(|e| e.to_string())?;
        if IsIconic(parent).as_bool() || right > bounds.right || bottom > bounds.bottom {
            return Ok(());
        }
        let top = if IsZoomed(parent).as_bool() {
            0
        } else {
            bottom / 10
        };
        if left < 0 || right <= left || bottom <= top {
            return Err("Invalid maximize button bounds".into());
        }
        let child = match TARGET.with_borrow(|t| t.as_ref().map(|(h, _)| *h)) {
            Some(hwnd) => hwnd,
            None => {
                let hwnd = create_target(parent).map_err(|e| e.to_string())?;
                TARGET.set(Some((hwnd, window)));
                hwnd
            }
        };
        SetWindowPos(
            child,
            HWND_TOP,
            left,
            top,
            right - left,
            bottom - top,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .map_err(|e| e.to_string())
    }
}

unsafe fn create_target(parent: HWND) -> Result<HWND> {
    let child = CreateWindowExW(
        WS_EX_TRANSPARENT,
        w!("STATIC"),
        None,
        WS_CHILD,
        0,
        0,
        0,
        0,
        parent,
        HMENU(BUTTON as isize),
        None,
        None,
    );
    if child.0 == 0 {
        return Err(Error::from_win32());
    }
    if let Err(e) = SetWindowSubclass(child, Some(button_proc), BUTTON, 0).ok() {
        DestroyWindow(child)?;
        return Err(e);
    }
    Ok(child)
}

const REST: i32 = 0;
const HOVER: i32 = 1;
const PRESS: i32 = 2;

unsafe fn set_feedback(hwnd: HWND, state: i32) -> Result<()> {
    if GetWindowLongW(hwnd, GWL_USERDATA) == state {
        return Ok(());
    }
    if state == HOVER {
        TrackMouseEvent(&mut TRACKMOUSEEVENT {
            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
            dwFlags: TME_NONCLIENT | TME_LEAVE,
            hwndTrack: hwnd,
            dwHoverTime: 0,
        })?;
    }
    SetWindowLongW(hwnd, GWL_USERDATA, state);
    TARGET.with_borrow(|target| {
        if let Some((_, window)) = target {
            if let Err(e) = window.emit_to("main", "latch://maximize-state", state) {
                eprintln!("Maximize feedback: {e}");
            }
        }
    });
    Ok(())
}

unsafe extern "system" fn button_proc(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    let result = match msg {
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT => ValidateRect(hwnd, None).ok(),
        WM_NCHITTEST => return LRESULT(HTMAXBUTTON as isize),
        WM_NCMOUSEMOVE => set_feedback(hwnd, HOVER),
        WM_NCMOUSELEAVE | WM_CAPTURECHANGED => set_feedback(hwnd, REST),
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            SetCapture(hwnd);
            set_feedback(hwnd, PRESS)
        }
        WM_LBUTTONUP if GetCapture() == hwnd => release(hwnd, lp),
        WM_NCDESTROY => {
            TARGET.take();
            RemoveWindowSubclass(hwnd, Some(button_proc), id);
            return DefSubclassProc(hwnd, msg, wp, lp);
        }
        _ => return DefSubclassProc(hwnd, msg, wp, lp),
    };
    if let Err(e) = result {
        eprintln!("Maximize button: {e}");
    }
    LRESULT(0)
}

unsafe fn release(hwnd: HWND, lp: LPARAM) -> Result<()> {
    ReleaseCapture()?;
    let mut rect = RECT::default();
    GetClientRect(hwnd, &mut rect)?;
    let (x, y) = (lp.0 as i16 as i32, (lp.0 >> 16) as i16 as i32);
    if (0..rect.right).contains(&x) && (0..rect.bottom).contains(&y) {
        let parent = GetParent(hwnd);
        let cmd = if IsZoomed(parent).as_bool() {
            SC_RESTORE
        } else {
            SC_MAXIMIZE
        };
        PostMessageW(parent, WM_SYSCOMMAND, WPARAM(cmd as usize), LPARAM(0))?;
    }
    Ok(())
}
