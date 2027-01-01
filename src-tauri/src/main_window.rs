use tauri::{LogicalSize, Manager, PhysicalSize, WebviewWindow, Window};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMSBT_NONE, DWMSBT_TRANSIENTWINDOW,
    DWMWA_SYSTEMBACKDROP_TYPE,
};
use windows::Win32::UI::Controls::MARGINS;

// Use only the DWM system backdrop API. Older builds keep the opaque WebView.
pub fn supports_backdrop() -> bool {
    windows_version::OsVersion::current().build >= 22621
}

#[tauri::command]
pub fn set_main_glass(window: WebviewWindow, enabled: bool) -> Result<bool, String> {
    if window.label() != "main" || !supports_backdrop() {
        return Ok(false);
    }
    let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as isize);
    let material = if enabled {
        DWMSBT_TRANSIENTWINDOW
    } else {
        DWMSBT_NONE
    };
    unsafe {
        if enabled {
            DwmExtendFrameIntoClientArea(
                hwnd,
                &MARGINS {
                    cxLeftWidth: -1,
                    cxRightWidth: -1,
                    cyTopHeight: -1,
                    cyBottomHeight: -1,
                },
            )
            .map_err(|e| e.to_string())?;
        }
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            std::ptr::from_ref(&material).cast(),
            std::mem::size_of_val(&material) as u32,
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(enabled)
}

// A 1080p display at 200% can have less than 580 logical pixels above the
// taskbar. Relax the minimum only on that display, keeping text at native DPI.
fn fitted(desired: PhysicalSize<u32>, available: PhysicalSize<u32>) -> PhysicalSize<u32> {
    PhysicalSize::new(
        desired.width.min(available.width),
        desired.height.min(available.height),
    )
}

pub fn fit_work_area(window: &Window) {
    if let Err(error) = fit(window) {
        eprintln!("Unable to fit Latch to the current work area: {error}");
    }
}

fn fit(window: &Window) -> tauri::Result<()> {
    // Updating Tao's size constraints also restores a maximized window.
    if window.is_maximized()? || window.is_minimized()? {
        return Ok(());
    }
    let Some(monitor) = window.current_monitor()? else {
        return Ok(());
    };
    let area = monitor.work_area().size;
    let scale = monitor.scale_factor();
    let config = &window.config().app.windows[0];
    let minimum = LogicalSize::new(
        config.min_width.unwrap_or_default(),
        config.min_height.unwrap_or_default(),
    );
    let limit = fitted(minimum.to_physical(scale), area);
    window.set_min_size(Some(limit.to_logical::<f64>(scale)))?;
    let size = window.inner_size()?;
    let visible = fitted(size, area);
    if visible != size {
        window.set_size(visible)?;
        window.center()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_preserves_normal_size_and_respects_the_scaled_taskbar() {
        let minimum = LogicalSize::new(880.0, 580.0);
        for scale in [1.0, 1.25, 1.5, 1.75, 2.0] {
            let pixels = minimum.to_physical::<u32>(scale);
            let area = PhysicalSize::new(1920, 1080 - (48.0 * scale) as u32);
            let size = fitted(pixels, area);
            assert_eq!(size.width, pixels.width);
            assert_eq!(
                size.height,
                if scale < 1.75 {
                    pixels.height
                } else {
                    area.height
                }
            );
        }
    }
}
