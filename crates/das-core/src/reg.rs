//! Minimal, safe RAII wrappers around Win32 registry APIs.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, FILETIME, WIN32_ERROR,
};
pub use windows::Win32::System::Registry::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyW, RegDeleteTreeW, RegEnumKeyExW, RegEnumValueW,
    RegOpenKeyExW, RegQueryInfoKeyW, RegQueryValueExW, RegSetValueExW, HKEY, KEY_ENUMERATE_SUB_KEYS,
    KEY_QUERY_VALUE, KEY_READ, KEY_SET_VALUE, KEY_WOW64_32KEY, KEY_WRITE, REG_DWORD, REG_EXPAND_SZ,
    REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
};

pub fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

pub fn from_wide_slice(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

#[derive(Debug, Clone)]
pub enum RegError {
    NotFound,
    AccessDenied,
    Win32(u32),
}

impl RegError {
    pub fn from_win32(err: WIN32_ERROR) -> Self {
        if err == ERROR_FILE_NOT_FOUND {
            Self::NotFound
        } else if err == ERROR_ACCESS_DENIED {
            Self::AccessDenied
        } else {
            Self::Win32(err.0)
        }
    }

    pub fn from_error(err: windows::core::Error) -> Self {
        if let Some(w) = WIN32_ERROR::from_error(&err) {
            Self::from_win32(w)
        } else {
            Self::Win32(err.code().0 as u32)
        }
    }

    pub fn is_access_denied(&self) -> bool {
        matches!(self, Self::AccessDenied)
    }
}

impl std::fmt::Display for RegError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => write!(f, "ERROR_FILE_NOT_FOUND (2)"),
            Self::AccessDenied => write!(f, "ERROR_ACCESS_DENIED (5)"),
            Self::Win32(code) => write!(f, "Win32 error ({code})"),
        }
    }
}

impl std::error::Error for RegError {}

pub struct RegKey(HKEY);

impl RegKey {
    pub fn open_read(root: HKEY, subkey: &str) -> Result<Self, RegError> {
        let wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        unsafe {
            RegOpenKeyExW(root, PCWSTR(wide.as_ptr()), 0, KEY_READ, &mut hkey)
                .map_err(RegError::from_error)?;
        }
        Ok(Self(hkey))
    }

    pub fn open_read_any_view(root: HKEY, subkey: &str) -> Result<Self, RegError> {
        Self::open_read(root, subkey).or_else(|_| {
            let wide = to_wide_null(subkey);
            let mut hkey = HKEY::default();
            unsafe {
                RegOpenKeyExW(
                    root,
                    PCWSTR(wide.as_ptr()),
                    0,
                    KEY_READ | KEY_WOW64_32KEY,
                    &mut hkey,
                )
                .map_err(RegError::from_error)?;
            }
            Ok(Self(hkey))
        })
    }

    pub fn open_write(root: HKEY, subkey: &str) -> Result<Self, RegError> {
        let wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        unsafe {
            RegOpenKeyExW(
                root,
                PCWSTR(wide.as_ptr()),
                0,
                KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_WRITE,
                &mut hkey,
            )
            .map_err(RegError::from_error)?;
        }
        Ok(Self(hkey))
    }

    pub fn create_write(root: HKEY, subkey: &str) -> Result<Self, RegError> {
        let wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        unsafe {
            RegCreateKeyExW(
                root,
                PCWSTR(wide.as_ptr()),
                0,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_WRITE,
                None,
                &mut hkey,
                None,
            )
            .map_err(RegError::from_error)?;
        }
        Ok(Self(hkey))
    }

    pub fn raw(&self) -> HKEY {
        self.0
    }

    pub fn query_string(&self, value_name: &str) -> Result<String, RegError> {
        let wide_name = to_wide_null(value_name);
        let mut val_type = REG_VALUE_TYPE(0);
        let mut size: u32 = 0;
        unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(wide_name.as_ptr()),
                None,
                Some(&mut val_type),
                None,
                Some(&mut size),
            )
            .map_err(RegError::from_error)?;
        }
        if val_type != REG_SZ && val_type != REG_EXPAND_SZ {
            return Err(RegError::Win32(13));
        }
        let u16_len = (size as usize + 1) / 2;
        let mut buf = vec![0u16; u16_len.max(1)];
        let mut buf_bytes = (buf.len() * 2) as u32;
        unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(wide_name.as_ptr()),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut buf_bytes),
            )
            .map_err(RegError::from_error)?;
        }
        Ok(from_wide_slice(&buf))
    }

    pub fn query_dword(&self, value_name: &str) -> Result<u32, RegError> {
        let wide_name = to_wide_null(value_name);
        let mut val_type = REG_VALUE_TYPE(0);
        let mut val: u32 = 0;
        let mut size: u32 = 4;
        unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(wide_name.as_ptr()),
                None,
                Some(&mut val_type),
                Some(&mut val as *mut u32 as *mut u8),
                Some(&mut size),
            )
            .map_err(RegError::from_error)?;
        }
        if val_type != REG_DWORD {
            return Err(RegError::Win32(13));
        }
        Ok(val)
    }

    pub fn set_string(&self, value_name: &str, value: &str) -> Result<(), RegError> {
        let wide_name = to_wide_null(value_name);
        let wide_val = to_wide_null(value);
        let bytes = unsafe {
            std::slice::from_raw_parts(wide_val.as_ptr() as *const u8, wide_val.len() * 2)
        };
        unsafe {
            RegSetValueExW(
                self.0,
                PCWSTR(wide_name.as_ptr()),
                0,
                REG_SZ,
                Some(bytes),
            )
            .map_err(RegError::from_error)?;
        }
        Ok(())
    }

    pub fn last_write_time(&self) -> Result<FILETIME, RegError> {
        let mut ft = FILETIME::default();
        unsafe {
            RegQueryInfoKeyW(
                self.0,
                PWSTR::null(),
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                Some(&mut ft),
            )
            .map_err(RegError::from_error)?;
        }
        Ok(ft)
    }

    pub fn enum_value_names(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut idx = 0u32;
        loop {
            let mut name_buf = vec![0u16; 512];
            let mut name_len = name_buf.len() as u32;
            let res = unsafe {
                RegEnumValueW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if let Err(e) = res {
                if WIN32_ERROR::from_error(&e) == Some(ERROR_NO_MORE_ITEMS) {
                    break;
                }
                idx += 1;
                continue;
            }
            idx += 1;
            let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            if !name.is_empty() {
                out.push(name);
            }
        }
        out
    }

    pub fn enum_string_values(&self) -> Vec<(String, String)> {
        let mut out = Vec::new();
        let mut idx = 0u32;
        loop {
            let mut name_buf = vec![0u16; 512];
            let mut name_len = name_buf.len() as u32;
            let mut val_type = 0u32;
            let mut data_len = 0u32;
            let res = unsafe {
                RegEnumValueW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut val_type),
                    None,
                    Some(&mut data_len),
                )
            };
            if let Err(e) = res {
                if WIN32_ERROR::from_error(&e) == Some(ERROR_NO_MORE_ITEMS) {
                    break;
                }
                idx += 1;
                continue;
            }
            idx += 1;
            if val_type != REG_SZ.0 && val_type != REG_EXPAND_SZ.0 {
                continue;
            }
            let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            if let Ok(val) = self.query_string(&name) {
                out.push((name, val));
            }
        }
        out
    }

    pub fn enum_subkeys(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut idx = 0u32;
        loop {
            let mut name_buf = vec![0u16; 512];
            let mut name_len = name_buf.len() as u32;
            let res = unsafe {
                RegEnumKeyExW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    PWSTR::null(),
                    None,
                    None,
                )
            };
            if let Err(e) = res {
                if WIN32_ERROR::from_error(&e) == Some(ERROR_NO_MORE_ITEMS) {
                    break;
                }
                idx += 1;
                continue;
            }
            idx += 1;
            out.push(String::from_utf16_lossy(&name_buf[..name_len as usize]));
        }
        out
    }
}

impl Drop for RegKey {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }
}

pub fn key_exists(root: HKEY, subkey: &str) -> bool {
    RegKey::open_read_any_view(root, subkey).is_ok()
}

pub fn query_string(root: HKEY, subkey: &str, value_name: &str) -> Result<String, RegError> {
    RegKey::open_read(root, subkey)?.query_string(value_name)
}

pub fn query_dword(root: HKEY, subkey: &str, value_name: &str) -> Result<u32, RegError> {
    RegKey::open_read(root, subkey)?.query_dword(value_name)
}

pub fn query_last_write_time(root: HKEY, subkey: &str) -> Result<FILETIME, RegError> {
    RegKey::open_read(root, subkey)?.last_write_time()
}

pub fn delete_tree(root: HKEY, subkey: &str) -> Result<(), RegError> {
    let wide = to_wide_null(subkey);
    match unsafe { RegDeleteTreeW(root, PCWSTR(wide.as_ptr())) } {
        Ok(()) => Ok(()),
        Err(e) if WIN32_ERROR::from_error(&e) == Some(ERROR_FILE_NOT_FOUND) => Ok(()),
        Err(e) => Err(RegError::from_error(e)),
    }
}

pub fn delete_key(root: HKEY, subkey: &str) -> Result<(), RegError> {
    let wide = to_wide_null(subkey);
    match unsafe { RegDeleteKeyW(root, PCWSTR(wide.as_ptr())) } {
        Ok(()) => Ok(()),
        Err(e) if WIN32_ERROR::from_error(&e) == Some(ERROR_FILE_NOT_FOUND) => Ok(()),
        Err(e) => Err(RegError::from_error(e)),
    }
}

#[allow(dead_code)]
pub fn open_enum_only(root: HKEY, subkey: &str) -> Result<RegKey, RegError> {
    let wide = to_wide_null(subkey);
    let mut hkey = HKEY::default();
    unsafe {
        RegOpenKeyExW(
            root,
            PCWSTR(wide.as_ptr()),
            0,
            KEY_ENUMERATE_SUB_KEYS | KEY_QUERY_VALUE,
            &mut hkey,
        )
        .map_err(RegError::from_error)?;
    }
    Ok(RegKey(hkey))
}
