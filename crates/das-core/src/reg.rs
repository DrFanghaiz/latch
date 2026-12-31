//! Minimal, safe RAII wrappers around Win32 registry APIs.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, FILETIME,
    WIN32_ERROR,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyW, RegDeleteTreeW, RegEnumKeyExW, RegEnumValueW,
    RegOpenKeyExW, RegQueryInfoKeyW, RegQueryValueExW, RegSetValueExW, HKEY,
    KEY_ENUMERATE_SUB_KEYS, KEY_QUERY_VALUE, KEY_READ, KEY_SET_VALUE, KEY_WOW64_32KEY, KEY_WRITE,
    REG_DWORD, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SAM_FLAGS, REG_SZ, REG_VALUE_TYPE,
};
pub use windows::Win32::System::Registry::{
    HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
};

pub fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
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

// Only a short name buffer can be fixed by retrying. Advancing the index on other errors
// (e.g. a key deleted during a scan) can loop forever on a permanently invalid key.
fn try_enumerate_entries<T>(
    mut read: impl FnMut(u32, &mut [u16]) -> windows::core::Result<Option<T>>,
) -> Result<Vec<T>, RegError> {
    const MAX_NAME_UNITS: usize = 16_384; // Registry value name plus terminating NUL.
    let mut names = vec![0u16; 512];
    let mut out = Vec::new();
    let mut idx = 0;
    loop {
        match read(idx, &mut names) {
            Ok(item) => {
                out.extend(item);
                idx += 1;
            }
            Err(e) => match WIN32_ERROR::from_error(&e) {
                Some(ERROR_NO_MORE_ITEMS) => return Ok(out),
                Some(ERROR_MORE_DATA) if names.len() < MAX_NAME_UNITS => {
                    names.resize(names.len() * 2, 0);
                }
                _ => return Err(RegError::from_error(e)),
            },
        }
    }
}

fn enumerate_entries<T>(
    mut read: impl FnMut(u32, &mut [u16]) -> windows::core::Result<Option<T>>,
) -> Vec<T> {
    const MAX_NAME_UNITS: usize = 16_384; // Registry value name plus terminating NUL.
    let mut names = vec![0u16; 512];
    let mut out = Vec::new();
    let mut idx = 0;
    loop {
        match read(idx, &mut names) {
            Ok(item) => {
                out.extend(item);
                idx += 1;
            }
            Err(e) => match WIN32_ERROR::from_error(&e) {
                Some(ERROR_NO_MORE_ITEMS) => break,
                Some(ERROR_MORE_DATA) if names.len() < MAX_NAME_UNITS => {
                    names.resize(names.len() * 2, 0);
                }
                _ => {
                    eprintln!("Registry enumeration stopped at index {idx}: {e}");
                    break;
                }
            },
        }
    }
    out
}

impl RegKey {
    pub fn open_read(root: HKEY, subkey: &str) -> Result<Self, RegError> {
        Self::open_with_access(root, subkey, KEY_READ)
    }

    pub(crate) fn open_with_access(
        root: HKEY,
        subkey: &str,
        access: REG_SAM_FLAGS,
    ) -> Result<Self, RegError> {
        let wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        unsafe {
            RegOpenKeyExW(root, PCWSTR(wide.as_ptr()), 0, access, &mut hkey)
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

    /// Open an existing shared OpenWith key or create an exclusively new application key.
    /// A transaction prevents partial trees and conflicting concurrent value writes.
    pub(crate) fn for_cleanup_undo(
        subkey: &str,
        transaction: windows::Win32::Foundation::HANDLE,
        require_new: bool,
    ) -> Result<Self, String> {
        use windows::Win32::System::Registry::{
            RegCreateKeyTransactedW, RegOpenKeyTransactedW, REG_CREATED_NEW_KEY,
            REG_CREATE_KEY_DISPOSITION,
        };
        let wide = to_wide_null(subkey);
        let mut handle = HKEY::default();
        let access = KEY_QUERY_VALUE | KEY_SET_VALUE;
        if require_new {
            let mut disposition = REG_CREATE_KEY_DISPOSITION::default();
            unsafe {
                RegCreateKeyTransactedW(
                    HKEY_CURRENT_USER,
                    PCWSTR(wide.as_ptr()),
                    0,
                    PCWSTR::null(),
                    REG_OPTION_NON_VOLATILE,
                    access,
                    None,
                    &mut handle,
                    Some(&mut disposition),
                    transaction,
                    None,
                )
            }
            .map_err(|e| e.to_string())?;
            let key = Self(handle);
            if disposition != REG_CREATED_NEW_KEY {
                return Err("已有同名软件记录，未覆盖".into());
            }
            Ok(key)
        } else {
            unsafe {
                RegOpenKeyTransactedW(
                    HKEY_CURRENT_USER,
                    PCWSTR(wide.as_ptr()),
                    0,
                    access,
                    &mut handle,
                    transaction,
                    None,
                )
            }
            .map_err(|e| e.to_string())?;
            Ok(Self(handle))
        }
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
            RegSetValueExW(self.0, PCWSTR(wide_name.as_ptr()), 0, REG_SZ, Some(bytes))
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
        enumerate_entries(|idx, name_buf| {
            let mut name_len = name_buf.len() as u32;
            unsafe {
                RegEnumValueW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    None,
                    None,
                    None,
                )?;
            }
            let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            Ok((!name.is_empty()).then_some(name))
        })
    }

    pub fn enum_string_values(&self) -> Vec<(String, String)> {
        enumerate_entries(|idx, name_buf| {
            let mut name_len = name_buf.len() as u32;
            let mut val_type = 0u32;
            let mut data_len = 0u32;
            unsafe {
                RegEnumValueW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut val_type),
                    None,
                    Some(&mut data_len),
                )?;
            }
            if val_type != REG_SZ.0 && val_type != REG_EXPAND_SZ.0 {
                return Ok(None);
            }
            let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            Ok(match self.query_string(&name) {
                Ok(value) => Some((name, value)),
                Err(RegError::NotFound) => None, // Removed since RegEnumValueW.
                Err(e) => {
                    eprintln!("Could not read registry value at index {idx}: {e}");
                    None
                }
            })
        })
    }

    pub fn enum_subkeys(&self) -> Vec<String> {
        enumerate_entries(|idx, name_buf| {
            let mut name_len = name_buf.len() as u32;
            unsafe {
                RegEnumKeyExW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    PWSTR::null(),
                    None,
                    None,
                )?;
            }
            Ok(Some(String::from_utf16_lossy(
                &name_buf[..name_len as usize],
            )))
        })
    }

    pub fn try_enum_subkeys(&self) -> Result<Vec<String>, RegError> {
        try_enumerate_entries(|idx, name_buf| {
            let mut name_len = name_buf.len() as u32;
            unsafe {
                RegEnumKeyExW(
                    self.0,
                    idx,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    PWSTR::null(),
                    None,
                    None,
                )?;
            }
            Ok(Some(String::from_utf16_lossy(
                &name_buf[..name_len as usize],
            )))
        })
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

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::ERROR_KEY_DELETED;

    #[test]
    fn enumeration_stops_on_deleted_key_and_keeps_prior_entries() {
        let items = enumerate_entries(|idx, _| match idx {
            0 => Ok(Some("first")),
            1 => Err(ERROR_KEY_DELETED.into()),
            _ => panic!("a deleted key must not be queried again"),
        });
        assert_eq!(items, ["first"]);
    }

    #[test]
    fn enumeration_bounds_retries_when_more_data_persists() {
        let mut previous_size = 0;
        let items = enumerate_entries::<()>(|idx, buf| {
            assert_eq!(idx, 0);
            assert!(buf.len() > previous_size && buf.len() <= 16_384);
            previous_size = buf.len();
            Err(ERROR_MORE_DATA.into())
        });
        assert!(items.is_empty());
        assert_eq!(previous_size, 16_384);
    }

    #[test]
    fn enumeration_retries_long_name_at_same_index_and_skips_filtered_values() {
        let mut indices = Vec::new();
        let items = enumerate_entries(|idx, buf| {
            indices.push(idx);
            match idx {
                0 if buf.len() < 700 => Err(ERROR_MORE_DATA.into()),
                0 => Ok(Some("long")),
                1 => Ok(None),
                2 => Ok(Some("last")),
                _ => Err(ERROR_NO_MORE_ITEMS.into()),
            }
        });
        assert_eq!(items, ["long", "last"]);
        assert_eq!(indices, [0, 0, 1, 2, 3]);
    }
}
