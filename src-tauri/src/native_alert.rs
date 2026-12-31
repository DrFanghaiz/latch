//! A tray notification uses a plain Tauri window. No browser is started just to
//! display two lines. HWND callbacks and Direct2D resources stay on the UI thread.
use super::*;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use windows::core::{w, Result as WinResult};
use windows::Win32::{
    Foundation::{LPARAM, LRESULT, POINT, RECT, WPARAM},
    Globalization::GetUserDefaultUILanguage,
    Graphics::{
        Direct2D::{Common::*, *},
        DirectWrite::*,
        Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
        Gdi::{BeginPaint, EndPaint, InvalidateRect, HDC, PAINTSTRUCT},
    },
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

const LIFETIME: Duration = Duration::from_millis(8500);
const TIMER: usize = 0x4c41;
const WINDOW: &str = "quick-alert";

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Action {
    Open,
    Keep,
    Restore,
    Dismiss,
}

fn hit(x: f32, y: f32) -> Action {
    if x >= 256.0 {
        Action::Dismiss
    } else if (176.0..255.0).contains(&x) && (13.0..43.0).contains(&y) {
        Action::Restore
    } else if (109.0..173.0).contains(&x) && (27.0..49.0).contains(&y) {
        Action::Keep
    } else {
        Action::Open
    }
}

#[test]
fn only_explicit_button_hits_can_change_a_profile_or_default() {
    assert_eq!(hit(140., 38.), Action::Keep);
    assert_eq!(hit(210., 28.), Action::Restore);
    assert_eq!(hit(140., 20.), Action::Open);
    assert_eq!(hit(210., 55.), Action::Open);
    assert_eq!(hit(269., 28.), Action::Dismiss);
}

struct View {
    app: AppHandle,
    hwnd: HWND,
    payload: PendingAlertPayload,
    dark: bool,
    english: bool,
    painter: Painter,
    hot: Cell<Option<Action>>,
    pressed: Cell<Option<Action>>,
    remaining: Cell<Duration>,
    tick: Cell<Instant>,
    busy: Cell<bool>,
}

thread_local! {
    static CURRENT: RefCell<Option<Rc<View>>> = const { RefCell::new(None) };
}

fn current(hwnd: HWND) -> Option<Rc<View>> {
    CURRENT.with(|v| {
        v.borrow()
            .as_ref()
            .filter(|view| view.hwnd == hwnd)
            .cloned()
    })
}

pub(super) fn dismiss(app: &AppHandle) {
    let app = app.clone();
    let dispatch = app.clone();
    if let Err(e) = dispatch.run_on_main_thread(move || {
        if app
            .state::<Arc<AppState>>()
            .pending_alert
            .lock()
            .unwrap()
            .is_none()
        {
            if let Some(win) = app.get_window(WINDOW) {
                if let Err(e) = win.destroy() {
                    eprintln!("Close alert: {e}");
                }
            }
        }
    }) {
        eprintln!("Dispatch alert close: {e}");
    }
}

pub(super) fn show(app: &AppHandle, payload: PendingAlertPayload) -> Result<(), String> {
    let settings = app
        .state::<Arc<AppState>>()
        .settings
        .lock()
        .unwrap()
        .clone();
    let english = settings
        .alert_english
        .unwrap_or_else(|| unsafe { GetUserDefaultUILanguage() & 0x3ff != 4 });
    let dark = settings.alert_dark.unwrap_or_else(system_prefers_dark_mode);
    let painter = unsafe { Painter::new(english) }.map_err(|e| e.to_string())?;
    let (w, h) = alert_window_size(payload.items.len());
    let win = if let Some(win) = app.get_window(WINDOW) {
        win
    } else {
        let mut builder = tauri::WindowBuilder::new(app, WINDOW)
            .title("Latch 提醒")
            .inner_size(w, h)
            .visible(false)
            .focused(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .effects(EffectsBuilder::new().effect(Effect::Acrylic).build())
            .shadow(true)
            .resizable(false);
        if let Some(monitor) = app.primary_monitor().map_err(|e| e.to_string())? {
            let area = monitor.work_area();
            let scale = monitor.scale_factor();
            builder = builder.position(
                (area.position.x + area.size.width as i32) as f64 / scale - w - 14.0,
                (area.position.y + area.size.height as i32) as f64 / scale - h - 14.0,
            );
        }
        builder.build().map_err(|e| e.to_string())?
    };
    let hwnd = HWND(win.hwnd().map_err(|e| e.to_string())?.0 as isize);
    apply_win11_alert_chrome(hwnd, dark);
    // Replacing a notification on the same HWND resets hover, deadline and payload together.
    unsafe {
        if !SetWindowSubclass(hwnd, Some(window_proc), TIMER, 0).as_bool()
            || SetTimer(hwnd, TIMER, 200, None) == 0
        {
            win.destroy().map_err(|e| e.to_string())?;
            return Err("无法启动提醒窗口".into());
        }
    }
    let view = Rc::new(View {
        app: app.clone(),
        hwnd,
        payload,
        dark,
        english,
        painter,
        hot: Cell::new(None),
        pressed: Cell::new(None),
        remaining: Cell::new(LIFETIME),
        tick: Cell::new(Instant::now()),
        busy: Cell::new(false),
    });
    CURRENT.with(|v| v.replace(Some(view)));
    unsafe {
        let _ = InvalidateRect(hwnd, None, false);
    }
    if let Err(e) = win.show() {
        win.destroy().map_err(|close| format!("{e}, {close}"))?;
        return Err(e.to_string());
    }
    Ok(())
}

impl View {
    fn activate(&self, action: Action) {
        if self.busy.replace(true) {
            return;
        }
        let app = self.app.clone();
        let displayed = self.payload.clone();
        // Never run registry work, wait for a webview or destroy the window from WM_LBUTTONUP.
        tauri::async_runtime::spawn(async move {
            let state = app.state::<Arc<AppState>>();
            if state.pending_alert.lock().unwrap().as_ref() != Some(&displayed) {
                return;
            }
            if displayed.is_preview || action == Action::Dismiss {
                finish_alert(&app, &state, &displayed);
                return;
            }
            let original = displayed.clone();
            let result = match action {
                Action::Restore => alert_restore_all(app.clone(), state, displayed)
                    .await
                    .map(|_| ()),
                Action::Keep
                    if displayed
                        .items
                        .iter()
                        .all(|x| x.actual_prog_id.is_some() && !x.actual_executable_missing) =>
                {
                    let handle = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        alert_keep_current(handle.clone(), handle.state(), displayed)
                    })
                    .await
                    .map_err(|e| e.to_string())
                    .and_then(|v| v)
                }
                _ => {
                    finish_alert(&app, &state, &displayed);
                    show_or_recreate_main_window(&app);
                    Ok(())
                }
            };
            if let Err(error) = result {
                finish_alert(&app, &app.state(), &original);
                send_system_toast(&app, "Latch", &error);
                show_or_recreate_main_window(&app);
            }
        });
    }

    unsafe fn pointer(&self) -> Option<Action> {
        let mut pt = POINT::default();
        let mut bounds = RECT::default();
        GetWindowRect(self.hwnd, &mut bounds).ok()?;
        GetCursorPos(&mut pt).ok()?;
        if pt.x < bounds.left || pt.x >= bounds.right || pt.y < bounds.top || pt.y >= bounds.bottom
        {
            return None;
        }
        Some(hit(
            (pt.x - bounds.left) as f32 * 284.0 / (bounds.right - bounds.left) as f32,
            (pt.y - bounds.top) as f32 * 56.0 / (bounds.bottom - bounds.top) as f32,
        ))
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    let Some(view) = current(hwnd) else {
        return DefSubclassProc(hwnd, msg, wp, lp);
    };
    match msg {
        WM_NCDESTROY => {
            let _ = KillTimer(hwnd, TIMER);
            let _ = RemoveWindowSubclass(hwnd, Some(window_proc), TIMER);
            CURRENT.with(|v| v.take());
        }
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut ps);
            let result = view.painter.draw(&view, dc);
            let _ = EndPaint(hwnd, &ps);
            if let Err(e) = result {
                eprintln!("Paint alert: {e}");
                view.activate(Action::Open);
            }
            return LRESULT(0);
        }
        WM_TIMER if wp.0 == TIMER => {
            let now = Instant::now();
            let dt = now.duration_since(view.tick.replace(now));
            if !view.busy.get() && view.pointer().is_none() {
                view.hot.set(None);
                let left = view.remaining.get().saturating_sub(dt);
                view.remaining.set(left);
                if left.is_zero() {
                    view.activate(Action::Dismiss);
                }
                let _ = InvalidateRect(hwnd, None, false);
            }
            return LRESULT(0);
        }
        WM_MOUSEMOVE => {
            let hover = view.pointer();
            if view.hot.replace(hover) != hover {
                let _ = InvalidateRect(hwnd, None, false);
            }
        }
        WM_SETCURSOR => {
            if let Ok(cursor) = LoadCursorW(None, IDC_HAND) {
                SetCursor(cursor);
                return LRESULT(1);
            }
        }
        WM_LBUTTONDOWN => {
            view.pressed.set(view.pointer());
            return LRESULT(0);
        }
        WM_LBUTTONUP => {
            if let Some(action) = view.pressed.take().filter(|a| Some(*a) == view.pointer()) {
                view.activate(action);
            }
            return LRESULT(0);
        }
        WM_KEYDOWN if wp.0 == 27 => {
            view.activate(Action::Dismiss);
            return LRESULT(0);
        }
        WM_CLOSE => {
            view.activate(Action::Dismiss);
            return LRESULT(0);
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

struct Painter {
    canvas: ID2D1DCRenderTarget,
    small: IDWriteTextFormat,
    title: IDWriteTextFormat,
    button: IDWriteTextFormat,
}

fn rect(left: f32, top: f32, right: f32, bottom: f32) -> D2D_RECT_F {
    D2D_RECT_F {
        left,
        top,
        right,
        bottom,
    }
}
fn color(rgb: u32, a: f32) -> D2D1_COLOR_F {
    let v = |shift: u32| ((rgb >> shift) & 255u32) as f32 / 255.;
    D2D1_COLOR_F {
        r: v(16),
        g: v(8),
        b: v(0),
        a,
    }
}

impl Painter {
    unsafe fn new(english: bool) -> WinResult<Self> {
        let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
        let canvas = factory.CreateDCRenderTarget(&D2D1_RENDER_TARGET_PROPERTIES {
            r#type: D2D1_RENDER_TARGET_TYPE_SOFTWARE,
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
            },
            ..Default::default()
        })?;
        canvas.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
        let write: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
        let format = |size, weight, center| -> WinResult<IDWriteTextFormat> {
            let text = write.CreateTextFormat(
                if english {
                    w!("Segoe UI")
                } else {
                    w!("Microsoft YaHei UI")
                },
                None,
                weight,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                w!(""),
            )?;
            text.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            text.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
            if center {
                text.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
            }
            let ellipsis = write.CreateEllipsisTrimmingSign(&text)?;
            text.SetTrimming(
                &DWRITE_TRIMMING {
                    granularity: DWRITE_TRIMMING_GRANULARITY_CHARACTER,
                    ..Default::default()
                },
                &ellipsis,
            )?;
            Ok(text)
        };
        Ok(Self {
            canvas,
            small: format(11., DWRITE_FONT_WEIGHT_NORMAL, false)?,
            title: format(12., DWRITE_FONT_WEIGHT_SEMI_BOLD, false)?,
            button: format(11.5, DWRITE_FONT_WEIGHT_SEMI_BOLD, true)?,
        })
    }

    unsafe fn draw(&self, v: &View, dc: HDC) -> WinResult<()> {
        let c = &self.canvas;
        let mut size = RECT::default();
        GetClientRect(v.hwnd, &mut size)?;
        if size.right == 0 || size.bottom == 0 {
            return Ok(());
        }
        c.BindDC(dc, &size)?;
        c.SetDpi(
            size.right as f32 * 96. / 284.,
            size.bottom as f32 * 96. / 56.,
        );
        let primary = if v.dark { 0xf4f6fa } else { 0x111827 };
        let detail = if v.dark { 0xc8d0df } else { 0x454e60 };
        let accent = if v.dark { 0xa9c8ff } else { 0x1246ad };
        let brush = c.CreateSolidColorBrush(&color(primary, 1.), None)?;
        let text = |t: &str, bounds: D2D_RECT_F, style: &IDWriteTextFormat, fg: u32| {
            brush.SetColor(&color(fg, 1.));
            c.DrawText(
                &t.encode_utf16().collect::<Vec<_>>(),
                style,
                &bounds,
                &brush,
                D2D1_DRAW_TEXT_OPTIONS_CLIP,
                DWRITE_MEASURING_MODE_NATURAL,
            );
        };
        let payload = &v.payload;
        let n = payload.items.len();
        let first = &payload.items[0];
        let tr = |zh: &'static str, en: &'static str| if v.english { en } else { zh };
        let title = if payload.is_preview {
            tr("预览 · .mp4 等 2 项不同", "Preview · .mp4 + 1 more").to_string()
        } else if n > 1 {
            if v.english {
                format!("{} + {} more", first.target, n - 1)
            } else {
                format!("{} 等 {n} 项不同", first.target)
            }
        } else if first.actual_executable_missing {
            format!("{}  {}", first.target, tr("找不到程序", "App missing"))
        } else {
            format!(
                "{}  {}",
                first.target,
                first
                    .actual_display_name
                    .as_ref()
                    .or(first.actual_prog_id.as_ref())
                    .map(String::as_str)
                    .unwrap_or(tr("未设置", "Unset"))
            )
        };
        let saved = if payload.is_preview {
            tr("配置 · 演示配置", "Demo profile").to_owned()
        } else {
            let owner = if n > 1 {
                &payload.profile_name
            } else {
                &first.expected_display_name
            };
            format!("{} · {owner}", tr("配置", "Saved"))
        };
        let keep = if payload
            .items
            .iter()
            .all(|x| x.actual_prog_id.is_some() && !x.actual_executable_missing)
        {
            tr("更新配置", "Update")
        } else {
            tr("查看", "Review")
        };
        let restore = if first.actual_prog_id.is_none() && n == 1 {
            tr("按配置设置", "Use profile")
        } else {
            tr("按配置改回", "Use profile")
        };
        c.BeginDraw();
        c.Clear(Some(&color(if v.dark { 0x111214 } else { 0xffffff }, 0.1)));
        brush.SetColor(&color(
            if payload.is_preview { accent } else { 0xe13955 },
            1.,
        ));
        c.FillEllipse(
            &D2D1_ELLIPSE {
                point: D2D_POINT_2F { x: 13., y: 18. },
                radiusX: 3.,
                radiusY: 3.,
            },
            &brush,
        );
        text(&title, rect(22., 5., 173., 29.), &self.title, primary);
        text(&saved, rect(12., 27., 107., 49.), &self.small, detail);
        if v.hot.get() == Some(Action::Keep) {
            brush.SetColor(&color(accent, 0.12));
            c.FillRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: rect(109., 27., 173., 49.),
                    radiusX: 11.,
                    radiusY: 11.,
                },
                &brush,
            );
        }
        text(keep, rect(109., 27., 173., 49.), &self.button, accent);
        brush.SetColor(&color(
            accent,
            if v.hot.get() == Some(Action::Restore) {
                0.23
            } else {
                0.12
            },
        ));
        c.FillRoundedRectangle(
            &D2D1_ROUNDED_RECT {
                rect: rect(176., 13., 255., 43.),
                radiusX: 15.,
                radiusY: 15.,
            },
            &brush,
        );
        text(
            if v.busy.get() { "…" } else { restore },
            rect(176., 13., 255., 43.),
            &self.button,
            accent,
        );
        text(
            "×",
            rect(256., 8., 281., 47.),
            &self.button,
            if v.hot.get() == Some(Action::Dismiss) {
                primary
            } else {
                detail
            },
        );
        brush.SetColor(&color(accent, 0.4));
        c.FillRectangle(
            &rect(
                12.,
                54.,
                12. + 260. * v.remaining.get().as_secs_f32() / LIFETIME.as_secs_f32(),
                55.5,
            ),
            &brush,
        );
        c.EndDraw(None, None)
    }
}
