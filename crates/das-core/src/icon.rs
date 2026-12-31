//! Zero-dependency Windows icon extraction to PNG bytes & Base64 data URLs.
//!
//! Handles both:
//! - Direct PNG assets (e.g., UWP/MSIX icons resolved via `SHLoadIndirectString`).
//! - Win32 icon resources (`.exe`, `.dll`, `.ico` with optional `,index`) via `ExtractIconExW` + GDI DIB.

use crate::crypto::base64_no_crlf;
use crate::reg::to_wide_null;
use std::path::Path;
use windows::core::PCWSTR;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::UI::Shell::ExtractIconExW;
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

/// Expands `%VAR%` environment placeholders in registry paths while preserving UTF-8 characters.
fn expand_env_vars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 1..];
        if let Some(end) = after_start.find('%') {
            let var_name = &after_start[..end];
            if !var_name.is_empty() {
                if let Ok(val) = std::env::var(var_name) {
                    out.push_str(&val);
                    rest = &after_start[end + 1..];
                    continue;
                }
            }
            out.push('%');
            rest = after_start;
        } else {
            out.push('%');
            rest = after_start;
            break;
        }
    }
    out.push_str(rest);
    out
}

/// Parses an icon specification like `"C:\Path\App.exe",0` or `C:\Path\icon.ico,-101` into `(path, index)`.
pub fn parse_icon_spec(spec: &str) -> (String, i32) {
    let trimmed = spec.trim();
    if let Some(comma_pos) = trimmed.rfind(',') {
        let maybe_idx = trimmed[comma_pos + 1..].trim();
        if let Ok(idx) = maybe_idx.parse::<i32>() {
            let path = trimmed[..comma_pos].trim().trim_matches('"');
            return (expand_env_vars(path), idx);
        }
    }
    let path = trimmed.trim_matches('"');
    (expand_env_vars(path), 0)
}

/// Extracts an icon spec to raw PNG bytes.
pub fn extract_icon_png(spec: &str) -> Option<Vec<u8>> {
    let (path_str, index) = parse_icon_spec(spec);
    if path_str.is_empty() {
        return None;
    }
    let path = Path::new(&path_str);
    if !path.exists() {
        return None;
    }

    // Fast path: already a PNG file (typical for UWP/MSIX resolved assets)
    if path_str.to_lowercase().ends_with(".png") {
        let bytes = std::fs::read(path).ok()?;
        if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
            return Some(bytes);
        }
    }

    extract_win32_hicon_png(&path_str, index)
}

/// Extracts an icon spec directly to a `data:image/png;base64,...` URI ready for `<img src=...>`.
pub fn extract_icon_data_url(spec: &str) -> Option<String> {
    let png = extract_icon_png(spec)?;
    let b64 = base64_no_crlf(&png).ok()?;
    Some(format!("data:image/png;base64,{b64}"))
}

struct OwnedIcon(HICON);
impl Drop for OwnedIcon {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = DestroyIcon(self.0);
            }
        }
    }
}

struct OwnedBitmap(HBITMAP);
impl Drop for OwnedBitmap {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(self.0 .0));
            }
        }
    }
}

fn extract_win32_hicon_png(path: &str, index: i32) -> Option<Vec<u8>> {
    let wide = to_wide_null(path);
    let mut large = HICON::default();
    let count = unsafe { ExtractIconExW(PCWSTR(wide.as_ptr()), index, Some(&mut large), None, 1) };
    if count == 0 || large.is_invalid() {
        return None;
    }
    let _icon_guard = OwnedIcon(large);

    let mut info = ICONINFO::default();
    if unsafe { GetIconInfo(large, &mut info) }.is_err() {
        return None;
    }
    let color_guard = OwnedBitmap(info.hbmColor);
    let mask_guard = OwnedBitmap(info.hbmMask);

    let target_bmp = if !color_guard.0.is_invalid() {
        color_guard.0
    } else if !mask_guard.0.is_invalid() {
        mask_guard.0
    } else {
        return None;
    };

    let mut bm = BITMAP::default();
    let got = unsafe {
        GetObjectW(
            HGDIOBJ(target_bmp.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bm as *mut BITMAP as *mut _),
        )
    };
    if got == 0 || bm.bmWidth <= 0 || bm.bmHeight <= 0 {
        return None;
    }

    let width = bm.bmWidth as u32;
    let height = if color_guard.0.is_invalid() {
        // Monochrome icons pack AND + XOR masks stacked vertically in hbmMask
        (bm.bmHeight / 2).max(1) as u32
    } else {
        bm.bmHeight as u32
    };

    let dc = unsafe { CreateCompatibleDC(None) };
    if dc.is_invalid() {
        return None;
    }

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32), // top-down DIB
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let pixel_count = (width * height) as usize;
    let mut bgra = vec![0u8; pixel_count * 4];
    let lines = unsafe {
        GetDIBits(
            dc,
            target_bmp,
            0,
            height,
            Some(bgra.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };

    // If alpha channel is completely zero (legacy non-alpha icon), derive alpha from hbmMask
    let has_alpha = bgra.chunks_exact(4).any(|px| px[3] != 0);
    if !has_alpha && !mask_guard.0.is_invalid() && !color_guard.0.is_invalid() {
        let mut mask_bgra = vec![0u8; pixel_count * 4];
        let mut mask_bmi = bmi;
        let mask_lines = unsafe {
            GetDIBits(
                dc,
                mask_guard.0,
                0,
                height,
                Some(mask_bgra.as_mut_ptr() as *mut _),
                &mut mask_bmi,
                DIB_RGB_COLORS,
            )
        };
        if mask_lines > 0 {
            for i in 0..pixel_count {
                // White (0xFF) in AND mask means transparent; Black (0x00) means opaque
                let transparent = mask_bgra[i * 4] != 0;
                bgra[i * 4 + 3] = if transparent { 0 } else { 255 };
            }
        } else {
            for px in bgra.chunks_exact_mut(4) {
                px[3] = 255;
            }
        }
    }

    unsafe {
        let _ = DeleteDC(dc);
    }

    if lines == 0 {
        return None;
    }

    // Convert BGRA -> RGBA
    let mut rgba = vec![0u8; pixel_count * 4];
    for i in 0..pixel_count {
        rgba[i * 4] = bgra[i * 4 + 2];
        rgba[i * 4 + 1] = bgra[i * 4 + 1];
        rgba[i * 4 + 2] = bgra[i * 4];
        rgba[i * 4 + 3] = bgra[i * 4 + 3];
    }

    Some(encode_rgba_png(width, height, &rgba))
}

fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65521;
    let mut a = 1u32;
    let mut b = 0u32;
    for &byte in data {
        a = (a + byte as u32) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn push_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let crc = crc32_ieee(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// Encodes an RGBA8 image into a valid RFC 2083 PNG using uncompressed zlib stored blocks.
pub fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let row_bytes = (width as usize) * 4;
    let mut raw = Vec::with_capacity((row_bytes + 1) * (height as usize));
    for y in 0..(height as usize) {
        raw.push(0u8); // Filter type 0 (None)
        raw.extend_from_slice(&rgba[y * row_bytes..(y + 1) * row_bytes]);
    }

    // Build RFC 1950 zlib stream with uncompressed deflate blocks (max 65535 bytes each)
    let mut zlib = Vec::with_capacity(raw.len() + 32);
    zlib.push(0x78); // CMF: deflate, 32K window
    zlib.push(0x01); // FLG: no dict, check bits valid (0x7801 % 31 == 0)

    let mut offset = 0usize;
    while offset < raw.len() {
        let chunk_len = (raw.len() - offset).min(65535);
        let is_final = offset + chunk_len >= raw.len();
        zlib.push(if is_final { 0x01 } else { 0x00 });
        let len16 = chunk_len as u16;
        zlib.extend_from_slice(&len16.to_le_bytes());
        zlib.extend_from_slice(&(!len16).to_le_bytes());
        zlib.extend_from_slice(&raw[offset..offset + chunk_len]);
        offset += chunk_len;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut png = Vec::with_capacity(zlib.len() + 64);
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace
    push_png_chunk(&mut png, b"IHDR", &ihdr);
    push_png_chunk(&mut png, b"IDAT", &zlib);
    push_png_chunk(&mut png, b"IEND", &[]);
    png
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_tiny_png() {
        let png = encode_rgba_png(
            2,
            2,
            &[
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128,
            ],
        );
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
        assert!(png.ends_with(b"IEND\xAE\x42\x60\x82"));
    }

    #[test]
    fn test_parse_icon_spec_utf8_and_env() {
        let (path, idx) = parse_icon_spec(r#""C:\Apps\音乐播放器\Player.exe",0"#);
        assert_eq!(path, r"C:\Apps\音乐播放器\Player.exe");
        assert_eq!(idx, 0);

        let (sys_path, sys_idx) = parse_icon_spec(r"%SystemRoot%\System32\shell32.dll,-15");
        assert!(!sys_path.contains("%SystemRoot%"));
        assert!(sys_path.to_lowercase().ends_with(r"\system32\shell32.dll"));
        assert_eq!(sys_idx, -15);
    }

    #[test]
    fn test_extract_system_exe_icon() {
        let png = extract_icon_png(r"C:\Windows\System32\notepad.exe,0").expect("notepad icon");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
        assert!(png.len() > 200);
    }
}
